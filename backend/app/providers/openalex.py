"""OpenAlex: DOI lookup, topic search and citation links. Work parsing and abstract restoration
come from Research Atlas. Works without a key on a small daily allowance (about 100 searches); a
free key from openalex.org/settings/api raises it tenfold."""

import asyncio
import re
from collections.abc import Awaitable, Callable, Sequence

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.core.config import SETTINGS_FILE
from app.domain.paper import PaperMetadata
from app.providers.base import (
    PaperNotFoundError,
    ProviderResponseError,
)

ALLOWANCE_USED = "Today's OpenAlex allowance for your key is used up. It refills within a day."
ALLOWANCE_USED_NO_KEY = (
    "The small daily allowance OpenAlex gives without a key is used up. It refills within a day. "
    f"A free key from openalex.org/settings/api, set as OPENALEX_API_KEY in {SETTINGS_FILE}, "
    "allows ten times as much."
)
NEW_KEY = (
    "OpenAlex lets a new key do only so much every few minutes. Try again in about five minutes."
)
KEY_REFUSED = (
    f"OpenAlex refused the key set as OPENALEX_API_KEY in {SETTINGS_FILE}. Copy it again from "
    "openalex.org/settings/api, and check that the account's email address is confirmed."
)


class _AuthorDetails(BaseModel):
    display_name: str


class _Authorship(BaseModel):
    author: _AuthorDetails


class _Source(BaseModel):
    display_name: str


class _Biblio(BaseModel):
    volume: str | None = None
    issue: str | None = None
    first_page: str | None = None
    last_page: str | None = None


class _Location(BaseModel):
    landing_page_url: str | None = None
    pdf_url: str | None = None
    source: _Source | None = None


# What counts as a paper: leaves out datasets, peer reviews, errata and the like. Reports are in
# because OpenAlex files working papers (NBER and others) there, often as a paper's main record.
PAPER_TYPES = "article|preprint|review|report|conference-paper|book-chapter|dissertation"
SEARCH_FIELDS = (
    "id,doi,title,type,publication_year,publication_date,abstract_inverted_index,authorships,"
    "primary_location,best_oa_location,ids,cited_by_count,referenced_works,"
    "is_retracted,biblio"
)
# Where conferences that register no DOIs put a page for each paper.
PROCEEDINGS = re.compile(
    r"https?://(?:proceedings\.neurips\.cc/|papers\.n(?:eur)?ips\.cc/|proceedings\.mlr\.press/v\d+/"
    r"|openreview\.net/forum\?id=|openaccess\.thecvf\.com/content)"
)
RETRACTED_TITLE = re.compile(r"\W*retracted( article| paper)?\s*:", re.IGNORECASE)
# The most IDs OpenAlex takes in one filter.
MAX_IDS = 100


class _ExternalIds(BaseModel):
    arxiv: str | None = None


