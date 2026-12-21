import asyncio

import pytest
from fastapi.testclient import TestClient

from app.ai.anthropic_explainer import picks_from_titles
from app.ai.base import (
    Explainer,
    Level,
    MapCandidate,
    MapPick,
    PaperSuggestion,
    ReadingMapDraft,
    ReadingMapRequest,
)
from app.ai.demo_explainer import DemoExplainer
from app.domain.paper import PaperMetadata
from app.providers.base import ProviderResponseError
from app.services.reading_map import ReadingMapFinder
from tests.conftest import FakeTopicSearch
from tests.pdf_factory import make_pdf


class PickingExplainer(DemoExplainer):
    """Picks candidates by number, including ones that are out of range or repeated."""

    def __init__(self, picks: list[MapPick]) -> None:
        self.picks = picks
        self.requests: list[ReadingMapRequest] = []

    async def reading_map(self, request: ReadingMapRequest) -> ReadingMapDraft:
        self.requests.append(request)
        return ReadingMapDraft(picks=self.picks)


PICKS = [
    MapPick(number=2, reason="the foundation"),
    MapPick(number=99, reason="not a candidate"),
    MapPick(number=1, reason="long documents"),
    MapPick(number=2, reason="again"),
]


@pytest.fixture
def explainer() -> Explainer:
    return PickingExplainer(PICKS)


