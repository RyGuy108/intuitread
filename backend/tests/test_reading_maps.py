import asyncio
import json
from typing import Any

import pytest
from fastapi.testclient import TestClient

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
from app.ai.hosted_explainer import picks_from_titles
from app.domain.paper import PaperMetadata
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
    assert topic_search.queries[0][0] == "long documents"  # the reader's words are searched too
    assert explainer.requests[0].count == 3
    assert explainer.requests[0].candidates[1].citation_count == 100000


def stream(client: TestClient, topic: str = "long documents") -> list[dict[str, Any]]:
    response = client.post("/api/v1/reading-maps/preview/stream", json={"topic": topic, "count": 3})
    assert response.status_code == 200, response.text
    return [json.loads(line) for line in response.text.splitlines()]


def test_streamed_preview_says_what_it_is_doing_then_gives_the_papers(client: TestClient) -> None:
    *lines, last = stream(client)
    progress = [line["progress"] for line in lines]
    steps = list(dict.fromkeys(p["step"] for p in progress))
    assert steps == ["planning", "searching", "citations", "choosing"]
    searching = [p["services"]["fake"] for p in progress if p["services"]]
    assert searching[0] == {"state": "searching", "query": "long documents", "found": 0}
    assert searching[-1] == {"state": "done", "query": "", "found": 4}
    assert (progress[-1]["unique"], progress[-1]["shortlist"]) == (4, 4)
    plain = client.post(
        "/api/v1/reading-maps/preview", json={"topic": "long documents", "count": 3}
    ).json()
    assert last["preview"] == plain


def test_streamed_preview_ends_with_the_reason_it_failed(
    client: TestClient, topic_search: FakeTopicSearch
) -> None:
    topic_search.results = []
    last = stream(client, "nothing here")[-1]
    assert last["status"] == 404
    assert "No papers found" in last["error"]


