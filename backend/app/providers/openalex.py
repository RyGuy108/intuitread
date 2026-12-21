"""OpenAlex lookup by DOI. Work parsing and abstract restoration come from Research Atlas."""

import asyncio
import re
from collections.abc import Awaitable, Callable

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.domain.paper import PaperMetadata
from app.providers.base import (
    PaperNotFoundError,
    ProviderConfigurationError,
    ProviderResponseError,
)


class _AuthorDetails(BaseModel):
    display_name: str


class _Authorship(BaseModel):
    author: _AuthorDetails


class _Source(BaseModel):
    display_name: str


class _Location(BaseModel):
    landing_page_url: str | None = None
    pdf_url: str | None = None
    source: _Source | None = None


class _ExternalIds(BaseModel):
    arxiv: str | None = None


class _Work(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str
    doi: str | None = None
    title: str | None = None
    publication_year: int | None = None
    publication_date: str | None = None
    abstract_inverted_index: dict[str, list[int]] | None = None
    authorships: list[_Authorship] = Field(default_factory=list)
    primary_location: _Location | None = None
    best_oa_location: _Location | None = None
    ids: _ExternalIds = Field(default_factory=_ExternalIds)
    cited_by_count: int | None = None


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
        if not api_key:
            raise ProviderConfigurationError(
                "DOI import needs OPENALEX_API_KEY; create a free key at openalex.org/settings/api"
            )
        self._client = client
        self._api_key = api_key
        self._max_attempts = max_attempts
        self._sleep = sleep

    async def lookup_doi(self, doi: str) -> PaperMetadata:
        payload = await self._get(
            f"/works/doi:{doi}", {}, missing=f"OpenAlex has no work with DOI {doi}"
        )
        try:
            work = _Work.model_validate(payload)
        except ValidationError as error:
            raise ProviderResponseError("OpenAlex returned invalid work data") from error
        return to_metadata(work)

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

    async def search_topic(self, topic: str, *, limit: int = 25) -> list[PaperMetadata]:
        """Works about ``topic``, most relevant first (OpenAlex full-text search)."""
        cleaned = " ".join(re.findall(r"[^\s,:|]+", topic))
        if not cleaned:
            return []
        payload = await self._get(
            "/works",
            {"search": cleaned, "per-page": limit, "filter": "type:article|preprint"},
            missing="OpenAlex search failed",
        )
        try:
            works = _WorkList.model_validate(payload).results
        except ValidationError as error:
            raise ProviderResponseError("OpenAlex returned invalid search data") from error
        return [to_metadata(work) for work in works if work.title]

    async def _get(self, path: str, params: dict[str, str | int], *, missing: str) -> object:
        for attempt in range(self._max_attempts):
            try:
                response = await self._client.get(path, params={**params, "api_key": self._api_key})
                if response.status_code == 404:
                    raise PaperNotFoundError(missing)
                response.raise_for_status()
                return response.json()
            except (httpx.TimeoutException, httpx.TransportError, httpx.HTTPStatusError) as error:
                retryable = not isinstance(
                    error, httpx.HTTPStatusError
                ) or error.response.status_code in {429, 500, 502, 503, 504}
                if not retryable or attempt + 1 == self._max_attempts:
                    raise ProviderResponseError("OpenAlex request failed") from error
                await self._sleep(float(2**attempt))
            except ValueError as error:
                raise ProviderResponseError("OpenAlex returned invalid JSON") from error
        raise ProviderResponseError("OpenAlex request failed")


def to_metadata(work: _Work) -> PaperMetadata:
    location = work.primary_location or _Location()
    oa = work.best_oa_location or _Location()
    return PaperMetadata(
        title=" ".join((work.title or "Untitled").split())[:500],
        abstract=_restore_abstract(work.abstract_inverted_index) or None,
        authors=tuple(item.author.display_name for item in work.authorships),
        doi=normalize_doi(work.doi),
        arxiv_id=_normalize_arxiv_id(work.ids.arxiv),
        year=work.publication_year or _year(work.publication_date),
        venue=location.source.display_name[:300] if location.source else None,
        landing_page_url=location.landing_page_url or work.id,
        pdf_url=oa.pdf_url or location.pdf_url,
        citation_count=work.cited_by_count,
        source="openalex",
    )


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
    return re.sub(r"v\d+$", "", arxiv_id.split("/abs/", 1)[-1].rsplit("/", 1)[-1])
