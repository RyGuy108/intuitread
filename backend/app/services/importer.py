import asyncio
import logging
from collections.abc import Coroutine, Sequence
from dataclasses import dataclass
from typing import Any

from app.domain.letters import with_accents
from app.domain.paper import PaperMetadata
from app.domain.printed_venue import with_printed_venue
from app.providers.arxiv import ArxivProvider
from app.providers.base import (
    PaperNotFoundError,
    ProviderResponseError,
)
from app.providers.crossref import CrossrefProvider
from app.providers.openalex import OpenAlexProvider
from app.services.link_parser import LinkKind, UnsupportedLinkError, parse_link
from app.services.paper_check import normalize_title, title_match
from app.services.pdf_fetcher import PdfDownloadError, PdfFetcher
from app.services.pdf_text import ExtractedPdf, InvalidPdfError, guess_title, read_pdf

logger = logging.getLogger(__name__)

# An upload waits this long at most for arXiv and Crossref to supply the paper's details.
IDENTIFY_SECONDS = 12.0
# A record found by title alone counts as the published paper only when the PDF names its venue,
# or when enough papers cite it. Crossref also holds reposts and copies under the same title.
WELL_CITED = 20
PUBLISHED = {"article-journal", "paper-conference", "chapter", "book"}
# How long to look for a conference paper's own page, volume and pages.
PROCEEDINGS_SECONDS = 8.0
# How long to look for a downloadable copy of a DOI's paper, and how many links to try.
OPEN_COPY_SECONDS = 60.0
MAX_COPIES = 6
# Recommended papers kept in memory after being downloaded ahead of time (a few MB each).
KEEP_AHEAD = 12
# A preprint and the published version are a few years apart at most.
MAX_YEARS_APART = 3
# Copies of a team's papers are fetched from arXiv one at a time, this long apart, as arXiv asks of
# programs. Someone whose turn does not come in time is asked to try again.
ARXIV_PAUSE_SECONDS = 3.0
ARXIV_WAIT_SECONDS = 45.0
_FAILED = (PaperNotFoundError, ProviderResponseError)


@dataclass(frozen=True)
class ImportedPdf:
    data: bytes
    metadata: PaperMetadata | None
    source_url: str
    filename: str


