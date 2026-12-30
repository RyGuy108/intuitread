import asyncio
import ipaddress
import socket
from collections.abc import Iterable
from html.parser import HTMLParser
from urllib.parse import urljoin, urlparse
from urllib.request import getproxies

import httpcore
import httpx

from app.services.pdf_text import looks_like_pdf

# doi.org, the publisher's resolver, a cookie check and a login check are common on the way.
MAX_REDIRECTS = 8
MAX_PAGE_BYTES = 3_000_000
# For a whole download. A server that sends a byte now and then would otherwise never be done.
MAX_SECONDS = 300.0
_NAT64 = ipaddress.ip_network("64:ff9b::/96")


class PdfDownloadError(RuntimeError):
    pass


def is_public(address: str) -> bool:
    """Whether an address is on the internet, also when it holds an older one that may not be."""
    ip = ipaddress.ip_address(address.split("%")[0])
    if isinstance(ip, ipaddress.IPv6Address):
        inner = ip.ipv4_mapped or ip.sixtofour or (ip.teredo[1] if ip.teredo else None)
        if ip in _NAT64:
            inner = ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF)
        if inner is not None and not (inner.is_global and not inner.is_multicast):
            return False
        if ip.ipv4_mapped:
            return True
    return ip.is_global and not ip.is_multicast


async def _addresses(host: str) -> list[str]:
    """Where a name leads, when all of it is on the internet."""
    try:
        infos = await asyncio.get_running_loop().getaddrinfo(host, None, type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError) as error:
        raise PdfDownloadError(f"could not resolve {host}") from error
    found = list(dict.fromkeys(str(info[4][0]) for info in infos))
    if not all(is_public(address) for address in found):
        raise PdfDownloadError("links to private network addresses are not allowed")
    return found


class _PublicNetwork(httpcore.AsyncNetworkBackend):
    """Connects to the very address it checked. Checked only beforehand, a name could lead
    somewhere else by the time it is looked up again to connect."""

    def __init__(self) -> None:
        self._network = httpcore.AnyIOBackend()

    async def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[httpcore.SOCKET_OPTION] | None = None,
    ) -> httpcore.AsyncNetworkStream:
        try:
            addresses = await _addresses(host)
        except PdfDownloadError as error:
            raise httpcore.ConnectError(str(error)) from error
        # Older addresses first: on a network without the newer kind, those only cost time.
        failed: Exception = httpcore.ConnectError(f"no address for {host}")
        for address in sorted(addresses, key=lambda address: ":" in address)[:4]:
            try:
                return await self._network.connect_tcp(
                    address, port, timeout, local_address, socket_options
                )
            except (httpcore.ConnectError, httpcore.ConnectTimeout) as error:
                failed = error
        raise failed


class PublicTransport(httpx.AsyncHTTPTransport):
    """For links that people enter: reaches the internet and nothing on this network."""

    def __init__(self) -> None:
        super().__init__()
        self._pool = httpcore.AsyncConnectionPool(
            ssl_context=httpx.create_ssl_context(),
            max_connections=100,
            max_keepalive_connections=20,
            keepalive_expiry=5.0,
            network_backend=_PublicNetwork(),
        )


def link_transport(*, allow_private_hosts: bool) -> PublicTransport | None:
    """None, for httpx's own, when private addresses are fine or a proxy makes the connections."""
    proxies = getproxies()
    if allow_private_hosts or any(proxies.get(kind) for kind in ("http", "https", "all")):
        return None
    return PublicTransport()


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

    async def file(self, url: str, max_bytes: int) -> bytes:
        """Any file, such as a repository's archive."""
        return (await self._download(url, max_bytes))[1]

    async def _download(self, url: str, max_bytes: int, *, cut: bool = False) -> tuple[str, bytes]:
        """The body at ``url`` after redirects, each of which is checked like the first link.
        One over ``max_bytes`` is an error, or with ``cut`` ends there."""
        current = url
        try:
            async with asyncio.timeout(MAX_SECONDS):
                for _ in range(MAX_REDIRECTS):
                    await self._check_public(current)
                    response = await self._client.send(
                        self._client.build_request("GET", current),
                        stream=True,
                        follow_redirects=False,
                    )
                    try:
                        if not response.is_redirect:
                            return current, await _body(response, max_bytes, cut=cut)
                        location = response.headers.get("location")
                    finally:
                        await response.aclose()
                    if not location:
                        raise PdfDownloadError("redirect without a location")
                    current = str(response.url.join(location))
        except (httpx.HTTPError, httpx.InvalidURL, TimeoutError) as error:
            host = urlparse(current).hostname
            raise PdfDownloadError(f"could not download from {host}") from error
        raise PdfDownloadError("too many redirects")

    async def _check_public(self, url: str) -> None:
        try:
            parsed = urlparse(url)
            host = parsed.hostname
        except ValueError as error:
            raise PdfDownloadError("that is not a web address") from error
        if parsed.scheme not in {"http", "https"} or not host:
            raise PdfDownloadError("only http and https links can be imported")
        if not self._allow_private_hosts:
            await _addresses(host)


async def _body(response: httpx.Response, max_bytes: int, *, cut: bool) -> bytes:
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
    return b"".join(chunks)
