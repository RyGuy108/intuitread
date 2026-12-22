"""Crossref: the publisher's own record of a paper, by DOI or by title.

Crossref is where journals and conferences register their papers, so its record carries what a
reference list needs: the venue's full name, volume, issue, pages and publisher. It needs no key.
"""

import asyncio
import html
import re
from collections.abc import Awaitable, Callable, Sequence
from typing import Any

import httpx

from app.domain.paper import PaperMetadata
from app.providers.base import PaperNotFoundError, ProviderResponseError

# Crossref work types, as the citation styles (CSL) name them.
ENTRY_TYPES = {
    "journal-article": "article-journal",
    "proceedings-article": "paper-conference",
    "posted-content": "article",
    "book-chapter": "chapter",
    "book-section": "chapter",
    "book-part": "chapter",
    "book": "book",
    "monograph": "book",
    "edited-book": "book",
    "reference-book": "book",
    "dissertation": "thesis",
    "report": "report",
    "report-component": "report",
    "dataset": "dataset",
}
# The most DOIs asked for in one request, which keeps its address to an ordinary length.
MAX_DOIS = 20
_TAG = re.compile(r"<[^>]+>")
_ARXIV_DOI = re.compile(r"^10\.48550/arxiv\.(.+)$", re.IGNORECASE)


class CrossrefProvider:
    def __init__(
        self,
        client: httpx.AsyncClient,
        *,
        mailto: str | None = None,
        max_attempts: int = 2,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._client = client
        # Crossref answers faster for callers that say who they are ("polite pool").
        self._params = {"mailto": mailto} if mailto else {}
        self._max_attempts = max_attempts
        self._sleep = sleep

    async def lookup_doi(self, doi: str) -> PaperMetadata:
        payload = await self._get(f"/works/{doi}", {}, missing=f"Crossref has no DOI {doi}")
        return to_metadata(_message(payload))

    async def search_title(self, title: str, *, max_results: int = 5) -> list[PaperMetadata]:
        """Works whose details best match ``title``, most relevant first."""
        cleaned = " ".join(title.split())[:300]
        if not cleaned:
            return []
        payload = await self._get(
            "/works",
            {"query.bibliographic": cleaned, "rows": max_results},
            missing="Crossref search failed",
        )
        items = _message(payload).get("items")
        if not isinstance(items, list):
            raise ProviderResponseError("Crossref returned an unexpected response")
        return [to_metadata(item) for item in items if isinstance(item, dict) and _title(item)]

    async def by_dois(self, dois: Sequence[str]) -> list[PaperMetadata]:
        """The records of up to MAX_DOIS DOIs in one request, in no particular order."""
        # A comma would end the filter early.
        safe = [doi for doi in dois if not re.search(r"[,\s]", doi)][:MAX_DOIS]
        if not safe:
            return []
        payload = await self._get(
            "/works",
            {"filter": ",".join(f"doi:{doi}" for doi in safe), "rows": len(safe)},
            missing="Crossref search failed",
        )
        items = _message(payload).get("items")
        if not isinstance(items, list):
            raise ProviderResponseError("Crossref returned an unexpected response")
        return [to_metadata(item) for item in items if isinstance(item, dict) and _title(item)]

    async def _get(self, path: str, params: dict[str, str | int], *, missing: str) -> Any:
        for attempt in range(self._max_attempts):
            try:
                response = await self._client.get(path, params={**params, **self._params})
                if response.status_code == 404:
                    raise PaperNotFoundError(missing)
                response.raise_for_status()
                return response.json()
            except (httpx.TimeoutException, httpx.TransportError, httpx.HTTPStatusError) as error:
                retryable = not isinstance(
                    error, httpx.HTTPStatusError
                ) or error.response.status_code in {429, 500, 502, 503, 504}
                if not retryable or attempt + 1 == self._max_attempts:
                    raise ProviderResponseError("Crossref request failed") from error
                await self._sleep(float(2**attempt))
            except ValueError as error:
                raise ProviderResponseError("Crossref returned invalid JSON") from error
        raise ProviderResponseError("Crossref request failed")


def _message(payload: Any) -> dict[str, Any]:
    message = payload.get("message") if isinstance(payload, dict) else None
    if not isinstance(message, dict):
        raise ProviderResponseError("Crossref returned an unexpected response")
    return message


def _text(value: Any) -> str:
    """Plain text from a Crossref string, which may carry JATS or MathML tags and entities."""
    return " ".join(html.unescape(_TAG.sub(" ", str(value or ""))).split())


def _first(work: dict[str, Any], key: str) -> str:
    value = work.get(key)
    if isinstance(value, list):
        value = value[0] if value else ""
    return _text(value)


def _title(work: dict[str, Any]) -> str:
    title = _first(work, "title")
    subtitle = _first(work, "subtitle")
    if title and subtitle and subtitle.lower() not in title.lower():
        return f"{title}: {subtitle}"
    return title


def author_name(author: dict[str, Any]) -> str | None:
    """One author as IntuitRead stores names: "Given Family", "Family, Given" when the family
    name alone would be misread, and "{Name}" for a collaboration or other organization."""
    family, given = _text(author.get("family")), _text(author.get("given"))
    if family:
        if not given:
            return family if " " not in family else f"{{{family}}}"
        # "Le Cun" would otherwise read as given "Yann Le", family "Cun".
        return (
            f"{family}, {given}" if " " in family and family[0].isupper() else f"{given} {family}"
        )
    name = _text(author.get("name"))
    return f"{{{name}}}" if name else None


def _year(work: dict[str, Any]) -> int | None:
    # The print date is the one a reference gives; "issued" is the earliest of print and online.
    for key in ("published-print", "issued", "published", "published-online", "created"):
        parts = (work.get(key) or {}).get("date-parts")
        if isinstance(parts, list) and parts and isinstance(parts[0], list) and parts[0]:
            year = parts[0][0]
            if isinstance(year, int) and 1400 <= year <= 2200:
                return year
    return None


def to_metadata(work: dict[str, Any]) -> PaperMetadata:
    doi = str(work.get("DOI") or "").strip().lower() or None
    arxiv = _ARXIV_DOI.match(doi) if doi else None
    authors = [
        name for a in work.get("author") or [] if isinstance(a, dict) if (name := author_name(a))
    ]
    kind = str(work.get("type") or "")
    pages = _text(work.get("page")) or _text(work.get("article-number"))
    abstract = _text(work.get("abstract"))
    return PaperMetadata(
        title=(_title(work) or "Untitled")[:500],
        authors=tuple(authors),
        year=_year(work),
        venue=_first(work, "container-title")[:300] or None,
        abstract=re.sub(r"^abstract\s*[:.]?\s*", "", abstract, flags=re.IGNORECASE) or None,
        doi=None if arxiv else doi,
        arxiv_id=re.sub(r"v\d+$", "", arxiv.group(1)) if arxiv else None,
        landing_page_url=f"https://doi.org/{doi}" if doi else None,
        citation_count=work.get("is-referenced-by-count")
        if isinstance(work.get("is-referenced-by-count"), int)
        else None,
        volume=_text(work.get("volume"))[:50] or None,
        issue=_text(work.get("issue"))[:50] or None,
        page_range=pages.replace("--", "-")[:50] or None,
        publisher=_text(work.get("publisher"))[:300] or None,
        source="crossref",
        entry_type=ENTRY_TYPES.get(
            kind, "article-journal" if work.get("container-title") else "article"
        ),
    )
