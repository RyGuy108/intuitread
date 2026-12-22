import asyncio

import httpx
import pytest

from app.services.pdf_fetcher import PdfDownloadError, PdfFetcher


def _fetch(handler: httpx.MockTransport, url: str, *, allow_private: bool = True) -> bytes:
    async def run() -> bytes:
        client = httpx.AsyncClient(transport=handler)
        return await PdfFetcher(client, max_bytes=1000, allow_private_hosts=allow_private).fetch(
            url
        )

    return asyncio.run(run())


def test_follows_redirect_and_returns_pdf() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/a":
            return httpx.Response(302, headers={"location": "/b.pdf"})
        return httpx.Response(200, content=b"%PDF-1.4 tiny")

    assert _fetch(httpx.MockTransport(handler), "https://example.org/a").startswith(b"%PDF")


def test_rejects_html_and_oversize() -> None:
    html = httpx.MockTransport(lambda _: httpx.Response(200, content=b"<html>"))
    with pytest.raises(PdfDownloadError, match="did not return a PDF"):
        _fetch(html, "https://example.org/a")
    big = httpx.MockTransport(lambda _: httpx.Response(200, content=b"%PDF" + b"0" * 2000))
    with pytest.raises(PdfDownloadError, match="larger"):
        _fetch(big, "https://example.org/a")


def test_refuses_private_addresses() -> None:
    never = httpx.MockTransport(lambda _: httpx.Response(200, content=b"%PDF"))
    for url in ["http://127.0.0.1/x.pdf", "http://localhost/x.pdf", "http://169.254.169.254/"]:
        with pytest.raises(PdfDownloadError, match="private"):
            _fetch(never, url, allow_private=False)


def test_connection_failures_are_download_errors() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    with pytest.raises(PdfDownloadError, match="example.org"):
        _fetch(httpx.MockTransport(handler), "https://example.org/a")
