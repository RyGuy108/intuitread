import asyncio

import httpx
import pytest

from app.services import importer, pdf_fetcher
from app.services.pdf_fetcher import PdfDownloadError, PdfFetcher, PublicTransport, is_public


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


def test_refuses_private_addresses_inside_newer_ones() -> None:
    for address in ("::ffff:127.0.0.1", "64:ff9b::a00:1", "2002:7f00:1::", "224.0.0.1", "::1"):
        assert not is_public(address), address
    for address in ("1.1.1.1", "2606:4700:4700::1111", "::ffff:1.1.1.1", "64:ff9b::101:101"):
        assert is_public(address), address


def test_a_name_that_changes_after_the_check_leads_nowhere(monkeypatch: pytest.MonkeyPatch) -> None:
    """The first answer is on the internet, and the next one is this computer."""
    reached: list[bool] = []

    async def run() -> None:
        async def serve(_: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
            reached.append(True)
            writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\n%PDF-1.4 ")
            writer.close()

        server = await asyncio.start_server(serve, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        answers = iter(["93.184.216.34"])

        async def look_up(*_: object, **__: object) -> list[tuple[object, ...]]:
            return [(0, 0, 0, "", (next(answers, "127.0.0.1"), port))]

        monkeypatch.setattr(asyncio.get_running_loop(), "getaddrinfo", look_up)
        async with httpx.AsyncClient(transport=PublicTransport()) as client:
            fetcher = PdfFetcher(client, max_bytes=1000)
            with pytest.raises(PdfDownloadError, match="could not download"):
                await fetcher.fetch(f"http://changes.example:{port}/a.pdf")
        server.close()

    asyncio.run(run())
    assert not reached


def test_a_download_that_never_ends_is_given_up(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(pdf_fetcher, "MAX_SECONDS", 0.05)

    async def handler(_: httpx.Request) -> httpx.Response:
        await asyncio.sleep(5)
        return httpx.Response(200, content=b"%PDF")

    with pytest.raises(PdfDownloadError, match="could not download"):
        _fetch(httpx.MockTransport(handler), "https://example.org/a")


def test_copies_from_arxiv_are_fetched_one_at_a_time_with_a_pause(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(importer, "ARXIV_PAUSE_SECONDS", 0.05)
    started: list[tuple[str, float]] = []
    under_way = 0

    class Fetcher:
        async def fetch(self, url: str) -> bytes:
            nonlocal under_way
            under_way += 1
            assert under_way == 1
            started.append((url, asyncio.get_running_loop().time()))
            await asyncio.sleep(0.01)
            under_way -= 1
            if url.endswith("v2"):
                raise PdfDownloadError("download failed with HTTP 429")
            return b"%PDF"

    async def run() -> list[bytes | BaseException]:
        links = importer.LinkImporter(
            arxiv=None,  # type: ignore[arg-type]
            openalex=None,
            fetcher=Fetcher(),  # type: ignore[arg-type]
            arxiv_pdf_base_url="https://arxiv.test",
        )
        got = await asyncio.gather(
            links.arxiv_pdf("2001.00001", "v2"),
            links.arxiv_pdf("2001.00001"),
            links.arxiv_pdf("hep-th/9901001"),
            return_exceptions=True,
        )
        monkeypatch.setattr(importer, "ARXIV_WAIT_SECONDS", 0.01)
        late = await asyncio.gather(
            *(links.arxiv_pdf("2001.00003") for _ in range(2)), return_exceptions=True
        )
        return [*got, *late]

    failed, first, second, third, late = asyncio.run(run())
    assert isinstance(failed, PdfDownloadError) and isinstance(late, PdfDownloadError)
    assert (first, second, third) == (b"%PDF", b"%PDF", b"%PDF")
    assert [url for url, _ in started][:3] == [
        "https://arxiv.test/pdf/2001.00001v2",
        "https://arxiv.test/pdf/2001.00001",
        "https://arxiv.test/pdf/hep-th/9901001",
    ]
    times = [time for _, time in started]
    assert all(b - a >= 0.05 for a, b in zip(times, times[1:], strict=False))
