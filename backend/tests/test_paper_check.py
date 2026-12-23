import asyncio

import httpx
import pytest

from app.ai.base import PaperSuggestion
from app.domain.paper import PaperMetadata
from app.providers.arxiv import ArxivProvider
from app.providers.base import ProviderResponseError
from app.providers.openalex import OpenAlexProvider
from app.providers.semantic_scholar import SemanticScholarProvider
from app.services.paper_check import (
    LibraryEntry,
    PaperChecker,
    is_match,
    mark_owned,
    title_match,
)

ATTENTION = PaperMetadata(
    title="Attention Is All You Need",
    authors=("Ashish Vaswani", "Noam Shazeer"),
    year=2017,
    arxiv_id="1706.03762",
)


async def _no_sleep(_: float) -> None:
    return None


def test_title_match_ignores_case_punctuation_and_accents() -> None:
    assert title_match("Attention is all you need.", "ATTENTION IS ALL YOU NEED") == 1.0
    assert title_match("Schrödinger bridges", "Schrodinger Bridges") == 1.0
    assert title_match("Attention Is All You Need", "Attention Is Not All You Need") < 0.97


def test_match_needs_a_close_title_and_the_right_author() -> None:
    assert is_match(PaperSuggestion(title="Attention is all you need"), ATTENTION)
    assert not is_match(PaperSuggestion(title="Attention mechanisms: a survey"), ATTENTION)
    # A different paper with a near-identical title is not taken for this one...
    assert not is_match(PaperSuggestion(title="Attention Is Not All You Need"), ATTENTION)
    # ...but a title the model shortened slightly is, when the first author matches.
    near = PaperSuggestion(title="Attention Is All You Need Too", first_author="Smith")
    assert not is_match(near, ATTENTION)
    assert is_match(near.model_copy(update={"first_author": "Vaswani"}), ATTENTION)
    # An exact title is enough even when the model misremembers the author.
    assert is_match(
        PaperSuggestion(title="Attention Is All You Need", first_author="Smith"), ATTENTION
    )


def test_a_reused_short_title_is_not_taken_for_the_paper() -> None:
    wanted = PaperSuggestion(
        title="Generative Adversarial Nets", first_author="Goodfellow", year="2014"
    )
    chapter = PaperMetadata(
        title="Generative Adversarial Nets", authors=("Raphael Labaca-Castro",), year=2023
    )
    original = PaperMetadata(
        title="Generative Adversarial Networks", authors=("Ian J. Goodfellow",), year=2014
    )
    assert not is_match(wanted, chapter)
    assert is_match(wanted, original)
    # A long title by another author still counts, but not from another decade.
    misremembered = PaperSuggestion(title=ATTENTION.title, first_author="Smith", year="2017")
    assert is_match(misremembered, ATTENTION)
    assert not is_match(misremembered.model_copy(update={"year": "1997"}), ATTENTION)

    async def search(_: str) -> list[PaperMetadata]:
        return [chapter, original]

    found = asyncio.run(_checker(search).check([wanted], []))
    assert [p.authors for p in found.papers] == [["Ian J. Goodfellow"]]


def test_a_retracted_paper_is_marked() -> None:
    async def search(_: str) -> list[PaperMetadata]:
        return [ATTENTION.model_copy(update={"retracted": True})]

    found = asyncio.run(_checker(search).check([PaperSuggestion(title=ATTENTION.title)], []))
    assert found.papers[0].retracted


def _checker(*sources: object) -> PaperChecker:
    return PaperChecker([(f"s{i}", s) for i, s in enumerate(sources)])  # type: ignore[misc]


def test_checker_keeps_real_papers_and_drops_invented_ones() -> None:
    async def search(title: str) -> list[PaperMetadata]:
        return [ATTENTION] if "attention" in title.lower() else []

    result = asyncio.run(
        _checker(search).check(
            [
                PaperSuggestion(title="Attention Is All You Need", reason="the transformer"),
                PaperSuggestion(title="Quantum Attention for Llamas", reason="made up"),
                PaperSuggestion(title="attention is all you need"),  # a duplicate
            ],
            [],
        )
    )
    assert [p.title for p in result.papers] == ["Attention Is All You Need"]
    paper = result.papers[0]
    assert paper.link == "1706.03762"
    assert paper.reason == "the transformer"
    assert paper.authors == ["Ashish Vaswani", "Noam Shazeer"]
    assert result.not_found == ["Quantum Attention for Llamas"]


