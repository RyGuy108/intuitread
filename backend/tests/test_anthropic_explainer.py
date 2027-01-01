import asyncio
import json
from types import SimpleNamespace
from typing import Any

import anthropic
import httpx2
import pytest
from anthropic.types.beta import BetaRefusalStopDetails

from app.ai.anthropic_explainer import FALLBACK_BETA, AnthropicExplainer
from app.ai.base import (
    AIProviderError,
    AIRefusedError,
    ChatRequest,
    DigestRequest,
    DigestStage,
    ExplainRequest,
    Level,
    PaperContext,
    Target,
)
from app.ai.hosted_explainer import quote_watcher

PAPER = PaperContext("p1", "A Paper", ["Ada"], [(1, "First page."), (2, "Second page.")])


class FakeStream:
    def __init__(
        self, text: str, stop_reason: str = "end_turn", model: str = "claude-served"
    ) -> None:
        self._message = SimpleNamespace(
            stop_reason=stop_reason,
            stop_details=None,
            model=model,
            content=[SimpleNamespace(type="text", text=text)],
            usage=SimpleNamespace(
                input_tokens=10,
                cache_creation_input_tokens=None,
                cache_creation=None,
                iterations=None,
                cache_read_input_tokens=90,
                output_tokens=5,
            ),
        )

    async def __aenter__(self) -> "FakeStream":
        return self

    async def __aexit__(self, *_: object) -> None:
        return None

    async def __aiter__(self) -> Any:
        yield SimpleNamespace(type="message_start")

    async def get_final_message(self) -> Any:
        return self._message


class FakeClient:
    def __init__(self, text: str, stop_reason: str = "end_turn") -> None:
        self.calls: list[dict[str, Any]] = []
        outer = self

        class Messages:
            def stream(self, **kwargs: Any) -> FakeStream:
                outer.calls.append(kwargs)
                return FakeStream(text, stop_reason, kwargs["model"])

        self.beta = SimpleNamespace(messages=Messages())


def _explainer(client: FakeClient) -> AnthropicExplainer:
    return AnthropicExplainer(client, model="claude-opus-5-5", effort="medium", max_tokens=16000)  # type: ignore[arg-type]


def test_explain_request_shape() -> None:
    client = FakeClient(json.dumps({"answer": "E", "key_terms": [], "quotes": ["First page."]}))
    draft = asyncio.run(
        _explainer(client).explain(
            PAPER,
            ExplainRequest(Target.SNIP, Level.GRAD, page_number=2, image_png=b"\x89PNG"),
        )
    )
    assert draft.quotes == ["First page."] and draft.explanation == "E"
    call = client.calls[0]
    assert call["model"] == "claude-opus-5-5"
    assert call["betas"] == [FALLBACK_BETA] and call["fallbacks"] == "default"
    assert call["output_config"]["effort"] == "medium"
    assert call["output_config"]["format"]["type"] == "json_schema"
    system = call["system"]
    assert system[1]["cache_control"] == {"type": "ephemeral", "ttl": "1h"}
    # No reading notes yet: only the title and authors, outside the cached part.
    assert system[2] == {
        "type": "text",
        "text": "<record>\nTitle: A Paper\nAuthors: Ada\n</record>",
    }
    assert "[Page 2]\nSecond page." in system[1]["text"]
    content = call["messages"][0]["content"]
    assert content[0]["type"] == "image" and content[0]["source"]["media_type"] == "image/png"
    assert "an advanced reader" in content[1]["text"]


def test_chat_sends_memory_file_then_question() -> None:
    client = FakeClient(json.dumps({"answer": "A", "key_terms": [], "quotes": []}))
    memory = "## Notes for the assistant\n\nI am a chemist.\n\n## Conversation\n\n### You\n\nQ1"
    asyncio.run(_explainer(client).chat(PAPER, ChatRequest("Why?", Level.EXPERT, memory=memory)))
    messages = client.calls[0]["messages"]
    assert [m["role"] for m in messages] == ["user"]
    assert messages[0]["content"].startswith("<memory>\n## Notes for the assistant")
    assert "I am a chemist." in messages[0]["content"]
    assert messages[0]["content"].endswith("Question: Why?")


def test_refusal_and_bad_json_raise() -> None:
    with pytest.raises(AIRefusedError):
        asyncio.run(_explainer(FakeClient("", "refusal")).chat(PAPER, ChatRequest("q", Level.GRAD)))
    with pytest.raises(AIProviderError):
        asyncio.run(_explainer(FakeClient("not json")).chat(PAPER, ChatRequest("q", Level.GRAD)))


OPUS, OPUS_5, OPUS_4 = "claude-opus-5-5", "claude-opus-5", "claude-opus-4-8"
SONNET, SONNET_55, SONNET_5 = "claude-sonnet-5-6", "claude-sonnet-5-5", "claude-sonnet-5"


