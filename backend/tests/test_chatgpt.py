"""ChatGPT as an answerer, and choosing the provider, models, effort and key in the app.

OpenAI's own client talks to a stand-in for its server here, so what is tested is what is sent.
"""

import asyncio
import json
import stat
from pathlib import Path
from typing import Any

import httpx2
import openai
import pytest
from fastapi.testclient import TestClient

from app.ai.base import (
    AIProviderError,
    AIRefusedError,
    AIUse,
    ChatRequest,
    DigestRequest,
    DigestStage,
    ExplainRequest,
    Level,
    MapCandidate,
    PaperContext,
    ReviewPlanRequest,
    ScreenRequest,
    Target,
    Task,
)
from app.ai.hosted_explainer import Models
from app.ai.openai_explainer import OpenAIExplainer
from app.ai.pricing import Tokens, cost_usd
from app.core.config import AccountsMode, AppEnvironment, Settings
from app.main import create_app

PAPER = PaperContext("p1", "A Paper", ["Ada"], [(1, "First page.")])
ASTRA, SOL, LUNA = "gpt-6.3-astra", "gpt-6.2-sol", "gpt-6-luna"
MODELS = Models(strong=ASTRA, reader=SOL, notes=LUNA, screen=LUNA)
ANSWER = json.dumps({"answer": "It cuts cost.", "quotes": ["First page."]})


def _key(request: httpx2.Request) -> str:
    return request.headers.get("x-api-key") or request.headers["authorization"][7:]


