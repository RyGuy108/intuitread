from collections.abc import Sequence

import pytest
from fastapi.testclient import TestClient

from app.ai.base import (
    Level,
    PaperContext,
    PrereqDraft,
    PrereqRequest,
    ResearchTopic,
    SummaryDraft,
    SummaryPoint,
    SummaryRequest,
    SummarySection,
)
from app.ai.demo_explainer import DemoExplainer
from app.ai.prompts import (
    draft_prerequisites_instruction,
    draft_summary_instruction,
    prerequisites_instruction,
    summary_instruction,
)

QUOTE = "We find that global tokens are essential for question answering accuracy."
API = "/api/v1"


def _point(section: SummarySection, *quotes: str) -> SummaryPoint:
    return SummaryPoint(section=section, text="A point.", quotes=list(quotes))


class TopicExplainer(DemoExplainer):
    def __init__(self) -> None:
        self.topics: list[ResearchTopic | None] = []

    def _points(self) -> list[SummaryPoint]:
        return [
            _point(SummarySection.RESULTS, QUOTE),
            _point(SummarySection.TOPIC, QUOTE),
            _point(SummarySection.TOPIC, "It also cures every known disease."),  # invented
        ]

    async def structured_summary(
        self, paper: PaperContext, request: SummaryRequest
    ) -> SummaryDraft:
        self.topics.append(request.topic)
        return SummaryDraft(points=self._points())

    async def prerequisites(self, paper: PaperContext, request: PrereqRequest) -> PrereqDraft:
        self.topics.append(request.topic)
        return PrereqDraft(overview="O", points=self._points())


@pytest.fixture
def explainer() -> TopicExplainer:
    return TopicExplainer()


def _folder(client: TestClient, name: str, parent: str | None = None) -> str:
    made = client.post(f"{API}/folders", json={"name": name, "parent_id": parent})
    return str(made.json()["id"])


def _topic(client: TestClient, paper_id: str) -> dict[str, str] | None:
    found: dict[str, str] | None = client.get(f"{API}/papers/{paper_id}/topic").json()["topic"]
    return found


def test_the_topic_comes_from_the_folder_and_why_it_was_saved(
    client: TestClient, paper_id: str
) -> None:
    paper = f"{API}/papers/{paper_id}"
    assert _topic(client, paper_id) is None
    client.patch(paper, json={"saved_note": "baseline for section 3"})
    assert _topic(client, paper_id) == {"topic": "", "why": "baseline for section 3"}

    outer = _folder(client, "Thesis")
    inner = _folder(client, "Long documents", outer)
    client.patch(paper, json={"folder_id": inner, "saved_note": ""})
    assert _topic(client, paper_id) == {"topic": "Thesis / Long documents", "why": ""}

    # The reader's own words for a folder stand in for its name, also for the folders inside it.
    client.patch(f"{API}/folders/{outer}", json={"topic": " Cheaper attention "})
    assert _topic(client, paper_id) == {"topic": "Cheaper attention / Long documents", "why": ""}
    client.patch(f"{API}/folders/{inner}", json={"topic": "Can memory be halved?"})
    assert _topic(client, paper_id) == {"topic": "Can memory be halved?", "why": ""}

    # Renaming leaves the topic alone, "" turns it off and null goes back to the name.
    client.patch(f"{API}/folders/{inner}", json={"name": "Books"})
    assert _topic(client, paper_id) == {"topic": "Can memory be halved?", "why": ""}
    client.patch(f"{API}/folders/{inner}", json={"topic": ""})
    client.patch(paper, json={"saved_note": "a note"})
    assert _topic(client, paper_id) is None
    client.patch(f"{API}/folders/{inner}", json={"topic": None})
    assert _topic(client, paper_id) == {"topic": "Cheaper attention / Books", "why": "a note"}


def test_points_on_the_topic_are_saved_with_it_and_checked(
    client: TestClient, paper_id: str, explainer: TopicExplainer
) -> None:
    paper = f"{API}/papers/{paper_id}"
    client.patch(paper, json={"folder_id": _folder(client, "Question answering")})
    topic = {"topic": "Question answering", "why": ""}

    summary = client.post(f"{paper}/structured-summary", json={}).json()
    assert [p["section"] for p in summary["points"]] == ["topic", "results"]
    assert (summary["topic"], summary["dropped"]) == (topic, 1)

    guide = client.post(f"{paper}/prerequisites", json={}).json()
    assert guide["topic"] == topic
    assert [p["citations"][0]["page_number"] for p in guide["topic_points"]] == [2]
    assert explainer.topics == [ResearchTopic(topic="Question answering")] * 2


def test_without_a_topic_there_are_no_points_on_one(
    client: TestClient, paper_id: str, explainer: TopicExplainer
) -> None:
    paper = f"{API}/papers/{paper_id}"
    summary = client.post(f"{paper}/structured-summary", json={}).json()
    assert [p["section"] for p in summary["points"]] == ["results"]
    assert (summary["topic"], summary["dropped"]) == (None, 0)
    guide = client.post(f"{paper}/prerequisites", json={}).json()
    assert (guide["topic"], guide["topic_points"]) == (None, [])
    assert explainer.topics == [None, None]


@pytest.mark.parametrize("level", list(Level))
def test_a_topic_only_adds_to_what_the_model_is_asked(level: Level) -> None:
    """Everything asked for a reader with no topic is still asked, word for word."""
    topic = ResearchTopic(topic="Long documents", why="baseline")
    pairs = [
        (ask(kind(level)), ask(kind(level, topic=topic)))
        for kind, asks in (
            (SummaryRequest, (summary_instruction, draft_summary_instruction)),
            (PrereqRequest, (prerequisites_instruction, draft_prerequisites_instruction)),
        )
        for ask in asks
    ]
    for plain, focused in pairs:
        assert "<topic>" not in plain
        assert "Topic: Long documents\nWhy they saved this paper: baseline" in focused
        assert _without(focused, plain.split("\n"))


def _without(text: str, lines: Sequence[str]) -> bool:
    """Whether the lines all stand in the text, in this order."""
    at = 0
    for line in lines:
        at = text.find(line, at)
        if at < 0:
            return False
        at += len(line)
    return True


def test_an_assistant_writes_for_the_topic_only_when_there_is_one(
    client: TestClient, paper_id: str
) -> None:
    paper = f"{API}/own-assistant/papers/{paper_id}"
    place = {"section": "topic", "text": "Read this.", "quotes": [QUOTE]}
    concept = {"term": "Attention", "meaning": "Weighs tokens."}
    guide = {"level": "grad", "overview": "O", "concepts": [concept], "points": [place]}
    summary = {"level": "grad", "points": [place]}
    for path, body in (("guide", guide), ("summary", summary)):
        refused = client.post(f"{paper}/{path}", json=body)
        assert refused.status_code == 422 and "no topic" in refused.json()["detail"]

    client.patch(f"{API}/papers/{paper_id}", json={"folder_id": _folder(client, "Accuracy")})
    saved = client.post(f"{paper}/summary", json=summary).json()
    assert saved["topic"]["topic"] == "Accuracy" and len(saved["points"]) == 1
    saved = client.post(f"{paper}/guide", json=guide).json()
    assert saved["topic_points"][0]["citations"][0]["quote"] == QUOTE
    for bad in ({**place, "quotes": []}, {**place, "section": "results"}):
        assert client.post(f"{paper}/guide", json={**guide, "points": [bad]}).status_code == 422