@pytest.mark.parametrize(
    ("hard", "category", "by_the_api", "answers", "asked"),
    [
        (False, "cryptanalysis", [], SONNET_55, [SONNET, SONNET_55]),
        (False, None, [], SONNET_5, [SONNET, SONNET_55, SONNET_5]),
        # Sonnet 5.5 declines work on training models too, so it isn't asked.
        (False, "frontier_llm", [], SONNET_5, [SONNET, SONNET_5]),
        (True, "frontier_llm", [], OPUS_4, [OPUS, OPUS_5, OPUS_4]),
        # The API has already asked one of them.
        (True, "bio", [OPUS_5], OPUS_4, [OPUS, OPUS_4]),
        (True, "bio", [], None, [OPUS, OPUS_5, OPUS_4]),
        (False, "general_harms", [], SONNET_5, [SONNET]),
    ],
)
def test_other_models_are_asked_when_one_declines(
    hard: bool, category: str | None, by_the_api: list[str], answers: str | None, asked: list[str]
) -> None:
    client = FakeClient("")

    def stream(**request: Any) -> FakeStream:
        client.calls.append(request)
        if request["model"] == answers:
            reply = json.dumps({"answer": "A", "key_terms": [], "quotes": []})
            return FakeStream(reply, model=request["model"])
        declined = FakeStream("", "refusal", request["model"])
        declined._message.stop_details = BetaRefusalStopDetails(
            type="refusal",
            category=category,  # type: ignore[arg-type]
        )
        if len(client.calls) == 1 and by_the_api:
            tried = [request["model"], *by_the_api]
            declined._message.usage.iterations = [
                SimpleNamespace(**{**vars(declined._message.usage), "model": model})
                for model in tried
            ]
        return declined

    client.beta.messages.stream = stream
    explainer = AnthropicExplainer(
        client,  # type: ignore[arg-type]
        model=OPUS,
        reader_model=SONNET,
        effort="medium",
        max_tokens=16000,
    )
    chat = explainer.chat(PAPER, ChatRequest("q", Level.GRAD, hard=hard))
    if answers == asked[-1]:
        draft = asyncio.run(chat)
        assert draft.answer == "A" and draft.credit() == {"stand_in": answers}
        # What the declined attempts cost is counted too.
        assert explainer.usage["output"] == 5 * (len(asked) + (2 if by_the_api else 1) - 1)
    else:
        with pytest.raises(AIRefusedError, match="choose another model"):
            asyncio.run(chat)
    assert [call["model"] for call in client.calls] == asked
    assert ["fallbacks" in call for call in client.calls] == [True, *(False for _ in asked[1:])]
    assert all(call["output_config"]["effort"] == "medium" for call in client.calls)


def test_the_model_that_was_chosen_is_not_called_a_stand_in() -> None:
    client = FakeClient(json.dumps({"answer": "A", "quotes": []}))
    draft = asyncio.run(_explainer(client).chat(PAPER, ChatRequest("q", Level.GRAD)))
    assert draft.credit() == {}


def test_quotes_are_passed_on_as_each_is_finished() -> None:
    heard: list[list[str]] = []
    watch = quote_watcher(heard.append)
    for text in (
        '{"answer": "", "quo',
        '{"answer": "", "quotes": ["On',
        '{"answer": "", "quotes": ["One."',
        '{"answer": "", "quotes": ["One.", "Tw',
        '{"answer": "", "quotes": ["One.", "Two."]}',
        # Another model took over and began again.
        '{"answer": "", "quotes": ["Uno."',
    ):
        watch(text)
    assert heard == [["One."], ["One.", "Two."], ["Uno."]]


def test_every_call_shares_one_output_format_so_the_cache_survives() -> None:
    client = FakeClient(json.dumps({"answer": "A", "key_terms": [], "quotes": []}))
    explainer = _explainer(client)
    asyncio.run(explainer.chat(PAPER, ChatRequest("q", Level.GRAD)))
    asyncio.run(explainer.explain(PAPER, ExplainRequest(Target.PAPER, Level.GRAD)))
    asyncio.run(explainer.digest(PAPER, DigestRequest(DigestStage.MAP)))
    formats = [call["output_config"] for call in client.calls]
    assert formats[0] == formats[1] == formats[2]
    prefixes = [call["system"] for call in client.calls]
    assert prefixes[0] == prefixes[1] == prefixes[2]


def test_reading_notes_follow_the_paper_with_their_own_cache_point() -> None:
    client = FakeClient(json.dumps({"answer": "A", "key_terms": [], "quotes": []}))
    read = PaperContext("p1", "A Paper", ["Ada"], [(1, "First page.")], digest="## Overview\nX")
    asyncio.run(_explainer(client).chat(read, ChatRequest("q", Level.GRAD)))
    system = client.calls[0]["system"]
    assert "<paper>" in system[1]["text"]
    assert "<reading_notes>\n## Overview" in system[2]["text"]
    assert system[2]["cache_control"] == {"type": "ephemeral", "ttl": "1h"}


def test_a_new_title_keeps_the_cached_paper() -> None:
    client = FakeClient(json.dumps({"answer": "A"}))
    for title in ("As printed", "As published"):
        paper = PaperContext("p1", title, [], [(1, "First page.")])
        asyncio.run(_explainer(client).chat(paper, ChatRequest("q", Level.GRAD)))
    before, after = (call["system"] for call in client.calls)
    assert before[:2] == after[:2] and before[2] != after[2]