def test_preview_only_shows_searched_papers_in_the_ais_order(
    client: TestClient, explainer: PickingExplainer, topic_search: FakeTopicSearch
) -> None:
    response = client.post(
        "/api/v1/reading-maps/preview", json={"topic": "long documents", "count": 3}
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert [p["title"] for p in body["papers"]] == [
        "Attention Is All You Need",
        "Longformer: The Long-Document Transformer",
    ]
    assert [p["reason"] for p in body["papers"]] == ["the foundation", "long documents"]
    assert body["papers"][0]["link"] == "1706.03762"
    assert body["sources"] == ["fake"]
    assert body["candidates"] == 4
    assert topic_search.topics == [("long documents", 30)]
    assert explainer.requests[0].count == 3
    assert explainer.requests[0].candidates[1].citation_count == 100000


def test_preview_marks_papers_already_in_the_library(client: TestClient, paper_id: str) -> None:
    explainer = client.app.state.explainer  # type: ignore[attr-defined]
    explainer.picks = [MapPick(number=3, reason="yours")]
    body = client.post("/api/v1/reading-maps/preview", json={"topic": "sparse"}).json()
    assert body["papers"][0]["library_paper_id"] == paper_id


def test_preview_says_when_nothing_is_found(
    client: TestClient, topic_search: FakeTopicSearch
) -> None:
    topic_search.results = []
    response = client.post("/api/v1/reading-maps/preview", json={"topic": "nothing here"})
    assert response.status_code == 404
    assert "No papers found" in response.json()["detail"]


def test_preview_reports_search_outage(client: TestClient, topic_search: FakeTopicSearch) -> None:
    async def broken(topic: str, limit: int) -> list[PaperMetadata]:
        raise ProviderResponseError("down")

    client.app.state.map_finder = ReadingMapFinder([("broken", broken)], doi_import=False)  # type: ignore[attr-defined]
    response = client.post("/api/v1/reading-maps/preview", json={"topic": "anything"})
    assert response.status_code == 502
    assert "Try again" in response.json()["detail"]


def test_preview_survives_one_source_failing(
    client: TestClient, topic_search: FakeTopicSearch
) -> None:
    """arXiv rate-limits often; the other services' results should still make a map."""

    async def rate_limited(topic: str, limit: int) -> list[PaperMetadata]:
        raise ProviderResponseError("429")

    client.app.state.map_finder = ReadingMapFinder(  # type: ignore[attr-defined]
        [("arxiv", rate_limited), ("semantic_scholar", topic_search)], doi_import=False
    )
    response = client.post("/api/v1/reading-maps/preview", json={"topic": "anything"})
    assert response.status_code == 200
    assert response.json()["sources"] == ["semantic_scholar"]
    assert response.json()["papers"]


def test_demo_explainer_takes_most_cited_oldest_first() -> None:
    request = ReadingMapRequest(
        topic="t",
        candidates=[
            MapCandidate(title="new", authors=(), year=2022, abstract="", citation_count=500),
            MapCandidate(title="old", authors=(), year=2015, abstract="", citation_count=900),
            MapCandidate(title="obscure", authors=(), year=2010, abstract="", citation_count=1),
        ],
        count=2,
        level=Level.UNDERGRAD,
    )
    draft = asyncio.run(DemoExplainer().reading_map(request))
    assert [p.number for p in draft.picks] == [2, 1]


def test_model_picks_must_name_a_candidate() -> None:
    request = ReadingMapRequest(
        topic="t",
        candidates=[
            MapCandidate(title="Attention Is All You Need", authors=(), year=2017, abstract=""),
            MapCandidate(title="BERT: Pre-training", authors=(), year=2018, abstract=""),
        ],
        count=5,
        level=Level.UNDERGRAD,
    )
    picks = picks_from_titles(
        [
            PaperSuggestion(title="attention is all you need!", year="1", reason="a"),
            PaperSuggestion(title="A Famous Paper Not In The List", year="2", reason="made up"),
            PaperSuggestion(title="BERT: Pre-training", year="7", reason="b"),
            PaperSuggestion(title="Attention Is All You Need", year="1", reason="duplicate"),
        ],
        request,
    )
    assert [(p.number, p.reason) for p in picks] == [(1, "a"), (2, "b")]


def test_save_a_map_and_track_reading_status(client: TestClient, paper_id: str) -> None:
    folder = client.post("/api/v1/folders", json={"name": "Long documents"}).json()
    created = client.post(
        "/api/v1/reading-maps",
        json={
            "topic": "Long documents",
            "folder_id": folder["id"],
            "items": [{"paper_id": paper_id, "reason": "start here"}],
        },
    )
    assert created.status_code == 201, created.text
    reading_map = created.json()
    assert reading_map["papers"][0]["reading_status"] == "not_started"

    opened = client.post(f"/api/v1/papers/{paper_id}/opened", json={"page": 2}).json()
    assert opened["reading_status"] == "in_progress"
    assert opened["last_page"] == 2
    assert opened["last_opened_at"]

    client.patch(f"/api/v1/papers/{paper_id}", json={"reading_status": "read"})
    # Opening a finished paper again keeps it read.
    client.post(f"/api/v1/papers/{paper_id}/opened", json={"page": 99})
    again = client.get(f"/api/v1/reading-maps/{reading_map['id']}").json()
    assert again["papers"][0]["reading_status"] == "read"
    assert again["papers"][0]["last_page"] == 2  # clamped to the paper's length
    assert len(client.get("/api/v1/reading-maps").json()) == 1

    client.delete(f"/api/v1/papers/{paper_id}")
    assert client.get(f"/api/v1/reading-maps/{reading_map['id']}").json()["papers"] == []
    assert client.delete(f"/api/v1/reading-maps/{reading_map['id']}").status_code == 204
    assert client.get(f"/api/v1/reading-maps/{reading_map['id']}").status_code == 404


def test_save_rejects_unknown_or_repeated_papers(client: TestClient, paper_id: str) -> None:
    unknown = client.post(
        "/api/v1/reading-maps", json={"topic": "t", "items": [{"paper_id": "nope"}]}
    )
    assert unknown.status_code == 404
    repeated = client.post(
        "/api/v1/reading-maps",
        json={"topic": "t", "items": [{"paper_id": paper_id}, {"paper_id": paper_id}]},
    )
    assert repeated.status_code == 422


def test_reading_status_must_be_known(client: TestClient, paper_id: str) -> None:
    response = client.patch(f"/api/v1/papers/{paper_id}", json={"reading_status": "skimmed"})
    assert response.status_code == 422


def test_finder_merges_sources_without_duplicates() -> None:
    first = FakeTopicSearch()
    second = FakeTopicSearch(
        [
            PaperMetadata(title="Attention Is All You Need", arxiv_id="1706.03762v7"),
            PaperMetadata(title="Only In The Second", year=2019),
        ]
    )
    finder = ReadingMapFinder([("one", first), ("two", second)], doi_import=False)
    found, used = asyncio.run(finder.candidates("x"))
    titles = [r.title for _, r in found]
    assert titles.count("Attention Is All You Need") == 1
    assert "Only In The Second" in titles
    assert used == ["one", "two"]


def test_rename_and_reorder_a_map(client: TestClient, paper_id: str) -> None:
    other = client.post(
        "/api/v1/papers/upload",
        files={
            "file": ("b.pdf", make_pdf(["Second paper text."], title="Second"), "application/pdf")
        },
    ).json()["id"]
    created = client.post(
        "/api/v1/reading-maps",
        json={
            "topic": "Transformers",
            "items": [
                {"paper_id": paper_id, "reason": "first"},
                {"paper_id": other, "reason": "second"},
            ],
        },
    ).json()
    url = f"/api/v1/reading-maps/{created['id']}"

    renamed = client.patch(url, json={"topic": "Transformer reading group"}).json()
    assert renamed["topic"] == "Transformer reading group"

    swapped = client.patch(url, json={"paper_ids": [other, paper_id]}).json()
    assert [(p["paper_id"], p["reason"]) for p in swapped["papers"]] == [
        (other, "second"),
        (paper_id, "first"),
    ]
    assert client.get(url).json()["papers"][0]["paper_id"] == other

    dropped = client.patch(url, json={"paper_ids": [paper_id]}).json()
    assert [p["paper_id"] for p in dropped["papers"]] == [paper_id]

    assert client.patch(url, json={"paper_ids": [paper_id, other]}).status_code == 422
    assert client.patch(url, json={"paper_ids": [paper_id, paper_id]}).status_code == 422
    assert client.patch("/api/v1/reading-maps/nope", json={"topic": "x"}).status_code == 404
