"""A small client for the Zotero Web API (api.zotero.org/v3), enough to import a library."""

import re
from dataclasses import dataclass
from typing import Any

import httpx

from app.domain.paper import PaperMetadata
from app.providers.base import ProviderResponseError
from app.services.pdf_text import looks_like_pdf

PDF_LINK_MODES = {"imported_file", "imported_url"}
MAX_REDIRECTS = 5
PAGE = 100
MAX_CHILDREN = 5000
SKIPPED_TYPES = {"note", "attachment", "annotation"}
# Zotero item types, as the citation styles (CSL) name them.
ITEM_TYPES = {
    "journalArticle": "article-journal",
    "conferencePaper": "paper-conference",
    "preprint": "article",
    "book": "book",
    "bookSection": "chapter",
    "thesis": "thesis",
    "report": "report",
}
_ARXIV = re.compile(r"arxiv[:\s/]*(?:abs/)?(\d{4}\.\d{4,5})", re.IGNORECASE)
_YEAR = re.compile(r"\b(1[5-9]\d\d|20\d\d)\b")


class ZoteroAuthError(RuntimeError):
    """Raised when Zotero rejects the user ID or API key."""


@dataclass(frozen=True)
class ZoteroCollection:
    key: str
    name: str
    item_count: int


@dataclass(frozen=True)
class ZoteroItem:
    key: str
    metadata: PaperMetadata


@dataclass(frozen=True)
class ZoteroAnnotation:
    key: str
    file_key: str
    # "highlight", "underline", "note", "text", "image" or "ink".
    type: str
    text: str
    comment: str
    color: str
    # JSON, as Zotero keeps it: the page, from 0, and rectangles on it.
    position: str


@dataclass(frozen=True)
class ZoteroNote:
    key: str
    html: str


@dataclass(frozen=True)
class ZoteroChildren:
    """What hangs from an item: its PDFs, best first, and the notes on it."""

    # Those with a file in Zotero's storage.
    stored: tuple[str, ...]
    # Also those kept only on the reader's computer, whose highlights are in Zotero all the same.
    pdfs: tuple[str, ...]
    notes: tuple[ZoteroNote, ...]


