"""The chat inside a literature review or a reading map."""

import asyncio
import json
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.anthropic_explainer import AnthropicExplainer
from app.ai.base import (
    AIProviderError,
    Level,
    ListChatDraft,
    ListChatRequest,
    ListContext,
    ListedPaper,
    PaperSuggestion,
)
from app.ai.demo_explainer import DemoExplainer
from app.ai.prompts import LIST_TOTAL_CHARS, list_block
from app.core.config import Settings
from app.db.models import LiteratureReview, ReviewPaper
from app.domain.paper import PaperMetadata
from app.services.list_chat import check_quotes, link_papers, link_papers_so_far, number_papers
from tests.test_anthropic_explainer import FakeClient, _explainer

QUOTE = "Kernel feature maps make attention linear."
LISTED = [
    ListedPaper("aaa", "Linear [Attention] $O(n)$", ["Ada"], 2020, text=f"{QUOTE} It is fast."),
    ListedPaper("bbb", "Sparse Transformers", ["Bo"], 2019, text="We factorize the matrix here."),
]


class GuidingExplainer(DemoExplainer):
    def __init__(self) -> None:
        self.asked: list[tuple[ListContext, ListChatRequest]] = []
        self.draft = ListChatDraft(answer="Start with [P1].")
        self.error: Exception | None = None

    async def list_chat(self, listed: ListContext, request: ListChatRequest) -> ListChatDraft:
        self.asked.append((listed, request))
        if request.on_text:
            request.on_text(self.draft.answer[:-3])
            request.on_text(self.draft.answer)
        if self.error:
            raise self.error
        return self.draft


@pytest.fixture
def explainer() -> GuidingExplainer:
    return GuidingExplainer()


def add_review(client: TestClient, status: str = "done") -> str:
    async def save() -> str:
        session: AsyncSession
        async with client.app.state.session_factory() as session:  # type: ignore[attr-defined]
            review = LiteratureReview(
                question="How can attention be made linear?",
                depth="quick",
                status=status,
                queries=["linear attention"],
                criteria=["Is about attention"],
                themes=[{"name": "Kernels", "summary": "Kernel methods."}],
                stats={},
            )
            session.add(review)
            await session.flush()
            for title, score, decision, text in (
                ("Linear Attention", 9, "keep", QUOTE),
                ("Sparse Transformers", 7, None, "We factorize the attention matrix here."),
                ("Mosses of Oregon", 1, "skip", "A field guide to mosses in the state."),
            ):
                session.add(
                    ReviewPaper(
                        review_id=review.id,
                        record=PaperMetadata(
                            title=title, authors=("Ada B",), year=2020, abstract=text
                        ).model_dump(mode="json"),
                        found_by="search",
                        score=score,
                        reason="a reason",
                        decision=decision,
                    )
                )
            await session.commit()
            return review.id

    portal = client.portal
    assert portal is not None
    return portal.call(save)


def ask(client: TestClient, path: str, question: str = "Where do I start?") -> list[dict[str, Any]]:
    response = client.post(f"/api/v1/{path}/chat/stream", json={"question": question})
    assert response.status_code == 200, response.text
    return [json.loads(line) for line in response.text.splitlines()]


def test_numbers_become_links_and_unknown_ones_are_removed() -> None:
    linked = link_papers("Read [P1], then (P2; P1) [P9]. A P100 GPU, [1] and [P2](x).", LISTED)
    one = "[Linear Attention On](paper:aaa)"
    two = "[Sparse Transformers](paper:bbb)"
    assert linked == f"Read {one}, then {two}, {one}. A P100 GPU, [1] and [P2](x)."
    assert number_papers(linked, LISTED[1:]).startswith(
        "Read (a paper no longer listed), then [P1]"
    )


@pytest.mark.parametrize("cut", ["[", "[P", "[P1", "[P1, ", "[P1 and P", "(P2"])
def test_a_half_written_number_is_held_back(cut: str) -> None:
    assert link_papers_so_far(f"Read {cut}", LISTED) == "Read"


def test_ordinary_brackets_are_left_alone() -> None:
    assert link_papers_so_far("It is fast (for now", LISTED) == "It is fast (for now"


def test_a_quote_must_be_in_one_papers_own_words() -> None:
    across = "It is fast. We factorize the matrix here."
    found = check_quotes(LISTED, [QUOTE, "An invented sentence about results.", across, QUOTE])
    assert found == [{"quote": QUOTE, "paper_id": "aaa"}]


