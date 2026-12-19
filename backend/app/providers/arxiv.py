"""arXiv lookup by ID. The Atom parsing and retry loop come from Research Atlas."""

import asyncio
import re
from collections.abc import Awaitable, Callable
from xml.etree import ElementTree

import httpx

from app.domain.paper import PaperMetadata
from app.providers.base import PaperNotFoundError, ProviderResponseError

ATOM = "http://www.w3.org/2005/Atom"
ARXIV = "http://arxiv.org/schemas/atom"
NAMESPACES = {"atom": ATOM, "arxiv": ARXIV}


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
        params: dict[str, str | int] = {"id_list": arxiv_id, "max_results": 1}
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
        papers = parse_arxiv_feed(response.text)
        if not papers:
            raise PaperNotFoundError(f"arXiv has no paper {arxiv_id}")
        return papers[0]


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
    return PaperMetadata(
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
    )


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
