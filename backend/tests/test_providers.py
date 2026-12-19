import asyncio
import json
from pathlib import Path

import httpx
import pytest

from app.providers.arxiv import ArxivProvider, parse_arxiv_feed
from app.providers.base import PaperNotFoundError
from app.providers.openalex import OpenAlexProvider

FIXTURES = Path(__file__).parent / "fixtures"


async def _no_sleep(_: float) -> None:
    return None


def test_parse_arxiv_feed() -> None:
    paper = parse_arxiv_feed((FIXTURES / "arxiv_feed.xml").read_text())[0]
    assert paper.title == "Adaptive Retrieval for Small Language Models"
    assert paper.arxiv_id == "2608.00001"
    assert paper.authors == ("Ada Researcher", "Grace Scientist")
    assert paper.year == 2026
    assert paper.doi == "10.1000/example.1"


def test_arxiv_lookup_by_id() -> None:
    seen: list[httpx.URL] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.url)
        return httpx.Response(200, text=(FIXTURES / "arxiv_feed.xml").read_text())

    async def run() -> str:
        client = httpx.AsyncClient(
            base_url="https://export.arxiv.org", transport=httpx.MockTransport(handler)
        )
        return (await ArxivProvider(client, sleep=_no_sleep).lookup("2608.00001")).title

    assert asyncio.run(run()).startswith("Adaptive Retrieval")
    assert seen[0].params["id_list"] == "2608.00001"


def test_arxiv_unknown_id() -> None:
    empty = (
        '<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>x</id><title></title></entry></feed>'
    )

    async def run() -> None:
        client = httpx.AsyncClient(
            base_url="https://export.arxiv.org",
            transport=httpx.MockTransport(lambda _: httpx.Response(200, text=empty)),
        )
        await ArxivProvider(client, sleep=_no_sleep).lookup("9999.99999")

    with pytest.raises(PaperNotFoundError):
        asyncio.run(run())


def test_openalex_lookup_doi() -> None:
    work = json.loads((FIXTURES / "openalex_works.json").read_text())["results"][0]
    work["best_oa_location"] = {"pdf_url": "https://example.org/paper.pdf"}

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path.startswith("/works/doi:10.")
        assert request.url.params["api_key"] == "key"
        return httpx.Response(200, json=work)

    async def run() -> object:
        client = httpx.AsyncClient(
            base_url="https://api.openalex.org", transport=httpx.MockTransport(handler)
        )
        return await OpenAlexProvider(client, api_key="key", sleep=_no_sleep).lookup_doi("10.1/x")

    paper = asyncio.run(run())
    assert paper.pdf_url == "https://example.org/paper.pdf"  # type: ignore[attr-defined]
    assert paper.abstract  # type: ignore[attr-defined]
    assert paper.year  # type: ignore[attr-defined]