def test_asking_a_review(client: TestClient, explainer: GuidingExplainer) -> None:
    review_id = add_review(client)
    explainer.draft = ListChatDraft(
        answer="Start with [P1], then [P2].",
        quotes=[QUOTE, "Never written anywhere."],
        papers=[
            PaperSuggestion(title="Attention Is All You Need", first_author="Vaswani"),
            PaperSuggestion(title="Sparse Transformers"),
            PaperSuggestion(title="Imaginary Transformers"),
        ],
    )
    *words, last = ask(client, f"reviews/{review_id}")
    listed, request = explainer.asked[0]
    ids = [p.paper_id for p in listed.papers]
    assert "".join(w["text"] for w in words) == last["result"][1]["content"]
    question, answer = last["result"]
    assert question["content"] == "Where do I start?"
    assert answer["content"] == (
        f"Start with [Linear Attention](paper:{ids[0]}), "
        f"then [Sparse Transformers](paper:{ids[1]})."
    )
    assert answer["quotes"] == [{"quote": QUOTE, "paper_id": ids[0]}]
    # The listed one is no suggestion, and the invented one has no record.
    assert [p["title"] for p in answer["papers"]] == ["Attention Is All You Need"]
    assert "Imaginary Transformers" in answer["extra"]["not_found"]
    assert request.state == "Kept by the reader: P1. Skipped: P3."
    assert [p.brief for p in listed.papers] == [False, False, True]

    ask(client, f"reviews/{review_id}", "And after that?")
    remembered = explainer.asked[1][1].conversation
    assert "Reader: Where do I start?" in remembered and "Start with [P1], then [P2]." in remembered
    saved = client.get(f"/api/v1/reviews/{review_id}/chat").json()
    assert [m["role"] for m in saved] == ["user", "assistant"] * 2

    other = add_review(client)
    assert client.get(f"/api/v1/reviews/{other}/chat").json() == []
    assert client.delete(f"/api/v1/reviews/{review_id}/chat").status_code == 204
    assert client.get(f"/api/v1/reviews/{review_id}/chat").json() == []


def test_a_review_with_a_chat_can_be_deleted(client: TestClient) -> None:
    review_id = add_review(client)
    ask(client, f"reviews/{review_id}")
    assert client.delete(f"/api/v1/reviews/{review_id}").status_code == 204
    assert client.get(f"/api/v1/reviews/{review_id}/chat").json() == []


def test_asking_a_map(client: TestClient, explainer: GuidingExplainer, paper_id: str) -> None:
    created = client.post(
        "/api/v1/reading-maps",
        json={"topic": "long documents", "items": [{"paper_id": paper_id, "reason": "the basis"}]},
    ).json()
    client.patch(f"/api/v1/papers/{paper_id}", json={"reading_status": "read"})
    explainer.draft = ListChatDraft(
        answer="Start with [P1].",
        quotes=["We propose a sparse attention pattern that attends to local windows"],
    )
    path = f"reading-maps/{created['id']}"
    answer = ask(client, path)[-1]["result"][1]
    assert f"(paper:{paper_id})" in answer["content"]
    assert answer["quotes"][0]["paper_id"] == paper_id  # from its first page: it has no abstract
    listed, request = explainer.asked[0]
    assert listed.kind == "map" and "why it is on the map: the basis" in listed.papers[0].facts
    assert request.state == "Read so far: P1. In progress: none."
    assert client.delete(f"/api/v1/{path}").status_code == 204
    assert client.get(f"/api/v1/{path}/chat").json() == []


def test_what_cannot_be_asked(client: TestClient, explainer: GuidingExplainer) -> None:
    assert ask(client, "reviews/missing")[-1]["status"] == 404
    assert ask(client, "reading-maps/missing")[-1]["status"] == 404
    assert ask(client, f"reviews/{add_review(client, 'running')}")[-1]["status"] == 409
    explainer.error = AIProviderError("could not reach Claude")
    review_id = add_review(client)
    assert ask(client, f"reviews/{review_id}")[-1]["error"] == "could not reach Claude"
    assert client.get(f"/api/v1/reviews/{review_id}/chat").json() == []


def test_the_list_is_cached_and_the_readers_calls_are_not_in_it() -> None:
    fake = FakeClient(json.dumps({"answer": "[P1]", "quotes": [QUOTE]}))
    explainer: AnthropicExplainer = _explainer(fake)
    request = ListChatRequest("Which first?", Level.GRAD, state="Kept by the reader: P2.")
    draft = asyncio.run(explainer.list_chat(ListContext("review", "Q", LISTED), request))
    assert draft.answer == "[P1]" and draft.quotes == [QUOTE]
    call = SimpleNamespace(**fake.calls[0])
    assert call.system[1]["cache_control"]["type"] == "ephemeral"
    assert "[P2] Sparse Transformers (Bo, 2019)" in call.system[1]["text"]
    assert "Kept by the reader" not in call.system[1]["text"]
    assert "Kept by the reader: P2." in call.messages[0]["content"]


def test_a_long_list_keeps_every_paper() -> None:
    papers = [
        ListedPaper(str(n), f"Paper {n}", ["A"], 2020, text="word " * 600) for n in range(200)
    ]
    block = list_block(ListContext("review", "Q", papers))
    assert len(block) < LIST_TOTAL_CHARS + 200 and "[P200] Paper 199" in block


def test_the_demo_answers_from_the_list(settings: Settings) -> None:
    request = ListChatRequest("What is linear attention?", Level.GRAD)
    draft = asyncio.run(DemoExplainer().list_chat(ListContext("map", "T", LISTED), request))
    assert "[P1]" in draft.answer and draft.quotes == [QUOTE]
