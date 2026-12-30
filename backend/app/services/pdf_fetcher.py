import asyncio
import ipaddress
import socket
from html.parser import HTMLParser
from urllib.parse import urljoin, urlparse

import httpx

from app.services.pdf_text import looks_like_pdf

# doi.org, the publisher's resolver, a cookie check and a login check are common on the way.
MAX_REDIRECTS = 8
MAX_PAGE_BYTES = 3_000_000


class PdfDownloadError(RuntimeError):
    pass


class _PdfLinkFinder(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.link: str | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = dict(attrs)
        if tag == "meta" and (values.get("name") or "").lower() == "citation_pdf_url":
            self.link = self.link or values.get("content")


class PdfFetcher:
    """Downloads a PDF from a public URL, refusing private network addresses (SSRF guard)."""

    def __init__(
        self, client: httpx.AsyncClient, *, max_bytes: int, allow_private_hosts: bool = False
    ) -> None:
        self._client = client
        self._max_bytes = max_bytes
        self._allow_private_hosts = allow_private_hosts

    async def fetch(self, url: str) -> bytes:
        _, data = await self._download(url, self._max_bytes)
        if not looks_like_pdf(data):
            raise PdfDownloadError(
                "that link did not return a PDF; download it and upload the file instead"
            )
        return data

    async def pdf_link_on(self, url: str) -> str | None:
        """The PDF that a paper's web page names for itself, in the tag that Google Scholar reads
        (``citation_pdf_url``)."""
        final_url, data = await self._download(url, MAX_PAGE_BYTES)
        finder = _PdfLinkFinder()
        finder.feed(data.decode("utf-8", errors="replace"))
        return urljoin(final_url, finder.link) if finder.link else None

    async def page(self, url: str) -> tuple[str, bytes]:
        """A web page and the address it ended up at. Only the start of a very long one."""
        return await self._download(url, MAX_PAGE_BYTES, cut=True)

    async def _download(self, url: str, max_bytes: int, *, cut: bool = False) -> tuple[str, bytes]:
        """The body at ``url`` after redirects, each of which is checked like the first link.
        One over ``max_bytes`` is an error, or with ``cut`` ends there."""
        current = url
        for _ in range(MAX_REDIRECTS):
            await self._check_public(current)
            try:
                async with self._client.stream("GET", current, follow_redirects=False) as response:
                    if response.is_redirect:
                        location = response.headers.get("location")
                        if not location:
                            raise PdfDownloadError("redirect without a location")
                        current = str(response.url.join(location))
                        continue
                    if response.status_code >= 400:
                        raise PdfDownloadError(f"download failed with HTTP {response.status_code}")
                    chunks: list[bytes] = []
                    size = 0
                    async for chunk in response.aiter_bytes():
                        size += len(chunk)
                        if size > max_bytes and cut:
                            chunks.append(chunk[: max_bytes - size])
                            break
                        if size > max_bytes:
                            raise PdfDownloadError("PDF is larger than the upload limit")
                        chunks.append(chunk)
                    return current, b"".join(chunks)
            except (httpx.HTTPError, httpx.InvalidURL) as error:
                host = urlparse(current).hostname
                raise PdfDownloadError(f"could not download from {host}") from error
        raise PdfDownloadError("too many redirects")

    async def _check_public(self, url: str) -> None:
        parsed = urlparse(url)
        if parsed.scheme not in {"http", "https"} or not parsed.hostname:
            raise PdfDownloadError("only http and https links can be imported")
        if self._allow_private_hosts:
            return
        try:
            infos = await asyncio.get_running_loop().getaddrinfo(parsed.hostname, None)
        except socket.gaierror as error:
            raise PdfDownloadError(f"could not resolve {parsed.hostname}") from error
        for info in infos:
            address = ipaddress.ip_address(info[4][0])
            if not address.is_global:
                raise PdfDownloadError("links to private network addresses are not allowed")