def test_streamed_preview_reports_a_crash_without_its_details(
    client: TestClient, topic_search: FakeTopicSearch, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def broken(*_: Any) -> None:
        raise RuntimeError("secret detail")

    monkeypatch.setattr(topic_search, "follow_citations", broken)
    last = stream(client)[-1]
    assert last["status"] == 500
    assert "secret" not in last["error"]


def test_preview_marks_papers_already_in_the_library(client: TestClient, paper_id: str) -> None:
    explainer = client.app.state.explainer.default  # type: ignore[attr-defined]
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
    topic_search.results, topic_search.failed = [], ["openalex"]
    response = client.post("/api/v1/reading-maps/preview", json={"topic": "anything"})
    assert response.status_code == 502
    assert "Try again" in response.json()["detail"]


def test_preview_names_the_services_that_failed(
    client: TestClient, topic_search: FakeTopicSearch
) -> None:
    topic_search.failed = ["openalex", "arxiv"]
    topic_search.problems = {"openalex": "Its allowance is used up."}
    body = client.post("/api/v1/reading-maps/preview", json={"topic": "anything"}).json()
    assert body["papers"] and body["failed"] == ["openalex", "arxiv"]
    assert body["problems"] == {"openalex": "Its allowance is used up."}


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
    assert "venue" in reading_map["papers"][0]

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


def test_core_papers_are_offered_however_low_they_rank() -> None:
    """A field's core papers often word the topic differently, so a search ranks them low."""
    results = [
        PaperMetadata(title=f"Efficient attention variant {n}", citation_count=n % 7)
        for n in range(90)
    ]
    results[80] = PaperMetadata(title="Generating Long Sequences", citation_count=3600)
    cited = [PaperMetadata(title="Big Bird Transformers", citation_count=4000)]
    finder = ReadingMapFinder(FakeTopicSearch(results, cited=cited))  # type: ignore[arg-type]
    found, report, total = asyncio.run(finder.candidates("efficient attention", ["a", "b"]))
    titles = [c.record.title for c in found]
    assert len(titles) == 60 and total == 90 and list(report.found) == ["fake"]
    assert titles[:25] == [r.title for r in results[:25]]
    assert titles[25:27] == ["Big Bird Transformers", "Generating Long Sequences"]


def test_famous_papers_off_the_topic_come_after_the_topics_own() -> None:
    results = [
        PaperMetadata(title=f"Grokking study {n}", openalex_id=f"W{n}", references=("CORE",))
        for n in range(30)
    ]
    cited = [
        PaperMetadata(title="An Image Classifier", openalex_id="FAMOUS", citation_count=300_000),
        PaperMetadata(title="Memorization Before Rules", openalex_id="CORE", citation_count=300),
        PaperMetadata(title="Late Grokking", openalex_id="ON", citation_count=40),
    ]
    finder = ReadingMapFinder(FakeTopicSearch(results, cited=cited))  # type: ignore[arg-type]
    found, _, _ = asyncio.run(finder.candidates("grokking", ["grokking"]))
    titles = [c.record.title for c in found]
    assert titles[25] == "Memorization Before Rules"
    assert titles.index("Late Grokking") < titles.index("An Image Classifier")


def test_retracted_papers_are_never_offered() -> None:
    results = [
        PaperMetadata(title="A Withdrawn Trial", retracted=True),
        PaperMetadata(title="A Sound Trial"),
    ]
    cited = [PaperMetadata(title="Another Withdrawn Trial", retracted=True)]
    finder = ReadingMapFinder(FakeTopicSearch(results, cited=cited))  # type: ignore[arg-type]
    found, _, _ = asyncio.run(finder.candidates("trial", ["trial"]))
    assert [c.record.title for c in found] == ["A Sound Trial"]


def test_searches_come_from_the_plan_and_the_topic() -> None:
    search = FakeTopicSearch()
    finder = ReadingMapFinder(search)  # type: ignore[arg-type]
    asyncio.run(
        finder.preview(
            DemoExplainer(), "efficient attention for long sequences", 3, Level.EXPERT, []
        )
    )
    assert search.queries[0][0] == "efficient attention for long sequences"
    assert len(search.queries[0]) > 2


def test_it_chooses_again_when_a_title_was_another_papers() -> None:
    class Corrects(FakeTopicSearch):
        async def confirm_arxiv(self, candidates: Any) -> None:
            await asyncio.sleep(0)  # the choosing has begun
            record = candidates[0].record
            candidates[0].record = record.model_copy(update={"title": "Its real title"})

    explainer = PickingExplainer([MapPick(number=1, reason="first")])
    finder = ReadingMapFinder(Corrects())  # type: ignore[arg-type]
    preview = asyncio.run(finder.preview(explainer, "attention", 3, Level.EXPERT, []))
    assert len(explainer.requests) == 2
    assert explainer.requests[1].candidates[0].title == "Its real title"
    assert [paper.title for paper in preview.papers] == ["Its real title"]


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


def test_foundational_papers_the_ai_passed_over_are_listed(
    client: TestClient, explainer: PickingExplainer, topic_search: FakeTopicSearch
) -> None:
    def record(number: int, title: str, **fields: object) -> PaperMetadata:
        return PaperMetadata.model_validate({"title": title, "openalex_id": f"W{number}", **fields})

    core = record(90, "Long documents with sparse attention", citation_count=900)
    tool = record(91, "A famous optimizer", citation_count=90000)
    topic_search.results = [
        *(record(n, f"Long documents, study {n}", references=("W90", "W91")) for n in range(6)),
        core,
        tool,
    ]
    explainer.picks = [MapPick(number=1, reason="start here"), MapPick(number=2, reason="then")]
    body = client.post("/api/v1/reading-maps/preview", json={"topic": "long documents"}).json()
    # The optimizer is cited just as often but is not about the topic.
    assert [p["title"] for p in body["left_out"]] == [core.title]
    assert "Cited by 6" in body["left_out"][0]["reason"]
    shown = {c.title: c.cited_here for c in explainer.requests[-1].candidates}
    assert shown[core.title] == 6

    number = [c.title for c in explainer.requests[-1].candidates].index(core.title) + 1
    explainer.picks = [MapPick(number=number, reason="picked")]
    body = client.post("/api/v1/reading-maps/preview", json={"topic": "long documents"}).json()
    assert body["left_out"] == []
