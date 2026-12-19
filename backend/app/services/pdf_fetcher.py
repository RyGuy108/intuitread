import asyncio
import ipaddress
import socket
from urllib.parse import urlparse

import httpx


class PdfDownloadError(RuntimeError):
    pass


class PdfFetcher:
    """Downloads a PDF from a public URL, refusing private network addresses (SSRF guard)."""

    def __init__(
        self, client: httpx.AsyncClient, *, max_bytes: int, allow_private_hosts: bool = False
    ) -> None:
        self._client = client
        self._max_bytes = max_bytes
        self._allow_private_hosts = allow_private_hosts

    async def fetch(self, url: str) -> bytes:
        current = url
        for _ in range(5):
            await self._check_public(current)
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
                    if size > self._max_bytes:
                        raise PdfDownloadError("PDF is larger than the upload limit")
                    chunks.append(chunk)
                data = b"".join(chunks)
                if not data.startswith(b"%PDF"):
                    raise PdfDownloadError(
                        "that link did not return a PDF; download it and upload the file instead"
                    )
                return data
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
