"""arXiv lookup by ID. The Atom parsing and retry loop come from Research Atlas."""

import asyncio
import re
from collections.abc import Awaitable, Callable, Sequence
from xml.etree import ElementTree

import httpx

from app.domain.paper import PaperMetadata
from app.domain.printed_venue import with_comment_venue
from app.providers.base import PaperNotFoundError, ProviderResponseError

ATOM = "http://www.w3.org/2005/Atom"
ARXIV = "http://arxiv.org/schemas/atom"
NAMESPACES = {"atom": ATOM, "arxiv": ARXIV}


STOP_WORDS = frozenset(
    [
        "a",
        "an",
        "and",
        "are",
        "as",
        "at",
        "by",
        "for",
        "from",
        "how",
        "in",
        "into",
        "is",
        "it",
        "of",
        "on",
        "or",
        "the",
        "to",
        "via",
        "what",
        "why",
        "with",
    ]
)


class ArxivProvider:
    def __init__(
        self,
        client: httpx.AsyncClient,
        *,
        max_attempts: int = 3,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._client = client
        self._max_attempts = max_attempts
        self._sleep = sleep

    async def lookup(self, arxiv_id: str) -> PaperMetadata:
        papers = await self._query({"id_list": arxiv_id, "max_results": 1})
        if not papers:
            raise PaperNotFoundError(f"arXiv has no paper {arxiv_id}")
        return papers[0]

    async def by_ids(self, arxiv_ids: Sequence[str]) -> list[PaperMetadata]:
        """The papers with these IDs, in one request."""
        if not arxiv_ids:
            return []
        return await self._query({"id_list": ",".join(arxiv_ids), "max_results": len(arxiv_ids)})

    async def search_title(self, title: str, *, max_results: int = 5) -> list[PaperMetadata]:
        """Papers whose title contains the words of ``title``, best matches first."""
        words = re.findall(r"[A-Za-z0-9]+", title)[:20]
        if not words:
            return []
        # The exact phrase finds the paper; arXiv skips stop words ("is", "all") when they are
        # searched on their own, so a word-by-word query would miss "Attention Is All You Need".
        phrase = " ".join(words)
        found = await self._query({"search_query": f'ti:"{phrase}"', "max_results": max_results})
        if found:
            return found
        # A slightly misremembered title: fall back to its longer words, in any order.
        long_words = [w for w in words if len(w) > 3][:10]
        if len(long_words) < 2:
            return []
        query = " AND ".join(f"ti:{word}" for word in long_words)
        return await self._query({"search_query": query, "max_results": max_results})

    async def search_topic(
        self,
        topic: str,
        *,
        limit: int = 25,
        years: tuple[int | None, int | None] = (None, None),
    ) -> list[PaperMetadata]:
        """Papers whose title or abstract mention every word of ``topic``, most relevant first."""
        # arXiv matches stop words literally, so "chain of thought" with "all:of" finds nothing.
        words = [
            w
            for w in re.findall(r"[A-Za-z0-9]+", topic)
            if len(w) > 1 and w.lower() not in STOP_WORDS
        ][:12]
        if not words:
            return []
        query = " AND ".join(f"all:{word}" for word in words)
        if any(years):
            start, end = years[0] or 1991, years[1] or 2100
            query += f" AND submittedDate:[{start}01010000 TO {end}12312359]"
        return await self._query(
            {"search_query": query, "max_results": limit, "sortBy": "relevance"}
        )

    async def _query(self, params: dict[str, str | int]) -> list[PaperMetadata]:
        for attempt in range(self._max_attempts):
            try:
                response = await self._client.get("/api/query", params=params)
                response.raise_for_status()
                break
            except (httpx.TimeoutException, httpx.TransportError, httpx.HTTPStatusError) as error:
                retryable = not isinstance(
                    error, httpx.HTTPStatusError
                ) or error.response.status_code in {429, 500, 502, 503, 504}
                if not retryable or attempt + 1 == self._max_attempts:
                    raise ProviderResponseError("arXiv request failed") from error
                await self._sleep(float(2**attempt))
        return parse_arxiv_feed(response.text)


def parse_arxiv_feed(content: str) -> list[PaperMetadata]:
    try:
        root = ElementTree.fromstring(content)
    except ElementTree.ParseError as error:
        raise ProviderResponseError("arXiv returned invalid Atom XML") from error
    # arXiv answers an unknown id with an entry that has no title.
    return [
        _parse_entry(entry)
        for entry in root.findall("atom:entry", NAMESPACES)
        if (entry.findtext("atom:title", namespaces=NAMESPACES) or "").strip()
    ]


def _parse_entry(entry: ElementTree.Element) -> PaperMetadata:
    entry_id = _required_text(entry, "atom:id")
    provider_id = re.sub(r"v\d+$", "", entry_id.split("/abs/", 1)[-1])
    links = entry.findall("atom:link", NAMESPACES)
    landing_url = next(
        (link.get("href") for link in links if link.get("rel") == "alternate"), entry_id
    )
    pdf_url = next(
        (
            link.get("href")
            for link in links
            if link.get("title") == "pdf" or link.get("type") == "application/pdf"
        ),
        None,
    )
    published = _required_text(entry, "atom:published")
    record = PaperMetadata(
        title=_normalize_space(_required_text(entry, "atom:title")),
        abstract=_normalize_space(_optional_text(entry, "atom:summary") or "") or None,
        authors=tuple(
            _normalize_space(_required_text(author, "atom:name"))
            for author in entry.findall("atom:author", NAMESPACES)
        ),
        doi=_optional_text(entry, "arxiv:doi"),
        arxiv_id=provider_id,
        year=int(published[:4]) if published[:4].isdigit() else None,
        venue=_optional_text(entry, "arxiv:journal_ref"),
        landing_page_url=landing_url,
        pdf_url=pdf_url,
        entry_type="article",
        source="arxiv",
    )
    return with_comment_venue(record, _optional_text(entry, "arxiv:comment") or "")


def _required_text(element: ElementTree.Element, path: str) -> str:
    value = element.findtext(path, namespaces=NAMESPACES)
    if value is None or not value.strip():
        raise ProviderResponseError(f"arXiv entry is missing {path}")
    return value.strip()


def _optional_text(element: ElementTree.Element, path: str) -> str | None:
    value = element.findtext(path, namespaces=NAMESPACES)
    return value.strip() if value and value.strip() else None


def _normalize_space(value: str) -> str:
    return " ".join(value.split())