class FakeOpenAI:
    """Answers /v1/responses as a stream of events, and /v1/models/<name>. Claude's too."""

    def __init__(self, text: str = ANSWER) -> None:
        self.text = text
        self.requests: list[httpx2.Request] = []
        self.bodies: list[dict[str, Any]] = []
        self.known = {ASTRA, SOL, LUNA, "gpt-6.1-terra", "claude-opus-5-5", "claude-sonnet-5-6"}
        self.keys = {"sk-good", "sk-ant-good"}
        self.failure: tuple[int, dict[str, Any]] | None = None
        self.ending: dict[str, Any] = {}
        self.usage = {
            "input_tokens": 1000,
            "input_tokens_details": {"cached_tokens": 600, "cache_write_tokens": 300},
            "output_tokens": 50,
            "output_tokens_details": {"reasoning_tokens": 20},
            "total_tokens": 1050,
        }

    def __call__(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append(request)
        if _key(request) not in self.keys:
            return httpx2.Response(401, json={"error": {"message": "bad key", "code": "invalid"}})
        if self.failure is not None:
            status, error = self.failure
            return httpx2.Response(status, json={"error": error})
        if "/models/" in request.url.path:
            model = request.url.path.rsplit("/", 1)[1]
            if model not in self.known:
                return httpx2.Response(404, json={"error": {"message": "no such model"}})
            return httpx2.Response(200, json={"id": model, "object": "model"})
        self.bodies.append(json.loads(request.content))
        return httpx2.Response(
            200, headers={"content-type": "text/event-stream"}, text=self._events()
        )

    def _events(self) -> str:
        message = {
            "id": "msg",
            "type": "message",
            "role": "assistant",
            "status": "completed",
            "content": [{"type": "output_text", "text": self.text, "annotations": []}],
        }
        response = {
            "id": "resp",
            "object": "response",
            "created_at": 0,
            "model": f"{self.bodies[-1]['model']}-2026-12-01",
            "status": "completed",
            "output": [message],
            "usage": self.usage,
            **self.ending,
        }
        kinds: list[dict[str, Any]] = [
            {"type": "response.created", "response": {**response, "status": "in_progress"}},
            {"type": "response.output_item.added", "output_index": 0, "item": message},
        ]
        place = {"item_id": "msg", "output_index": 0, "content_index": 0, "logprobs": []}
        for start in range(0, len(self.text), 12):
            piece = self.text[start : start + 12]
            kinds.append({"type": "response.output_text.delta", "delta": piece, **place})
        kinds.append({"type": f"response.{response['status']}", "response": response})
        return "".join(
            f"event: {k['type']}\ndata: {json.dumps({**k, 'sequence_number': n})}\n\n"
            for n, k in enumerate(kinds)
        )

    def http(self) -> httpx2.AsyncClient:
        return httpx2.AsyncClient(transport=httpx2.MockTransport(self))


def _explainer(
    server: FakeOpenAI, uses: list[AIUse] | None = None, effort: str = "medium"
) -> OpenAIExplainer:
    async def record(use: AIUse) -> None:
        if uses is not None:
            uses.append(use)

    client = openai.AsyncOpenAI(api_key="sk-good", http_client=server.http(), max_retries=0)
    return OpenAIExplainer(client, MODELS, effort=effort, max_tokens=32_000, record=record)


def test_a_question_is_answered_with_the_paper_cached_and_nothing_stored() -> None:
    server, seen = FakeOpenAI(), []  # type: ignore[var-annotated]
    draft = asyncio.run(
        _explainer(server).chat(PAPER, ChatRequest("Why?", Level.GRAD, on_text=seen.append))
    )
    assert draft.answer == "It cuts cost." and draft.quotes == ["First page."]
    assert len(seen) > 1 and seen[-1] == draft.answer  # shown as it is written
    body = server.bodies[0]
    assert body["model"] == SOL and body["reasoning"] == {"effort": "medium"}
    assert body["store"] is False and body["stream"] is True
    assert body["text"]["format"]["strict"] is True
    developer, user = body["input"]
    marked = [part["text"] for part in developer["content"] if "prompt_cache_breakpoint" in part]
    # The instructions, which any other paper shares, and the paper.
    assert len(marked) == 2 and "First page." in marked[1]
    assert "Why?" in user["content"][0]["text"]


def test_a_snip_is_sent_as_an_image() -> None:
    server = FakeOpenAI()
    request = ExplainRequest(Target.SNIP, Level.GRAD, image_png=b"png")
    asyncio.run(_explainer(server).explain(PAPER, request))
    image, text = server.bodies[0]["input"][1]["content"]
    assert image["image_url"] == "data:image/png;base64,cG5n" and text["type"] == "input_text"


def test_each_job_goes_to_its_model_at_its_effort_and_is_counted() -> None:
    server, uses = FakeOpenAI(), []  # type: ignore[var-annotated]
    explainer = _explainer(server, uses, effort="max")

    async def run() -> None:
        await explainer.digest(PAPER, DigestRequest(DigestStage.MAP))
        await explainer.chat(PAPER, ChatRequest("q", Level.GRAD))
        await explainer.chat(PAPER, ChatRequest("q", Level.GRAD, hard=True))
        server.text = '{"ratings": []}'
        papers = [MapCandidate("T", ["A"], 2020, "abstract")]
        await explainer.screen_papers(ScreenRequest("q", ["c"], papers))

    asyncio.run(run())
    sent = [(body["model"], body["reasoning"]["effort"]) for body in server.bodies]
    # Work nobody sees does not get the reader's extra effort.
    assert sent == [(LUNA, "medium"), (SOL, "max"), (ASTRA, "max"), (LUNA, "low")]
    # Long thinking counts as output, so it needs the room.
    assert [body["max_output_tokens"] for body in server.bodies] == [32_000, 64_000, 64_000, 32_000]
    assert [use.model for use in uses] == [LUNA, SOL, ASTRA, LUNA]  # not the dated names
    assert uses[1].task is Task.QUESTION
    # OpenAI's input count includes what was cached: each token is billed once.
    assert uses[1].tokens == Tokens(input=100, cache_write_5m=300, cache_read=600, output=50)
    expected = (100 * 2.0 + 300 * 2.5 + 600 * 0.10 + 50 * 10.0) / 1_000_000
    assert cost_usd(SOL, uses[1].tokens) == pytest.approx(expected)


def test_the_recommended_effort_depends_on_the_task() -> None:
    server = FakeOpenAI()
    explainer = _explainer(server, effort="recommended")

    async def run() -> None:
        await explainer.digest(PAPER, DigestRequest(DigestStage.MAP))
        await explainer.chat(PAPER, ChatRequest("q", Level.GRAD))
        await explainer.chat(PAPER, ChatRequest("q", Level.GRAD, hard=True))
        await explainer.explain(PAPER, ExplainRequest(Target.PAPER, Level.GRAD, hard=True))
        server.text = '{"queries": ["a"], "criteria": ["b"]}'
        await explainer.plan_review(ReviewPlanRequest("q"))
        server.text = '{"ratings": []}'
        papers = [MapCandidate("T", ["A"], 2020, "abstract")]
        await explainer.screen_papers(ScreenRequest("q", ["c"], papers))
        await explainer.screen_papers(ScreenRequest("q", ["c"], papers, closely=True))

    asyncio.run(run())
    assert [(body["model"], body["reasoning"]["effort"]) for body in server.bodies] == [
        (LUNA, "medium"),
        (SOL, "medium"),
        (ASTRA, "high"),
        (ASTRA, "high"),
        (ASTRA, "medium"),
        (LUNA, "low"),
        (ASTRA, "low"),
    ]
    assert (explainer.usual_effort, explainer.hard_effort) == ("medium", "high")


def test_long_prompts_cost_more_from_each_models_own_limit() -> None:
    assert cost_usd(SOL, Tokens(input=272_000)) == pytest.approx(0.544)
    assert cost_usd(SOL, Tokens(input=272_001)) == pytest.approx(1.088004)


@pytest.mark.parametrize(
    ("ending", "error", "message"),
    [
        (
            {"output": [{"id": "m", "type": "message", "role": "assistant", "status": "completed",
                         "content": [{"type": "refusal", "refusal": "No."}]}]},
            AIRefusedError,
            "ChatGPT declined",
        ),
        (
            {"status": "incomplete", "incomplete_details": {"reason": "max_output_tokens"}},
            AIProviderError,
            "cut off",
        ),
        (
            {"status": "incomplete", "incomplete_details": {"reason": "content_filter"}},
            AIRefusedError,
            "ChatGPT declined",
        ),
        (
            {"status": "failed", "error": {"code": "server_error", "message": "x"}},
            AIProviderError,
            "server_error",
        ),
    ],
)  # fmt: skip
def test_answers_that_did_not_come(ending: Any, error: type[Exception], message: str) -> None:
    server = FakeOpenAI()
    server.ending = ending
    with pytest.raises(error, match=message):
        asyncio.run(_explainer(server).chat(PAPER, ChatRequest("q", Level.GRAD)))


@pytest.mark.parametrize(
    ("status", "error", "message"),
    [
        (401, {"message": "bad"}, "did not accept the API key"),
        (404, {"message": "no"}, "can't use the chosen model"),
        (429, {"message": "slow down", "code": "rate_limit_exceeded"}, "rate limited"),
        (429, {"message": "x", "code": "insufficient_quota"}, "subscription does not include"),
        (400, {"message": "x"}, r"failed \(400\)"),
    ],
)
def test_says_what_is_wrong(status: int, error: dict[str, Any], message: str) -> None:
    server = FakeOpenAI()
    server.failure = (status, error)
    with pytest.raises(AIProviderError, match=message):
        asyncio.run(_explainer(server).chat(PAPER, ChatRequest("q", Level.GRAD)))


# Choosing in the app ---------------------------------------------------------------------------


def _client(tmp_path: Path, server: FakeOpenAI, **env: Any) -> TestClient:
    settings = Settings(
        _env_file=None,  # type: ignore[call-arg]
        app_env=AppEnvironment.TEST,
        database_url=f"sqlite+aiosqlite:///{tmp_path / 'x.db'}",
        storage_dir=tmp_path / "storage",
        accounts=AccountsMode.OFF,  # these tests have no database
        **{"anthropic_api_key": None, "openai_api_key": None, **env},
    )
    return TestClient(create_app(settings, hosted_http=server.http()))


CHATGPT = {"provider": "openai", "reader_model": SOL, "strong_model": ASTRA, "effort": "high"}
URL = "/api/v1/ai/model"


def test_chatgpt_can_be_chosen_with_a_key_and_stays_chosen(tmp_path: Path) -> None:
    server = FakeOpenAI()
    client = _client(tmp_path, server)
    assert client.get(URL).json()["default_provider"] == "demo"
    assert client.put(f"{URL}/hosted", json=CHATGPT).status_code == 422  # no key anywhere

    chosen = client.put(f"{URL}/hosted", json={**CHATGPT, "api_key": " sk-good "})
    assert chosen.status_code == 200 and "sk-good" not in chosen.text
    found = {h["provider"]: h for h in chosen.json()["hosted"]}
    assert chosen.json()["default_provider"] == "openai"
    assert found["openai"]["key_from"] == "app" and found["openai"]["chosen"]["effort"] == "high"
    assert found["anthropic"]["key_from"] is None
    status = client.get("/api/v1/ai/status").json()
    assert (status["provider"], status["model"], status["effort"]) == ("openai", SOL, "high")
    # Think harder is on the reading model, unless that saving is switched off.
    assert status["strong_model"] == SOL
    assert client.put(f"{URL}/savings", json={"on": []}).status_code == 200
    assert client.get("/api/v1/ai/status").json()["strong_model"] == ASTRA

    saved = tmp_path / "storage" / "settings" / "assistant.json"
    assert stat.S_IMODE(saved.stat().st_mode) == 0o600
    # After a restart too, and even if .env now has a Claude key.
    again = _client(tmp_path, server, anthropic_api_key="sk-ant-good")
    assert again.get("/api/v1/ai/status").json()["provider"] == "openai"
    # Back to what .env says, with the choices still filled in.
    assert again.put(f"{URL}/default").json()["default_provider"] == "anthropic"
    assert _client(tmp_path, server).get(URL).json()["hosted"][2]["key_from"] == "app"


def test_a_key_or_model_that_does_not_work_is_not_saved(tmp_path: Path) -> None:
    server = FakeOpenAI()
    client = _client(tmp_path, server)
    bad = client.put(f"{URL}/hosted", json={**CHATGPT, "api_key": "sk-bad"})
    assert bad.status_code == 502 and "did not accept this API key" in bad.json()["detail"]
    server.known.remove(ASTRA)
    bad = client.put(f"{URL}/hosted", json={**CHATGPT, "api_key": "sk-good"})
    assert "can't use GPT-6.3 Astra" in bad.json()["detail"]
    assert client.get(URL).json()["default_provider"] == "demo"
    assert not (tmp_path / "storage" / "settings" / "assistant.json").exists()
    assert server.bodies == []  # checking a key costs nothing


def test_claudes_models_and_effort_can_be_changed_without_typing_the_key(tmp_path: Path) -> None:
    server = FakeOpenAI()
    client = _client(tmp_path, server, anthropic_api_key="sk-ant-good", openai_api_key="sk-good")
    assert client.get("/api/v1/ai/status").json()["model"] == "claude-sonnet-5-6"
    opus = {
        "provider": "anthropic",
        "reader_model": "claude-opus-5-5",
        "strong_model": "claude-opus-5-5",
        "effort": "xhigh",
    }
    found = client.put(f"{URL}/hosted", json=opus).json()["hosted"][0]
    assert found["key_from"] == "env"
    assert found["recommended"]["reader_model"] == "claude-sonnet-5-6"
    status = client.get("/api/v1/ai/status").json()
    assert (status["model"], status["effort"]) == ("claude-opus-5-5", "xhigh")
    # Each key goes to its own maker only.
    client.put(f"{URL}/hosted", json=CHATGPT)
    sent = {(request.url.host, _key(request)) for request in server.requests}
    assert sent == {("api.anthropic.com", "sk-ant-good"), ("api.openai.com", "sk-good")}


def test_removing_the_key_never_moves_papers_to_another_company(tmp_path: Path) -> None:
    server = FakeOpenAI()
    client = _client(tmp_path, server, openai_api_key="sk-good")
    client.put(f"{URL}/hosted", json=CHATGPT)
    # The key is taken out of .env and one for Claude put in.
    later = _client(tmp_path, server, anthropic_api_key="sk-ant-good")
    assert later.get("/api/v1/ai/status").json()["provider"] == "openai"
    explainer = later.app.state.explainer  # type: ignore[attr-defined]
    with pytest.raises(AIProviderError, match="OpenAI did not accept the API key"):
        asyncio.run(explainer.chat(PAPER, ChatRequest("q", Level.GRAD)))


@pytest.mark.parametrize(
    ("env", "effort", "hard"),
    [
        ({}, "medium", "high"),
        # What every .env made from .env.example said before there was a recommended effort.
        ({"openai_effort": "medium"}, "medium", "high"),
        ({"openai_effort": "low"}, "low", "low"),
    ],
)
def test_effort_from_env(tmp_path: Path, env: dict[str, str], effort: str, hard: str) -> None:
    client = _client(tmp_path, FakeOpenAI(), openai_api_key="sk-good", **env)
    status = client.get("/api/v1/ai/status").json()
    assert (status["effort"], status["hard_effort"]) == (effort, hard)


def test_a_level_chosen_in_the_app_is_kept_for_everything(tmp_path: Path) -> None:
    server = FakeOpenAI()
    client = _client(tmp_path, server, openai_api_key="sk-good")
    client.put(f"{URL}/hosted", json={**CHATGPT, "effort": "medium"})
    again = _client(tmp_path, server, openai_api_key="sk-good")
    status = again.get("/api/v1/ai/status").json()
    assert (status["effort"], status["hard_effort"]) == ("medium", "medium")
    found = again.get(URL).json()["hosted"][2]
    assert found["chosen"]["effort"] == "medium"
    assert found["recommended"]["effort"] == "recommended"


def test_nothing_can_be_chosen_where_that_is_turned_off(tmp_path: Path) -> None:
    client = _client(tmp_path, FakeOpenAI(), own_model_enabled=False)
    body = {**CHATGPT, "api_key": "sk-good"}
    assert client.put(f"{URL}/hosted", json=body).status_code == 403
    assert client.put(f"{URL}/default").status_code == 403
    assert client.get(URL).json()["enabled"] is False


def test_an_openai_key_in_env_is_enough(tmp_path: Path) -> None:
    client = _client(tmp_path, FakeOpenAI(), openai_api_key="sk-good")
    assert client.get(URL).json()["default_provider"] == "openai"