def test_says_when_the_model_begins_to_answer() -> None:
    """The start is reported before the answer is complete, and the answer still arrives."""
    seen: list[str] = []

    class Events(FakeStream):
        async def __aiter__(self) -> Any:
            for name in ("message_start", "message_stop"):
                seen.append(name)
                yield name

    client = FakeClient("")
    stream = Events(json.dumps({"answer": "Notes"}))
    client.beta.messages.stream = lambda **_: stream
    request = DigestRequest(DigestStage.MAP, on_start=lambda: seen.append("started"))
    assert asyncio.run(_explainer(client).digest(PAPER, request)) == "Notes"
    assert seen[:2] == ["message_start", "started"]


class WrittenInPieces(FakeStream):
    """A reply that arrives in pieces, in one block of text or more."""

    def __init__(self, *blocks: list[str]) -> None:
        super().__init__("")
        self._blocks = blocks
        self.current_message_snapshot = SimpleNamespace(content=[])

    async def __aiter__(self) -> Any:
        content = self.current_message_snapshot.content
        for pieces in self._blocks:
            content.append(SimpleNamespace(type="text", text=""))
            for piece in pieces:
                content[-1].text += piece
                yield SimpleNamespace(type="text")
        self._message.content = content


def _chat_in_pieces(*blocks: list[str]) -> tuple[str, list[str], list[str]]:
    client = FakeClient("")
    client.beta.messages.stream = lambda **_: WrittenInPieces(*blocks)
    seen: list[str] = []
    request = ChatRequest("Why?", Level.GRAD, on_text=seen.append)
    draft = asyncio.run(_explainer(client).chat(PAPER, request))
    return draft.answer, draft.quotes, seen


def test_the_answer_is_reported_as_it_is_written() -> None:
    """Only the answer: quotes are not shown until they have been checked."""
    answer, quotes, seen = _chat_in_pieces(
        [
            '{"ans',
            'wer": "It',
            " cuts\\",
            "n\\ud83d",
            '\\ude00 cost."',
            ', "quotes": ["First',
            ' page."]}',
        ]
    )
    assert seen == ["It", "It cuts", "It cuts\n", "It cuts\n\U0001f600 cost."]
    assert answer == seen[-1] and quotes == ["First page."]


def test_the_words_come_through_the_real_client() -> None:
    def event(kind: str, **data: Any) -> str:
        return f"event: {kind}\ndata: {json.dumps({'type': kind, **data})}\n\n"

    usage = {"input_tokens": 1, "output_tokens": 1}
    message = {
        "id": "m",
        "type": "message",
        "role": "assistant",
        "model": "m",
        "content": [],
        "stop_reason": None,
        "stop_sequence": None,
        "usage": usage,
    }
    body = event("message_start", message=message)
    body += event("content_block_start", index=0, content_block={"type": "text", "text": ""})
    for piece in ('{"answer": "It', ' cuts"', ', "quotes": []}'):
        delta = {"type": "text_delta", "text": piece}
        body += event("content_block_delta", index=0, delta=delta)
    body += event("content_block_stop", index=0)
    done = {"stop_reason": "end_turn", "stop_sequence": None}
    body += event("message_delta", delta=done, usage=usage) + event("message_stop")

    def reply(_: httpx2.Request) -> httpx2.Response:
        return httpx2.Response(200, headers={"content-type": "text/event-stream"}, text=body)

    client = anthropic.AsyncAnthropic(
        api_key="test",
        base_url="https://claude.test",
        http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(reply)),
    )
    explainer = AnthropicExplainer(client, model="m", effort="medium", max_tokens=100)
    seen: list[str] = []
    request = ChatRequest("Why?", Level.GRAD, on_text=seen.append)
    assert asyncio.run(explainer.chat(PAPER, request)).answer == "It cuts"
    assert seen == ["It", "It cuts"]


def test_a_model_that_takes_over_carries_on_or_begins_again() -> None:
    assert _chat_in_pieces(['{"answer": "One'], [' two"}'])[0] == "One two"
    answer, _, seen = _chat_in_pieces(['{"answer": "One'], ['{"answer": "Other', '"}'])
    assert answer == "Other" and seen == ["One", "Other"]


@pytest.mark.parametrize(
    ("status", "message", "expected"),
    [
        (401, "invalid x-api-key", "did not accept the API key"),
        (400, "Your credit balance is too low", "out of credit"),
        (400, "something else", r"request failed \(400\)"),
    ],
)
def test_says_what_is_wrong_with_the_key(status: int, message: str, expected: str) -> None:
    def refuse(_: httpx2.Request) -> httpx2.Response:
        body = {"type": "error", "error": {"type": "error", "message": message}}
        return httpx2.Response(status, json=body)

    client = anthropic.AsyncAnthropic(
        api_key="test",
        base_url="https://claude.test",
        http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(refuse)),
    )
    explainer = AnthropicExplainer(client, model="m", effort="medium", max_tokens=100)
    with pytest.raises(AIProviderError, match=expected):
        asyncio.run(explainer.chat(PAPER, ChatRequest("Why?", Level.GRAD)))