def test_checker_tries_the_next_source_and_reports_outages() -> None:
    async def broken(_: str) -> list[PaperMetadata]:
        raise ProviderResponseError("down")

    async def works(_: str) -> list[PaperMetadata]:
        return [ATTENTION]

    found = asyncio.run(_checker(broken, works).check([PaperSuggestion(title=ATTENTION.title)], []))
    assert found.papers[0].source == "s1"
    down = asyncio.run(_checker(broken).check([PaperSuggestion(title=ATTENTION.title)], []))
    assert down.papers == [] and down.unchecked == [ATTENTION.title]


def test_checker_links_a_doi_without_an_arxiv_copy() -> None:
    paywalled = PaperMetadata(title="A Journal Paper on Graphs", doi="10.1/abc")

    async def search(_: str) -> list[PaperMetadata]:
        return [paywalled]

    suggestion = [PaperSuggestion(title=paywalled.title)]
    found = asyncio.run(_checker(search).check(suggestion, []))
    assert found.papers[0].link == "https://doi.org/10.1/abc"


def test_papers_already_in_the_library_are_marked_without_a_lookup() -> None:
    calls: list[str] = []

    async def search(title: str) -> list[PaperMetadata]:
        calls.append(title)
        return [ATTENTION]

    library = [LibraryEntry("p1", "Attention Is All You Need", arxiv_id="1706.03762")]
    result = asyncio.run(_checker(search).check([PaperSuggestion(title=ATTENTION.title)], library))
    assert result.papers[0].library_paper_id == "p1" and calls == []
    assert mark_owned(result.papers, [])[0].library_paper_id is None


def _client(handler: object, base: str) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.MockTransport(handler), base_url=base)  # type: ignore[arg-type]


def test_semantic_scholar_title_match() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if "nothing" in request.url.params["query"]:
            return httpx.Response(404, json={"error": "Title match not found"})
        return httpx.Response(
            200,
            json={
                "data": [
                    {
                        "paperId": "abc",
                        "title": "Attention is All you Need",
                        "year": 2017,
                        "venue": "NeurIPS",
                        "authors": [{"authorId": "1", "name": "Ashish Vaswani"}],
                        "externalIds": {
                            "ArXiv": "1706.03762",
                            "DOI": "10.5555/3295222",
                            "CorpusId": 1,
                        },
                        "openAccessPdf": None,
                        "url": "https://www.semanticscholar.org/paper/abc",
                        "matchScore": 180.2,
                    }
                ]
            },
        )

    async def run() -> None:
        async with _client(handler, "https://api.semanticscholar.org") as http:
            provider = SemanticScholarProvider(http, api_key="k", sleep=_no_sleep)
            found = await provider.match_title("Attention is all you need")
            assert found[0].arxiv_id == "1706.03762"
            assert found[0].doi == "10.5555/3295222"
            assert found[0].authors == ("Ashish Vaswani",)
            assert await provider.match_title("nothing like it") == []

    asyncio.run(run())
    assert seen[0].headers["x-api-key"] == "k"


def test_arxiv_title_search_builds_a_title_query(arxiv_feed: str) -> None:
    queries: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        queries.append(request.url.params["search_query"])
        if len(queries) == 1:  # the exact phrase finds nothing
            return httpx.Response(200, text="<feed xmlns='http://www.w3.org/2005/Atom'></feed>")
        return httpx.Response(200, text=arxiv_feed)

    async def run() -> list[PaperMetadata]:
        async with _client(handler, "https://export.arxiv.org") as http:
            return await ArxivProvider(http, sleep=_no_sleep).search_title(
                "Sparse: is attention needed?"
            )

    assert asyncio.run(run())
    assert queries == [
        'ti:"Sparse is attention needed"',
        "ti:Sparse AND ti:attention AND ti:needed",
    ]


def test_openalex_title_search(openalex_works: dict[str, object]) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.params["filter"].startswith("title.search:")
        return httpx.Response(200, json={"results": [openalex_works]})

    async def run() -> list[PaperMetadata]:
        async with _client(handler, "https://api.openalex.org") as http:
            return await OpenAlexProvider(http, api_key="k", sleep=_no_sleep).search_title("x y")

    assert asyncio.run(run())[0].title


@pytest.fixture
def arxiv_feed() -> str:
    from pathlib import Path

    return (Path(__file__).parent / "fixtures" / "arxiv_feed.xml").read_text()


@pytest.fixture
def openalex_works() -> dict[str, object]:
    import json
    from pathlib import Path

    data = json.loads((Path(__file__).parent / "fixtures" / "openalex_works.json").read_text())
    return data["results"][0] if "results" in data else data
