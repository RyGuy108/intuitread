import json

import pytest
from fastapi.testclient import TestClient

from app.ai.base import (
    ChatDraft,
    ChatRequest,
    CiteDraft,
    CiteRequest,
    Level,
    PaperContext,
    SummaryDraft,
    SummaryPoint,
    SummaryRequest,
    SummarySection,
)
from app.ai.prompts import chat_instruction, cite_instruction


class ScriptedExplainer:
    """Returns canned cite and summary drafts, mixing real and invented quotes."""

    name = "scripted"

    def __init__(self) -> None:
        self.cite_quotes: list[str] = []
        self.chats: list[ChatRequest] = []
        self.summary_calls = 0

    async def cite(self, paper: PaperContext, request: CiteRequest) -> CiteDraft:
        for count in range(1, len(self.cite_quotes) + 1):
            if request.on_quotes is not None:
                request.on_quotes(self.cite_quotes[:count])
        return CiteDraft(quotes=self.cite_quotes, stand_in="another-model")

    async def chat(self, paper: PaperContext, request: ChatRequest) -> ChatDraft:
        self.chats.append(request)
        return ChatDraft(answer="Because global tokens see everything.")

    async def structured_summary(
        self, paper: PaperContext, request: SummaryRequest
    ) -> SummaryDraft:
        self.summary_calls += 1
        return SummaryDraft(
            points=[
                SummaryPoint(
                    section=SummarySection.RESULTS,
                    text="Memory drops eightfold.",
                    quotes=["Our method reduces memory use by a factor of eight"],
                ),
                SummaryPoint(
                    section=SummarySection.PROBLEM,
                    text="Attention is quadratic.",
                    quotes=["attention cost grows quadratically", "It is very slow."],
                ),
                SummaryPoint(
                    section=SummarySection.LIMITATIONS,
                    text="Only tested on toy data.",
                    quotes=["We only test on toy data."],  # invented: the point is dropped
                ),
            ]
        )

    async def digest(self, paper: PaperContext, request: object) -> str:
        return ""


@pytest.fixture
def explainer() -> ScriptedExplainer:
    return ScriptedExplainer()


def test_cite_returns_only_checked_sentences_with_pages(
    client: TestClient, paper_id: str, explainer: ScriptedExplainer
) -> None:
    explainer.cite_quotes = [
        "We find that global tokens are essential for question answering accuracy.",
        "Global tokens make it 40 points better.",  # invented
    ]
    question, answer = client.post(
        f"/api/v1/papers/{paper_id}/cite", json={"question": "Why global tokens?"}
    ).json()
    assert question["kind"] == answer["kind"] == "cite"
    assert answer["citations"] == [
        {
            "quote": "We find that global tokens are essential for question answering accuracy.",
            "page_number": 2,
        }
    ]
    assert answer["extra"] == {
        "found": True,
        "unverified_quotes": 1,
        "stand_in": "another-model",
    }

    # The search is in the memory file, so the chat can follow up on it...
    memory = client.get(f"/api/v1/papers/{paper_id}/memory").json()["markdown"]
    assert "### You searched the paper (Find)" in memory
    assert 'essential for question answering accuracy." (p. 2)' in memory
    client.post(
        f"/api/v1/papers/{paper_id}/chat",
        json={"question": "Why is that?", "focus_text": answer["content"]},
    )
    assert "Why global tokens?" in (explainer.chats[0].memory or "")

    # ...and clearing the chat leaves the Cite history alone.
    client.delete(f"/api/v1/papers/{paper_id}/chat")
    kinds = [m["kind"] for m in client.get(f"/api/v1/papers/{paper_id}/chat").json()]
    assert kinds == ["cite", "cite"]
    client.delete(f"/api/v1/papers/{paper_id}/chat?scope=cite")
    assert client.get(f"/api/v1/papers/{paper_id}/chat").json() == []


def test_sentences_are_sent_as_they_are_found_and_only_checked_ones(
    client: TestClient, paper_id: str, explainer: ScriptedExplainer
) -> None:
    real = "We find that global tokens are essential for question answering accuracy."
    explainer.cite_quotes = ["Global tokens make it 40 points better.", real]
    reply = client.post(f"/api/v1/papers/{paper_id}/cite/stream", json={"question": "Why?"})
    first, second, last = [json.loads(line) for line in reply.text.splitlines()]
    assert first["quotes"] == []
    assert [(q["quote"], q["page_number"]) for q in second["quotes"]] == [(real, 2)]
    _, answer = last["result"]
    assert [c["quote"] for c in answer["citations"]] == [real]


def test_cite_says_so_when_nothing_answers(
    client: TestClient, paper_id: str, explainer: ScriptedExplainer
) -> None:
    explainer.cite_quotes = ["A sentence that is not in the paper at all."]
    _, answer = client.post(
        f"/api/v1/papers/{paper_id}/cite", json={"question": "What GPU did they use?"}
    ).json()
    assert answer["citations"] == []
    assert answer["extra"]["found"] is False
    assert answer["content"] == "Nothing in this paper answers this."


def test_chat_is_paper_only_unless_outside_is_allowed(
    client: TestClient, paper_id: str, explainer: ScriptedExplainer
) -> None:
    client.post(f"/api/v1/papers/{paper_id}/chat", json={"question": "Any related work?"})
    asked = client.post(
        f"/api/v1/papers/{paper_id}/chat",
        json={"question": "Any related work?", "outside": True},
    ).json()[0]
    assert [c.outside for c in explainer.chats] == [False, True]
    assert asked["extra"] == {"outside": True}
    assert "this paper only" in chat_instruction(explainer.chats[0])
    assert "Outside the paper:" in chat_instruction(explainer.chats[1])


def test_structured_summary_keeps_only_cited_points_and_is_saved(
    client: TestClient, paper_id: str, explainer: ScriptedExplainer
) -> None:
    url = f"/api/v1/papers/{paper_id}/structured-summary"
    assert client.post(url, json={}).json()["level"] == "undergrad"
    assert explainer.summary_calls == 1
    summary = client.post(url, json={"level": "grad"}).json()
    assert summary["level"] == "grad"
    assert summary["dropped"] == 1
    # In section order, problem before results, each with checked quotes and pages.
    assert [p["section"] for p in summary["points"]] == ["problem", "results"]
    assert summary["points"][0]["citations"] == [
        {"quote": "attention cost grows quadratically", "page_number": 1, "page_end": None}
    ]
    assert summary["points"][1]["citations"][0]["page_number"] == 2
    assert client.get(url).json()["points"] == summary["points"]
    assert explainer.summary_calls == 2

    client.delete(f"/api/v1/papers/{paper_id}")
    assert client.get(url).status_code == 404


def test_cite_prompt_asks_for_sentences_only() -> None:
    text = cite_instruction(CiteRequest(question="What dataset?"))
    assert "Leave `answer` empty" in text and "return no quotes" in text
    assert Level.GRAD.value == "grad"