class ZoteroClient:
    def __init__(self, client: httpx.AsyncClient, *, max_bytes: int) -> None:
        self._client = client
        self._max_bytes = max_bytes

    async def collections(self, user_id: str, api_key: str) -> list[ZoteroCollection]:
        rows = await self._get_json(f"/users/{user_id}/collections", api_key, {"limit": "100"})
        found = [
            ZoteroCollection(
                key=str(row["key"]),
                name=str(row.get("data", {}).get("name") or "Untitled"),
                item_count=int(row.get("meta", {}).get("numItems") or 0),
            )
            for row in rows
            if isinstance(row, dict) and "key" in row
        ]
        return sorted(found, key=lambda c: c.name.lower())

    async def items(
        self, user_id: str, api_key: str, *, collection_key: str | None, limit: int
    ) -> list[ZoteroItem]:
        path = (
            f"/users/{user_id}/collections/{collection_key}/items/top"
            if collection_key
            else f"/users/{user_id}/items/top"
        )
        rows = await self._get_json(path, api_key, {"limit": str(limit), "sort": "dateAdded"})
        items: list[ZoteroItem] = []
        for row in rows:
            data = row.get("data", {}) if isinstance(row, dict) else {}
            if data.get("itemType") in SKIPPED_TYPES or not str(data.get("title", "")).strip():
                continue
            items.append(ZoteroItem(key=str(row["key"]), metadata=item_metadata(data)))
        return items

    async def children(self, user_id: str, api_key: str, item_key: str) -> ZoteroChildren:
        stored, pdfs, notes = [], [], []
        for row in await self._all(f"/users/{user_id}/items/{item_key}/children", api_key):
            data = row.get("data", {})
            if data.get("itemType") == "note":
                notes.append(ZoteroNote(key=str(row["key"]), html=str(data.get("note") or "")))
            elif data.get("contentType") == "application/pdf":
                pdfs.append(str(row["key"]))
                if data.get("linkMode") in PDF_LINK_MODES:
                    stored.append(str(row["key"]))
        return ZoteroChildren(tuple(stored), tuple(pdfs), tuple(notes))

    async def pdf(self, user_id: str, api_key: str, file_key: str) -> bytes | None:
        """A stored PDF, or None when its file never reached Zotero's storage."""
        return await self._download(f"/users/{user_id}/items/{file_key}/file", api_key)

    async def annotations(
        self, user_id: str, api_key: str, file_key: str
    ) -> list[ZoteroAnnotation]:
        """The highlights and notes made on a PDF, in the order they stand in it."""
        rows = await self._all(f"/users/{user_id}/items/{file_key}/children", api_key)
        found = [
            (str(data.get("annotationSortIndex") or ""), str(row["key"]), data)
            for row in rows
            if (data := row.get("data", {})).get("itemType") == "annotation"
        ]
        return [
            ZoteroAnnotation(
                key=key,
                file_key=file_key,
                type=str(data.get("annotationType") or ""),
                text=str(data.get("annotationText") or ""),
                comment=str(data.get("annotationComment") or ""),
                color=str(data.get("annotationColor") or ""),
                position=str(data.get("annotationPosition") or ""),
            )
            for _, key, data in sorted(found, key=lambda each: each[:2])
        ]

    async def _all(self, path: str, api_key: str) -> list[dict[str, Any]]:
        """Every row: Zotero gives at most 100 at a time."""
        rows: list[dict[str, Any]] = []
        while len(rows) < MAX_CHILDREN:
            page = await self._get_json(
                path, api_key, {"limit": str(PAGE), "start": str(len(rows))}
            )
            rows += [row for row in page if isinstance(row, dict) and "key" in row]
            if len(page) < PAGE:
                break
        return rows

    async def _get_json(self, path: str, api_key: str, params: dict[str, str]) -> list[Any]:
        try:
            response = await self._client.get(
                path, params={"format": "json", **params}, headers=_headers(api_key)
            )
        except httpx.HTTPError as error:
            raise ProviderResponseError("couldn't reach Zotero; try again in a moment") from error
        _raise_for_auth(response)
        if response.status_code >= 400:
            raise ProviderResponseError(f"Zotero returned HTTP {response.status_code}")
        body = response.json()
        if not isinstance(body, list):
            raise ProviderResponseError("Zotero returned an unexpected response")
        return body

    async def _download(self, path: str, api_key: str) -> bytes | None:
        try:
            return await self._stream(path, api_key)
        except httpx.HTTPError as error:
            raise ProviderResponseError("couldn't download the PDF from Zotero") from error

    async def _stream(self, path: str, api_key: str) -> bytes | None:
        request = self._client.build_request("GET", path, headers=_headers(api_key))
        zotero = request.url.host
        for _ in range(MAX_REDIRECTS):
            response = await self._client.send(request, stream=True, follow_redirects=False)
            try:
                if response.next_request is None:
                    return await self._pdf(response)
            finally:
                await response.aclose()
            request = response.next_request
            # The files are kept elsewhere, where nobody has a use for the reader's key.
            if request.url.host != zotero:
                request.headers.pop("Zotero-API-Key", None)
        raise ProviderResponseError("Zotero file download failed (too many redirects)")

    async def _pdf(self, response: httpx.Response) -> bytes | None:
        _raise_for_auth(response)
        if response.status_code == 404:
            return None  # attachment metadata exists but the file was never synced
        if response.status_code >= 400:
            raise ProviderResponseError(f"Zotero file download failed ({response.status_code})")
        chunks: list[bytes] = []
        size = 0
        async for chunk in response.aiter_bytes():
            size += len(chunk)
            if size > self._max_bytes:
                return None
            chunks.append(chunk)
        data = b"".join(chunks)
        return data if looks_like_pdf(data) else None


def item_metadata(data: dict[str, Any]) -> PaperMetadata:
    authors = []
    for creator in data.get("creators") or []:
        if creator.get("creatorType", "author") != "author":
            continue
        name = creator.get("name") or " ".join(
            part for part in (creator.get("firstName"), creator.get("lastName")) if part
        )
        if name:
            authors.append(str(name))
    year_match = _YEAR.search(str(data.get("date") or ""))
    haystack = " ".join(
        str(data.get(field) or "") for field in ("archiveID", "extra", "url", "DOI")
    )
    arxiv = _ARXIV.search(haystack)
    doi = str(data.get("DOI") or "").strip() or None
    arxiv_id: str | None
    if doi and doi.lower().startswith("10.48550/arxiv."):
        arxiv_id = doi.split(".", 2)[-1]
    else:
        arxiv_id = arxiv.group(1) if arxiv else None
    venue = data.get("publicationTitle") or data.get("proceedingsTitle") or data.get("repository")
    return PaperMetadata(
        title=" ".join(str(data["title"]).split())[:500],
        authors=tuple(authors),
        year=int(year_match.group(1)) if year_match else None,
        venue=str(venue)[:300] if venue else None,
        abstract=str(data.get("abstractNote") or "") or None,
        doi=doi,
        arxiv_id=arxiv_id,
        landing_page_url=str(data.get("url") or "") or None,
        volume=str(data.get("volume") or "")[:50] or None,
        issue=str(data.get("issue") or "")[:50] or None,
        page_range=str(data.get("pages") or "")[:50] or None,
        publisher=str(data.get("publisher") or "")[:300] or None,
        entry_type=ITEM_TYPES.get(str(data.get("itemType") or "")),
        source="zotero",
    )


def _headers(api_key: str) -> dict[str, str]:
    return {"Zotero-API-Key": api_key, "Zotero-API-Version": "3"}


def _raise_for_auth(response: httpx.Response) -> None:
    if response.status_code in (401, 403):
        raise ZoteroAuthError(
            "Zotero refused the user ID or API key. Check both at zotero.org/settings/keys "
            "and make sure the key can read your library and files."
        )
