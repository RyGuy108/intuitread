"""Semantic Scholar title match. Free without a key (a shared, rate-limited pool); a key from
semanticscholar.org/product/api raises the limit."""

import asyncio
from collections.abc import Awaitable, Callable

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.core.config import SETTINGS_FILE
from app.domain.paper import PaperMetadata
from app.providers.base import ProviderResponseError
from app.providers.openalex import normalize_doi

FIELDS = "title,authors,year,venue,abstract,externalIds,openAccessPdf,url"
SEARCH_FIELDS = f"{FIELDS},citationCount"

KEY_REFUSED = (
    f"Semantic Scholar refused the key set as SEMANTIC_SCHOLAR_API_KEY in {SETTINGS_FILE}."
)
SHARED_LIMIT = (
    "Without a key, Semantic Scholar shares one limit among everyone who uses it, and it is often "
    "full. A free key from semanticscholar.org/product/api, set as SEMANTIC_SCHOLAR_API_KEY in "
    f"{SETTINGS_FILE}, avoids that."
)


class _Author(BaseModel):
    name: str | None = None


class _Pdf(BaseModel):
    url: str | None = None


class _Paper(BaseModel):
    model_config = ConfigDict(extra="ignore", populate_by_name=True)

    title: str | None = None
    year: int | None = None
    venue: str | None = None
    abstract: str | None = None
    url: str | None = None
    authors: list[_Author] = Field(default_factory=list)
    external_ids: dict[str, str | int | None] | None = Field(default=None, alias="externalIds")
    open_access_pdf: _Pdf | None = Field(default=None, alias="openAccessPdf")
    citation_count: int | None = Field(default=None, alias="citationCount")


class _Match(BaseModel):
    data: list[_Paper] = Field(default_factory=list)


class SemanticScholarProvider:
    def __init__(
        self,
        client: httpx.AsyncClient,
        *,
        api_key: str | None = None,
        max_attempts: int = 3,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._client = client
        self._headers = {"x-api-key": api_key} if api_key else {}
        self._max_attempts = max_attempts
        self._sleep = sleep

    async def match_title(self, title: str) -> list[PaperMetadata]:
        """The paper whose title best matches ``title`` (an empty list when none does)."""
        if not title.strip():
            return []
        params = {"query": title.strip()[:300], "fields": FIELDS}
        payload = await self._get("/graph/v1/paper/search/match", params)
        if payload is None:  # "Title match not found"
            return []
        try:
            papers = _Match.model_validate(payload).data
        except ValidationError as error:
            raise ProviderResponseError("Semantic Scholar returned invalid data") from error
        return [to_metadata(paper) for paper in papers if paper.title]

    async def search_topic(
        self,
        topic: str,
        *,
        limit: int = 25,
        years: tuple[int | None, int | None] = (None, None),
    ) -> list[PaperMetadata]:
        """Papers about ``topic``, most relevant first (Semantic Scholar's relevance search)."""
        if not topic.strip():
            return []
        params = {"query": topic.strip()[:300], "fields": SEARCH_FIELDS, "limit": str(limit)}
        if any(years):
            params["year"] = f"{years[0] or ''}-{years[1] or ''}"
        payload = await self._get("/graph/v1/paper/search", params)
        if payload is None:
            return []
        try:
            papers = _Match.model_validate(payload).data
        except ValidationError as error:
            raise ProviderResponseError("Semantic Scholar returned invalid data") from error
        return [to_metadata(paper) for paper in papers if paper.title]

    async def _get(self, path: str, params: dict[str, str]) -> object | None:
        for attempt in range(self._max_attempts):
            try:
                response = await self._client.get(path, params=params, headers=self._headers)
                if response.status_code == 404:
                    return None
                response.raise_for_status()
                payload: object = response.json()
                return payload
            except (httpx.TimeoutException, httpx.TransportError, httpx.HTTPStatusError) as error:
                retryable = not isinstance(
                    error, httpx.HTTPStatusError
                ) or error.response.status_code in {429, 500, 502, 503, 504}
                if not retryable or attempt + 1 == self._max_attempts:
                    raise ProviderResponseError(
                        "Semantic Scholar request failed", advice=self._advice(error)
                    ) from error
                await self._sleep(float(2**attempt))
            except ValueError as error:
                raise ProviderResponseError("Semantic Scholar returned invalid JSON") from error
        raise ProviderResponseError("Semantic Scholar request failed")

    def _advice(self, error: httpx.HTTPError) -> str | None:
        code = error.response.status_code if isinstance(error, httpx.HTTPStatusError) else None
        if self._headers:
            return KEY_REFUSED if code in {401, 403} else None
        return SHARED_LIMIT if code == 429 else None


def to_metadata(paper: _Paper) -> PaperMetadata:
    ids = paper.external_ids or {}
    arxiv = ids.get("ArXiv")
    doi = ids.get("DOI")
    return PaperMetadata(
        title=" ".join((paper.title or "Untitled").split())[:500],
        authors=tuple(a.name for a in paper.authors if a.name),
        year=paper.year,
        venue=paper.venue[:300] if paper.venue else None,
        abstract=paper.abstract or None,
        doi=normalize_doi(str(doi)) if doi else None,
        arxiv_id=str(arxiv) if arxiv else None,
        landing_page_url=paper.url,
        pdf_url=paper.open_access_pdf.url if paper.open_access_pdf else None,
        citation_count=paper.citation_count,
    )