class _Work(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str
    doi: str | None = None
    title: str | None = None
    type: str | None = None
    publication_year: int | None = None
    publication_date: str | None = None
    abstract_inverted_index: dict[str, list[int]] | None = None
    authorships: list[_Authorship] = Field(default_factory=list)
    primary_location: _Location | None = None
    best_oa_location: _Location | None = None
    locations: list[_Location] = Field(default_factory=list)
    ids: _ExternalIds = Field(default_factory=_ExternalIds)
    cited_by_count: int | None = None
    referenced_works: list[str] = Field(default_factory=list)
    is_retracted: bool | None = None
    biblio: _Biblio = Field(default_factory=_Biblio)


class _WorkList(BaseModel):
    results: list[_Work] = Field(default_factory=list)


class OpenAlexProvider:
    def __init__(
        self,
        client: httpx.AsyncClient,
        *,
        api_key: str | None,
        max_attempts: int = 3,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._client = client
        self._api_key = api_key
        self._max_attempts = max_attempts
        self._sleep = sleep
        # Dollars left of the allowance, as of the last answer (None until OpenAlex says).
        self.remaining_usd: float | None = None

    async def lookup_doi(self, doi: str) -> PaperMetadata:
        return (await self.open_pdfs(doi))[0]

    async def open_pdfs(self, doi: str) -> tuple[PaperMetadata, list[str]]:
        """A DOI's record and the PDF links of every copy OpenAlex knows, the best first."""
        payload = await self._get(
            f"/works/doi:{doi}", {}, missing=f"OpenAlex has no work with DOI {doi}"
        )
        try:
            work = _Work.model_validate(payload)
        except ValidationError as error:
            raise ProviderResponseError("OpenAlex returned invalid work data") from error
        places = [work.best_oa_location, work.primary_location, *work.locations]
        links = dict.fromkeys(p.pdf_url for p in places if p is not None and p.pdf_url)
        return to_metadata(work), list(links)

    async def search_title(self, title: str, *, max_results: int = 5) -> list[PaperMetadata]:
        """Works whose title matches ``title``, most relevant first."""
        cleaned = " ".join(re.findall(r"[^\s,:|]+", title))
        if not cleaned:
            return []
        payload = await self._get(
            "/works",
            {"filter": f"title.search:{cleaned}", "per-page": max_results},
            missing="OpenAlex search failed",
        )
        try:
            works = _WorkList.model_validate(payload).results
        except ValidationError as error:
            raise ProviderResponseError("OpenAlex returned invalid search data") from error
        return [to_metadata(work) for work in works if work.title]

    async def search_papers(
        self,
        query: str,
        *,
        limit: int = 50,
        years: tuple[int | None, int | None] = (None, None),
        most_cited: bool = False,
        full_text: bool = False,
    ) -> list[PaperMetadata]:
        """Papers whose title or abstract has every word of ``query`` (or, with ``full_text``,
        anywhere in the paper), best match first or most cited first."""
        # Commas, colons, pipes and brackets are filter syntax, and so are capitalised operators.
        words = re.findall(r"[^\W_][\w\-./+']*", query)
        cleaned = " ".join(w.lower() if w in {"AND", "OR", "NOT"} else w for w in words)
        if not cleaned:
            return []
        scope = "fulltext" if full_text else "title_and_abstract"
        filters = [f"{scope}.search:{cleaned}", f"type:{PAPER_TYPES}"]
        if any(years):
            filters.append(f"publication_year:{years[0] or ''}-{years[1] or ''}")
        params: dict[str, str | int] = {"filter": ",".join(filters), "per_page": limit}
        if most_cited:
            params["sort"] = "cited_by_count:desc"
        return await self._list(params)

    async def by_ids(self, ids: Sequence[str]) -> list[PaperMetadata]:
        """The papers among up to 100 OpenAlex IDs, in no particular order."""
        if not ids:
            return []
        wanted = "|".join(ids[:MAX_IDS])
        return await self._list(
            {"filter": f"openalex:{wanted},type:{PAPER_TYPES}", "per_page": MAX_IDS}
        )

    async def by_dois(self, dois: Sequence[str]) -> list[PaperMetadata]:
        # A comma or pipe inside a DOI would break the filter apart.
        safe = [doi for doi in dois if not re.search(r"[,|\s]", doi)][:MAX_IDS]
        if not safe:
            return []
        return await self._list({"filter": f"doi:{'|'.join(safe)}", "per_page": MAX_IDS})

    async def citing(self, openalex_id: str, *, limit: int = 50) -> list[PaperMetadata]:
        """The most cited papers that cite this one."""
        return await self._list(
            {
                "filter": f"cites:{openalex_id},type:{PAPER_TYPES}",
                "sort": "cited_by_count:desc",
                "per_page": limit,
            }
        )

    async def _list(self, params: dict[str, str | int]) -> list[PaperMetadata]:
        payload = await self._get(
            "/works", {**params, "select": SEARCH_FIELDS}, missing="OpenAlex search failed"
        )
        try:
            works = _WorkList.model_validate(payload).results
        except ValidationError as error:
            raise ProviderResponseError("OpenAlex returned invalid search data") from error
        return [to_metadata(work) for work in works if work.title]

    async def _get(self, path: str, params: dict[str, str | int], *, missing: str) -> object:
        if self._api_key:
            params = {**params, "api_key": self._api_key}
        for attempt in range(self._max_attempts):
            try:
                response = await self._client.get(path, params=params)
                self._note_allowance(response)
                if response.status_code == 404:
                    raise PaperNotFoundError(missing)
                response.raise_for_status()
                return response.json()
            except (httpx.TimeoutException, httpx.TransportError, httpx.HTTPStatusError) as error:
                retryable = not isinstance(
                    error, httpx.HTTPStatusError
                ) or error.response.status_code in {429, 500, 502, 503, 504}
                advice = (
                    self._advice(error.response)
                    if isinstance(error, httpx.HTTPStatusError)
                    else None
                )
                if advice or not retryable or attempt + 1 == self._max_attempts:
                    raise ProviderResponseError("OpenAlex request failed", advice=advice) from error
                await self._sleep(float(2**attempt))
            except ValueError as error:
                raise ProviderResponseError("OpenAlex returned invalid JSON") from error
        raise ProviderResponseError("OpenAlex request failed")

    def _note_allowance(self, response: httpx.Response) -> None:
        try:
            left = float(response.headers["X-RateLimit-Remaining-USD"])
            prepaid = float(response.headers.get("X-RateLimit-Prepaid-Remaining-USD", 0))
        except (KeyError, ValueError):
            return
        self.remaining_usd = left + prepaid

    def _advice(self, response: httpx.Response) -> str | None:
        """What to do about a refusal that a retry won't change."""
        if response.status_code in {401, 403}:
            return KEY_REFUSED if self._api_key else None
        if response.status_code != 429:
            return None
        try:
            body = response.json()
        except ValueError:
            return None
        reason = body.get("reason") if isinstance(body, dict) else None
        if reason == "first_dollar":
            return NEW_KEY
        if reason == "daily_budget":
            return ALLOWANCE_USED if self._api_key else ALLOWANCE_USED_NO_KEY
        return None  # too many requests a second: the next try can go through


def to_metadata(work: _Work) -> PaperMetadata:
    location = work.primary_location or _Location()
    oa = work.best_oa_location or _Location()
    page = _published_page(work) if work.type == "conference-paper" else None
    return PaperMetadata(
        title=" ".join((work.title or "Untitled").split())[:500],
        abstract=_restore_abstract(work.abstract_inverted_index) or None,
        authors=tuple(item.author.display_name for item in work.authorships),
        doi=normalize_doi(work.doi),
        arxiv_id=_normalize_arxiv_id(work.ids.arxiv),
        year=work.publication_year or _year(work.publication_date),
        venue=location.source.display_name[:300] if location.source else None,
        landing_page_url=location.landing_page_url or work.id,
        published_url=page,
        volume=_volume(work, page),
        issue=work.biblio.issue,
        page_range=_page_range(work.biblio),
        entry_type="paper-conference" if page else None,
        pdf_url=oa.pdf_url or location.pdf_url,
        citation_count=work.cited_by_count,
        source="openalex",
        openalex_id=_short_id(work.id),
        references=tuple(_short_id(r) for r in work.referenced_works),
        # OpenAlex's own flag misses some that the publisher has marked in the title.
        retracted=bool(work.is_retracted) or bool(RETRACTED_TITLE.match(work.title or "")),
    )


def _published_page(work: _Work) -> str | None:
    """The paper's page in its proceedings, for the conferences that publish their own."""
    for place in [work.primary_location, *work.locations]:
        url = (place.landing_page_url if place else None) or ""
        if PROCEEDINGS.match(url):
            return re.sub(r"^http:", "https:", url)
    return None


def _volume(work: _Work, page: str | None) -> str | None:
    # OpenAlex leaves out the volume of the Proceedings of Machine Learning Research, which is
    # in the address.
    series = re.search(r"mlr\.press/v(\d+)/", page or "")
    return series.group(1) if series else work.biblio.volume


def _page_range(biblio: _Biblio) -> str | None:
    first, last = biblio.first_page, biblio.last_page
    return f"{first}-{last}" if first and last and first != last else first


def _short_id(url: str) -> str:
    return url.rsplit("/", 1)[-1]


def _year(value: str | None) -> int | None:
    return int(value[:4]) if value and value[:4].isdigit() else None


def _restore_abstract(index: dict[str, list[int]] | None) -> str:
    if not index:
        return ""
    final_position = max(position for positions in index.values() for position in positions)
    words = [""] * (final_position + 1)
    for word, positions in index.items():
        for position in positions:
            words[position] = word
    return " ".join(word for word in words if word)


def normalize_doi(doi: str | None) -> str | None:
    if not doi:
        return None
    return re.sub(r"^https?://(?:dx\.)?doi\.org/", "", doi, flags=re.IGNORECASE).lower()


def _normalize_arxiv_id(arxiv_id: str | None) -> str | None:
    if not arxiv_id:
        return None
    # Papers from before 2007 have a slash in the ID itself ("hep-th/9901001").
    return re.sub(r"v\d+$", "", arxiv_id.split("/abs/", 1)[-1])