class LinkImporter:
    """Turns a pasted arXiv link, DOI or PDF URL into PDF bytes plus whatever metadata exists,
    and works out the bibliographic details of a PDF that came with none."""

    def __init__(
        self,
        *,
        arxiv: ArxivProvider,
        openalex: OpenAlexProvider | None,
        fetcher: PdfFetcher,
        arxiv_pdf_base_url: str,
        crossref: CrossrefProvider | None = None,
    ) -> None:
        self._arxiv = arxiv
        self._openalex = openalex
        self._crossref = crossref
        self._fetcher = fetcher
        self._arxiv_pdf_base_url = arxiv_pdf_base_url.rstrip("/")
        self._ahead: dict[tuple[LinkKind, str], asyncio.Task[ImportedPdf]] = {}
        self._downloading: tuple[LinkKind, str] | None = None
        self._arxiv_turn = asyncio.Lock()
        self._arxiv_free_at = 0.0

    async def fetch(self, link: str) -> ImportedPdf:
        """The PDF and its details, from the papers downloaded ahead of time when it is there."""
        key = _key(link)
        ahead = self._ahead.pop(key, None)
        if ahead is not None and not ahead.done() and self._downloading != key:
            ahead.cancel()  # still in line behind others: quicker to download it now
        elif ahead is not None:
            try:
                return await asyncio.shield(ahead)
            except Exception as error:  # noqa: BLE001 - try again, and report that outcome
                logger.info("import.prefetch_failed", extra={"reason": str(error)})
        return await self._fetch(link)

    async def arxiv_pdf(self, arxiv_id: str, version: str | None = None) -> bytes:
        """Only the PDF, straight from arXiv: the latest version unless one is named."""
        loop = asyncio.get_running_loop()
        try:
            async with asyncio.timeout(ARXIV_WAIT_SECONDS):
                await self._arxiv_turn.acquire()
        except TimeoutError as error:
            raise PdfDownloadError("too many papers are being fetched from arXiv") from error
        try:
            await asyncio.sleep(max(0.0, self._arxiv_free_at - loop.time()))
            try:
                return await self._fetcher.fetch(
                    f"{self._arxiv_pdf_base_url}/pdf/{arxiv_id}{version or ''}"
                )
            finally:
                self._arxiv_free_at = loop.time() + ARXIV_PAUSE_SECONDS
        finally:
            self._arxiv_turn.release()

    def prefetch(self, links: Sequence[str]) -> None:
        """Download papers the reader is likely to add next, in the background, one by one."""
        previous: asyncio.Task[ImportedPdf] | None = None
        for link in links:
            try:
                key = _key(link)
            except UnsupportedLinkError:
                continue
            if key in self._ahead:
                continue
            previous = asyncio.get_running_loop().create_task(self._fetch_after(previous, link))
            previous.add_done_callback(_seen)
            self._ahead[key] = previous
        while len(self._ahead) > KEEP_AHEAD:
            self._ahead.pop(next(iter(self._ahead))).cancel()

    async def aclose(self) -> None:
        tasks = list(self._ahead.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    async def _fetch_after(
        self, previous: asyncio.Task[ImportedPdf] | None, link: str
    ) -> ImportedPdf:
        if previous is not None:
            await asyncio.wait([previous])
        self._downloading = _key(link)
        return await self._fetch(link)

    async def _fetch(self, link: str) -> ImportedPdf:
        parsed = parse_link(link)
        if parsed.kind is LinkKind.ARXIV:
            pdf_url = f"{self._arxiv_pdf_base_url}/pdf/{parsed.value}"

            async def record() -> tuple[PaperMetadata, PaperMetadata, list[PaperMetadata]]:
                found = await self._arxiv.lookup(parsed.value)
                published = await self._published(found)
                return found, published, await self._proceedings(published)

            (metadata, published, proceedings), data = await _together(
                record(), self._fetcher.fetch(pdf_url)
            )
            return ImportedPdf(
                data,
                _completed(await _with_printed_venue(published, data), proceedings),
                metadata.landing_page_url or pdf_url,
                f"{parsed.value}.pdf",
            )
        if parsed.kind is LinkKind.DOI:
            metadata, links = await self._doi_record(parsed.value)
            data = await self._open_copy(parsed.value, metadata, links)
            return ImportedPdf(data, metadata, f"https://doi.org/{parsed.value}", "paper.pdf")
        data = await self._fetcher.fetch(parsed.value)
        name = parsed.value.rstrip("/").rsplit("/", 1)[-1] or "paper.pdf"
        # The caller looks the details up once the paper is saved (see details_lookup).
        return ImportedPdf(data, None, parsed.value, name)

    async def _doi_record(self, doi: str) -> tuple[PaperMetadata, list[str]]:
        """What Crossref and OpenAlex know of a DOI, and links to open copies of the PDF. The
        publisher's record has the volume, issue and pages; OpenAlex has the links."""

        async def openalex() -> tuple[PaperMetadata, list[str]] | None:
            if self._openalex is None:
                return None
            try:
                return await self._openalex.open_pdfs(doi)
            except PaperNotFoundError:
                return None

        record, found = await asyncio.gather(
            self._crossref_doi(doi), openalex(), return_exceptions=True
        )
        if isinstance(record, BaseException):
            raise record
        if isinstance(found, BaseException):
            # OpenAlex being down or over its daily allowance only costs its links.
            if not isinstance(found, _FAILED):
                raise found
            if record is None:
                raise ProviderResponseError(
                    "the services that look up DOIs didn't answer; try again in a minute, or "
                    "upload the PDF"
                ) from found
            logger.info("import.openalex_failed", extra={"reason": str(found)})
            found = None
        if found is None:
            if record is None:
                raise PaperNotFoundError(f"no paper found with the DOI {doi}; check it for typos")
            return record, []
        metadata, links = found
        return (_merge(record, metadata) if record is not None else metadata), links

    async def _open_copy(self, doi: str, metadata: PaperMetadata, links: list[str]) -> bytes:
        """The PDF from the first place that gives it: arXiv, the copies OpenAlex lists, then the
        publisher's own page."""
        if metadata.arxiv_id:
            links = [f"{self._arxiv_pdf_base_url}/pdf/{metadata.arxiv_id}", *links]
        try:
            async with asyncio.timeout(OPEN_COPY_SECONDS):
                for link in links[:MAX_COPIES]:
                    try:
                        return await self._fetcher.fetch(link)
                    except PdfDownloadError as error:
                        logger.info("import.copy_failed", extra={"reason": str(error)})
                try:
                    page_link = await self._fetcher.pdf_link_on(f"https://doi.org/{doi}")
                    if page_link and page_link not in links:
                        return await self._fetcher.fetch(page_link)
                except PdfDownloadError as error:
                    logger.info("import.copy_failed", extra={"reason": str(error)})
        except TimeoutError:
            logger.info("import.copy_failed", extra={"reason": "timeout"})
        raise PdfDownloadError(
            f"Found “{metadata.title}”, but no free PDF of it could be downloaded. Get it "
            "from the publisher and upload the file."
        )

    async def identify(self, data: ExtractedPdf | bytes) -> PaperMetadata | None:
        """The bibliographic record of a PDF, or None when no record can be tied to it.

        A PDF rarely names its authors, year or venue in a form a program can read, so without
        this an uploaded paper had none, and its citation was unusable. Tried in order: the
        arXiv stamp in the margin, a DOI printed on page one, then the title. A record counts
        only when its title is on page one, so a DOI or stamp that belongs to another paper
        (one it cites, say) is never taken for this one.
        """
        extracted = data if isinstance(data, ExtractedPdf) else await read_pdf(data)
        try:
            async with asyncio.timeout(IDENTIFY_SECONDS):
                found = await self._identify(extracted)
        except TimeoutError:
            logger.info("identify.failed", extra={"reason": "timeout"})
            return None
        if found is None:
            return None
        return await self._with_proceedings(with_printed_venue(found, extracted.pages[0]))

    async def lookup(self, query: str) -> PaperMetadata | None:
        """The record for a DOI, an arXiv ID or link, or a title that a reader typed in."""
        found = await self._lookup(query)
        return await self._with_proceedings(found) if found else None

    async def _lookup(self, query: str) -> PaperMetadata | None:
        try:
            parsed = parse_link(query)
        except UnsupportedLinkError:
            parsed = None
        if parsed is not None and parsed.kind is LinkKind.ARXIV:
            return await self._published(await self._arxiv.lookup(parsed.value))
        if parsed is not None and parsed.kind is LinkKind.DOI:
            if self._crossref is not None:
                try:
                    return await self._crossref.lookup_doi(parsed.value)
                except PaperNotFoundError:
                    if self._openalex is None:
                        raise
            if self._openalex is not None:
                return await self._openalex.lookup_doi(parsed.value)
            raise PaperNotFoundError("no service is set up to look up DOIs")
        return await self._by_title(query, None)

    async def _identify(self, extracted: ExtractedPdf) -> PaperMetadata | None:
        page_one = normalize_title(extracted.pages[0]).replace(" ", "") if extracted.pages else ""

        def on_page(record: PaperMetadata) -> bool:
            # Compared without spaces: a title may be split over lines or set in small capitals.
            title = normalize_title(record.title).replace(" ", "")
            return bool(title) and title in page_one

        if extracted.arxiv_id is not None:
            try:
                found = await self._arxiv.lookup(extracted.arxiv_id)
            except _FAILED as error:
                logger.info("identify.failed", extra={"reason": str(error)})
                return None
            return await self._published(found) if on_page(found) else None
        for doi in extracted.dois:
            record = await self._crossref_doi(doi)
            if record is not None and on_page(record):
                return record
        title = guess_title(extracted, "")
        if len(normalize_title(title)) < 12:
            return None
        return await self._by_title(title, extracted)

    async def _by_title(self, title: str, extracted: ExtractedPdf | None) -> PaperMetadata | None:
        """The best record with this title. With the PDF (``extracted``) the match must be exact
        and on page one; a title typed by the reader, who will check the result, may be looser."""
        strict = extracted is not None
        page_one = normalize_title(extracted.pages[0]) if extracted and extracted.pages else ""
        squeezed = page_one.replace(" ", "")

        def matches(record: PaperMetadata) -> bool:
            score = title_match(record.title, title)
            if not strict:
                return score >= 0.9
            return score >= 0.97 and normalize_title(record.title).replace(" ", "") in squeezed

        async def search(source: CrossrefProvider | ArxivProvider | None) -> list[PaperMetadata]:
            if source is None:
                return []
            try:
                return [r for r in await source.search_title(title) if matches(r)]
            except _FAILED:
                return []

        registered, preprints = await asyncio.gather(search(self._crossref), search(self._arxiv))
        if not strict:
            # The closest title wins; between equals, a published record, then the most cited.
            ranked = sorted(
                [*registered, *preprints],
                key=lambda r: (
                    -round(title_match(r.title, title), 2),
                    r.entry_type not in PUBLISHED,
                    -(r.citation_count or 0),
                ),
            )
            return ranked[0] if ranked else None
        preprint = preprints[0] if preprints else None

        def trusted(record: PaperMetadata) -> bool:
            if record.entry_type not in PUBLISHED:
                return False
            if (record.citation_count or 0) >= WELL_CITED:
                return True
            venue = [w for w in normalize_title(record.venue or "").split() if len(w) > 3]
            return bool(venue) and sum(w in page_one for w in venue) >= 0.6 * len(venue)

        published = sorted(
            (r for r in registered if trusted(r)), key=lambda r: -(r.citation_count or 0)
        )
        if published:
            return _merge(published[0], preprint) if preprint else published[0]
        return await self._published(preprint) if preprint else None

    async def _published(self, preprint: PaperMetadata) -> PaperMetadata:
        """An arXiv record, with the published version's details when arXiv knows its DOI."""
        if not preprint.doi:
            return preprint
        record = await self._crossref_doi(preprint.doi)
        if record is None or title_match(record.title, preprint.title) < 0.85:
            return preprint
        return _merge(record, preprint)

    async def _with_proceedings(self, record: PaperMetadata) -> PaperMetadata:
        return _completed(record, await self._proceedings(record))

    async def _proceedings(self, record: PaperMetadata) -> list[PaperMetadata]:
        """OpenAlex's records of a paper without a DOI. NeurIPS, ICML and ICLR register no DOIs, so
        Crossref does not know them; OpenAlex has their pages."""
        if record.doi or self._openalex is None:
            return []
        try:
            async with asyncio.timeout(PROCEEDINGS_SECONDS):
                found = await self._openalex.search_title(record.title)
        except (TimeoutError, *_FAILED) as error:
            logger.info("import.proceedings_failed", extra={"reason": str(error)})
            return []
        return [r for r in found if _same_work(record, r)]

    async def _crossref_doi(self, doi: str) -> PaperMetadata | None:
        if self._crossref is None:
            return None
        try:
            return await self._crossref.lookup_doi(doi)
        except _FAILED as error:
            logger.info("identify.failed", extra={"reason": str(error)})
            return None


def _key(link: str) -> tuple[LinkKind, str]:
    parsed = parse_link(link)
    return parsed.kind, parsed.value


def _seen(task: asyncio.Task[ImportedPdf]) -> None:
    """Mark a failure as seen: nobody may ever ask for this paper."""
    if not task.cancelled():
        task.exception()


async def _together[A, B](
    first: Coroutine[Any, Any, A], second: Coroutine[Any, Any, B]
) -> tuple[A, B]:
    """Both results. When one fails, the other is stopped and that error is raised."""
    tasks = asyncio.ensure_future(first), asyncio.ensure_future(second)
    try:
        return await asyncio.gather(*tasks)
    finally:
        for task in tasks:
            task.cancel()


def _completed(record: PaperMetadata, same: list[PaperMetadata]) -> PaperMetadata:
    """``record`` completed from the proceedings it appeared in, and with authors' accents, which
    arXiv often drops."""
    if not same:
        return record
    authors = with_accents(record.authors, tuple(a for r in same for a in r.authors))
    record = record.model_copy(update={"authors": authors})
    known = next((r for r in same if r.published_url), None)
    if known is None or record.entry_type not in (None, "article", "paper-conference"):
        return record
    return record.model_copy(
        update={
            "venue": record.venue or known.venue,
            "year": record.year if record.venue else known.year or record.year,
            "volume": record.volume or known.volume,
            "page_range": record.page_range or known.page_range,
            "published_url": known.published_url,
            "entry_type": "paper-conference",
        }
    )


def _same_work(ours: PaperMetadata, theirs: PaperMetadata) -> bool:
    if title_match(ours.title, theirs.title) < 0.97:
        return False
    if ours.year and theirs.year and abs(ours.year - theirs.year) > MAX_YEARS_APART:
        return False
    if ours.arxiv_id and theirs.arxiv_id:
        return ours.arxiv_id == theirs.arxiv_id
    first = normalize_title(ours.authors[0]) if ours.authors else ""
    return bool(first) and first in {normalize_title(a) for a in theirs.authors}


async def _with_printed_venue(record: PaperMetadata, data: bytes) -> PaperMetadata:
    try:
        return with_printed_venue(record, (await read_pdf(data)).pages[0])
    except (InvalidPdfError, IndexError):
        return record  # saving the paper reports an unreadable file


def _merge(published: PaperMetadata, other: PaperMetadata) -> PaperMetadata:
    """The published record, keeping what only the other record knows (arXiv ID, abstract, PDF)."""
    return published.model_copy(
        update={
            "arxiv_id": published.arxiv_id or other.arxiv_id,
            "abstract": other.abstract or published.abstract,
            "pdf_url": published.pdf_url or other.pdf_url,
            "authors": published.authors or other.authors,
            "year": published.year or other.year,
        }
    )
