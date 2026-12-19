import asyncio
import json
from types import SimpleNamespace
from typing import Any

from app.ai.anthropic_explainer import FALLBACK_BETA, AnthropicExplainer
from app.ai.base import ChatRequest, ExplainRequest, Level, PaperContext, Target

PAPER = PaperContext("p1", "A Paper", ["Ada"], [(1, "First page."), (2, "Second page.")])


class FakeStream:
    def __init__(self, text: str, stop_reason: str = "end_turn") -> None:
        self._message = SimpleNamespace(
            stop_reason=stop_reason, content=[SimpleNamespace(type="text", text=text)]
        )

    async def __aenter__(self) -> "FakeStream":
        return self

    async def __aexit__(self, *_: object) -> None:
        return None

    async def get_final_message(self) -> Any:
        return self._message


class FakeClient:
    def __init__(self, text: str, stop_reason: str = "end_turn") -> None:
        self.calls: list[dict[str, Any]] = []
        outer = self

        class Messages:
            def stream(self, **kwargs: Any) -> FakeStream:
                outer.calls.append(kwargs)
                return FakeStream(text, stop_reason)

        self.beta = SimpleNamespace(messages=Messages())


def _explainer(client: FakeClient) -> AnthropicExplainer:
    return AnthropicExplainer(client, model="claude-opus-5-5", effort="medium", max_tokens=16000)  # type: ignore[arg-type]


def test_explain_request_shape() -> None:
    client = FakeClient(
        json.dumps({"explanation": "E", "key_terms": [], "quotes": ["First page."]})
    )
    draft = asyncio.run(
        _explainer(client).explain(
            PAPER,
            ExplainRequest(Target.SNIP, Level.GRAD, page_number=2, image_png=b"\x89PNG"),
        )
    )
    assert draft.quotes == ["First page."]
    call = client.calls[0]
    assert call["model"] == "claude-opus-5-5"
    assert call["betas"] == [FALLBACK_BETA] and call["fallbacks"] == "default"
    assert call["output_config"]["effort"] == "medium"
    assert call["output_config"]["format"]["type"] == "json_schema"
    system = call["system"]
    assert system[1]["cache_control"] == {"type": "ephemeral"}
    assert "[Page 2]\nSecond page." in system[1]["text"]
    content = call["messages"][0]["content"]
    assert content[0]["type"] == "image" and content[0]["source"]["media_type"] == "image/png"
    assert "PhD student" in content[1]["text"]


def test_chat_sends_memory_file_then_question() -> None:
    client = FakeClient(json.dumps({"answer": "A", "quotes": []}))
    memory = "## Notes for the assistant\n\nI am a chemist.\n\n## Conversation\n\n### You\n\nQ1"
    asyncio.run(_explainer(client).chat(PAPER, ChatRequest("Why?", Level.EXPERT, memory=memory)))
    messages = client.calls[0]["messages"]
    assert [m["role"] for m in messages] == ["user"]
    assert messages[0]["content"].startswith("<memory>\n## Notes for the assistant")
    assert "I am a chemist." in messages[0]["content"]
    assert messages[0]["content"].endswith("Question: Why?")


def test_refusal_and_bad_json_raise() -> None:
    import pytest

    from app.ai.base import AIProviderError, AIRefusedError

    with pytest.raises(AIRefusedError):
        asyncio.run(_explainer(FakeClient("", "refusal")).chat(PAPER, ChatRequest("q", Level.GRAD)))
    with pytest.raises(AIProviderError):
        asyncio.run(_explainer(FakeClient("not json")).chat(PAPER, ChatRequest("q", Level.GRAD)))
