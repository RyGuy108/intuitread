import asyncio
import json
from pathlib import Path

import httpx
import pytest

from app.providers.arxiv import ArxivProvider, parse_arxiv_feed
from app.providers.base import PaperNotFoundError, ProviderResponseError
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


def test_semantic_scholar_topic_search_returns_citation_counts() -> None:
    from app.providers.semantic_scholar import SemanticScholarProvider

    seen: list[httpx.URL] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.url)
        return httpx.Response(
            200,
            json={
                "data": [
                    {
                        "title": "Attention Is All You Need",
                        "year": 2017,
                        "authors": [{"name": "Ashish Vaswani"}],
                        "externalIds": {"ArXiv": "1706.03762"},
                        "citationCount": 120000,
                    },
                    {"title": None},
                ]
            },
        )

    async def run() -> list[str | int | None]:
        client = httpx.AsyncClient(
            base_url="https://api.semanticscholar.org", transport=httpx.MockTransport(handler)
        )
        found = await SemanticScholarProvider(client, sleep=_no_sleep).search_topic(
            "transformers", limit=10
        )
        return [found[0].arxiv_id, found[0].citation_count, len(found)]

    assert asyncio.run(run()) == ["1706.03762", 120000, 1]
    assert seen[0].path == "/graph/v1/paper/search"
    assert seen[0].params["limit"] == "10"
    assert "citationCount" in seen[0].params["fields"]


def test_arxiv_topic_search_needs_every_word() -> None:
    seen: list[httpx.URL] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.url)
        return httpx.Response(200, text=(FIXTURES / "arxiv_feed.xml").read_text())

    async def run() -> int:
        client = httpx.AsyncClient(
            base_url="https://export.arxiv.org", transport=httpx.MockTransport(handler)
        )
        provider = ArxivProvider(client, sleep=_no_sleep)
        return len(await provider.search_topic("reasoning in LLM agents!"))

    assert asyncio.run(run()) == 1
    assert seen[0].params["search_query"] == "all:reasoning AND all:LLM AND all:agents"


@pytest.mark.parametrize(
    ("status", "body", "key", "advice", "tries"),
    [
        (429, {"reason": "daily_budget"}, None, "without a key is used up", 1),
        (429, {"reason": "daily_budget"}, "k", "for your key is used up", 1),
        (429, {"reason": "first_dollar"}, "k", "five minutes", 1),
        (429, {"reason": "requests_per_second"}, None, None, 3),
        (401, {}, "k", "refused the key", 1),
        (403, {}, None, None, 1),
        (503, {}, None, None, 3),
    ],
)
def test_openalex_says_why_it_was_turned_away(
    status: int, body: dict[str, str], key: str | None, advice: str | None, tries: int
) -> None:
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(status, json=body)

    async def run() -> None:
        client = httpx.AsyncClient(
            base_url="https://api.openalex.org", transport=httpx.MockTransport(handler)
        )
        await OpenAlexProvider(client, api_key=key, sleep=_no_sleep).search_papers("attention")

    with pytest.raises(ProviderResponseError) as caught:
        asyncio.run(run())
    assert len(calls) == tries
    said = caught.value.advice
    assert said is None if advice is None else advice in (said or "")
