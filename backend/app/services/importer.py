import asyncio
import logging
from dataclasses import dataclass

from app.domain.paper import PaperMetadata
from app.providers.arxiv import ArxivProvider
from app.providers.base import (
    PaperNotFoundError,
    ProviderConfigurationError,
    ProviderResponseError,
)
from app.providers.openalex import OpenAlexProvider
from app.services.link_parser import LinkKind, parse_link
from app.services.paper_check import normalize_title
from app.services.pdf_fetcher import PdfDownloadError, PdfFetcher
from app.services.pdf_text import extract_pdf

logger = logging.getLogger(__name__)

# An upload waits this long at most for arXiv to supply the paper's details.
IDENTIFY_SECONDS = 8.0


@dataclass(frozen=True)
class ImportedPdf:
    data: bytes
    metadata: PaperMetadata | None
    source_url: str
    filename: str


class LinkImporter:
    """Turns a pasted arXiv link, DOI or PDF URL into PDF bytes plus whatever metadata exists."""

    def __init__(
        self,
        *,
        arxiv: ArxivProvider,
        openalex: OpenAlexProvider | None,
        fetcher: PdfFetcher,
        arxiv_pdf_base_url: str,
    ) -> None:
        self._arxiv = arxiv
        self._openalex = openalex
        self._fetcher = fetcher
        self._arxiv_pdf_base_url = arxiv_pdf_base_url.rstrip("/")

    async def fetch(self, link: str) -> ImportedPdf:
        parsed = parse_link(link)
        if parsed.kind is LinkKind.ARXIV:
            metadata = await self._arxiv.lookup(parsed.value)
            pdf_url = f"{self._arxiv_pdf_base_url}/pdf/{parsed.value}"
            data = await self._fetcher.fetch(pdf_url)
            return ImportedPdf(
                data, metadata, metadata.landing_page_url or pdf_url, f"{parsed.value}.pdf"
            )
        if parsed.kind is LinkKind.DOI:
            if self._openalex is None:
                raise ProviderConfigurationError(
                    "DOI import needs OPENALEX_API_KEY; create a free key at "
                    "openalex.org/settings/api, or upload the PDF instead"
                )
            metadata = await self._openalex.lookup_doi(parsed.value)
            if metadata.arxiv_id:
                pdf_url = f"{self._arxiv_pdf_base_url}/pdf/{metadata.arxiv_id}"
            elif metadata.pdf_url:
                pdf_url = metadata.pdf_url
            else:
                raise PdfDownloadError(
                    "found the paper, but it has no open-access PDF; download it from the "
                    "publisher and upload the file"
                )
            data = await self._fetcher.fetch(pdf_url)
            return ImportedPdf(data, metadata, f"https://doi.org/{parsed.value}", "paper.pdf")
        data = await self._fetcher.fetch(parsed.value)
        name = parsed.value.rstrip("/").rsplit("/", 1)[-1] or "paper.pdf"
        return ImportedPdf(data, await self.identify(data), parsed.value, name)

    async def identify(self, data: bytes) -> PaperMetadata | None:
        """The arXiv record of a PDF that carries arXiv's stamp, or None.

        A PDF rarely names its authors or year, so without this an uploaded paper had neither,
        and its citation was unusable. The record counts only when its title is on page one.
        """
        extracted = extract_pdf(data)
        if extracted.arxiv_id is None:
            return None
        try:
            async with asyncio.timeout(IDENTIFY_SECONDS):
                found = await self._arxiv.lookup(extracted.arxiv_id)
        except (PaperNotFoundError, ProviderResponseError, TimeoutError) as error:
            logger.info("identify.failed", extra={"reason": str(error) or "timeout"})
            return None
        # Compared without spaces: a title may be split over lines or set in small capitals.
        title = normalize_title(found.title).replace(" ", "")
        page = normalize_title(extracted.pages[0]).replace(" ", "")
        return found if title and title in page else None
