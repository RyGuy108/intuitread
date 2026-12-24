"""Answers sent to the reader while they are being written."""

import asyncio
import json
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.ai.base import (
    AIProviderError,
    ChatDraft,
    ChatRequest,
    ExplainDraft,
    ExplainRequest,
    PaperContext,
)
from app.ai.demo_explainer import DemoExplainer
from app.api.answer_stream import AnswerStreams
from app.api.schemas import ChatMessageOut
from tests.test_ai_api import PNG

REAL = "global tokens are essential"
INVENTED = "We beat every baseline by 40 points."


class WritingExplainer(DemoExplainer):
    name = "writing"
    drafts = ("It cuts", "It cuts memory.")
    error: Exception | None = None

    async def chat(self, paper: PaperContext, request: ChatRequest) -> ChatDraft:
        self._write(request)
        return ChatDraft(answer=self.drafts[-1], quotes=[REAL, INVENTED])

    async def explain(self, paper: PaperContext, request: ExplainRequest) -> ExplainDraft:
        self._write(request)
        return ExplainDraft(explanation=self.drafts[-1], quotes=[REAL, INVENTED])

    def _write(self, request: ChatRequest | ExplainRequest) -> None:
        for text in self.drafts:
            if request.on_text is not None:
                request.on_text(text)
        if self.error is not None:
            raise self.error


@pytest.fixture
def explainer() -> WritingExplainer:
    return WritingExplainer()


def stream(client: TestClient, path: str, **body: Any) -> list[dict[str, Any]]:
    response = client.post(f"/api/v1/papers/{path}/stream", json=body)
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("application/x-ndjson")
    return [json.loads(line) for line in response.text.splitlines()]


def test_chat_sends_the_words_then_the_saved_messages(client: TestClient, paper_id: str) -> None:
    *words, last = stream(client, f"{paper_id}/chat", question="Why?")
    assert [w["text"] for w in words] == ["It cuts", " memory."]
    assert not any(w["restart"] for w in words)
    assert INVENTED not in json.dumps([words, last])
    question, answer = last["result"]
    assert question["content"] == "Why?" and answer["content"] == "It cuts memory."
    assert [c["page_number"] for c in answer["citations"]] == [2]
    saved = client.get(f"/api/v1/papers/{paper_id}/chat").json()
    assert [m["id"] for m in saved] == [question["id"], answer["id"]]


def test_explain_sends_the_words_then_the_checked_result(client: TestClient, paper_id: str) -> None:
    *words, last = stream(
        client, f"{paper_id}/explain", target="snip", image_base64=PNG, save_to_chat=True
    )
    assert "".join(w["text"] for w in words) == last["result"]["explanation"]
    assert last["result"]["unverified_quotes"] == 1
    assert len(last["result"]["messages"]) == 2


def test_an_answer_begun_again_replaces_the_first(
    client: TestClient, paper_id: str, explainer: WritingExplainer
) -> None:
    explainer.drafts = ("One", "Another")
    words = stream(client, f"{paper_id}/chat", question="Why?")[:-1]
    assert [(w["text"], w["restart"]) for w in words] == [("One", False), ("Another", True)]


@pytest.mark.parametrize(
    ("error", "status", "message"),
    [
        (AIProviderError("could not reach Claude"), 502, "could not reach Claude"),
        (RuntimeError("secret"), 500, "Something went wrong while answering. Try again."),
    ],
)
def test_a_failure_part_way_is_the_last_line(
    client: TestClient,
    paper_id: str,
    explainer: WritingExplainer,
    error: Exception,
    status: int,
    message: str,
) -> None:
    explainer.error = error
    last = stream(client, f"{paper_id}/chat", question="Why?")[-1]
    assert (last["status"], last["error"]) == (status, message)
    assert client.get(f"/api/v1/papers/{paper_id}/chat").json() == []


def test_a_missing_paper_is_reported(client: TestClient) -> None:
    [last] = stream(client, "missing/chat", question="Why?")
    assert last["status"] == 404


def test_an_answer_is_finished_when_the_reader_leaves() -> None:
    async def scenario() -> bool:
        finished = asyncio.Event()

        async def work(on_text: Any, _: Any, __: Any) -> list[ChatMessageOut]:
            on_text("First words")
            await asyncio.sleep(0.01)
            finished.set()
            return []

        body = AnswerStreams().respond(work).body_iterator
        await anext(aiter(body))
        await body.aclose()  # type: ignore[union-attr]
        await asyncio.wait_for(finished.wait(), 1)
        return finished.is_set()

    assert asyncio.run(scenario())
