"""Which model does what, how often a paper is paid for, and what the cost counter adds up."""

import asyncio
import json
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.ai import hosted_explainer
from app.ai.anthropic_explainer import AnthropicExplainer
from app.ai.base import (
    AIProviderError,
    AIUse,
    ChatRequest,
    DigestRequest,
    DigestStage,
    ExplainRequest,
    Level,
    MapCandidate,
    PaperContext,
    PrereqRequest,
    ScreenRequest,
    SummaryRequest,
    Target,
    Task,
)
from app.ai.hosted_models import HostedModels, Provider, Tuning
from app.ai.pricing import Tokens, cost_usd
from app.ai.prompts import prerequisites_instruction
from app.core.config import Settings
from app.services.ai_costs import CostLog
from app.services.chat_memory import MemoryTurn, condensed
from tests.pdf_factory import make_pdf

PAPER = PaperContext("p1", "A Paper", ["Ada"], [(1, "First page.")])
OPUS, SONNET, HAIKU = "claude-opus-5-5", "claude-sonnet-5-6", "claude-haiku-5-5"
ANSWER = json.dumps({"answer": "A"})


def _usage(**used: Any) -> SimpleNamespace:
    blank = {
        "input_tokens": 0,
        "cache_creation_input_tokens": 0,
        "cache_read_input_tokens": 0,
        "output_tokens": 0,
        "cache_creation": None,
        "iterations": None,
    }
    return SimpleNamespace(**{**blank, **used})


class FakeClaude:
    """Answers at once, unless ``begin`` is cleared: then replies start only once it is set."""

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.stops: list[str] = []  # stop reasons of the next replies; then all end normally
        self.usage = _usage(output_tokens=5)
        self.answer = ANSWER
        self.begin: asyncio.Event | None = None
        self.beta = SimpleNamespace(messages=SimpleNamespace(stream=self._stream))

    def _stream(self, **request: Any) -> Any:
        self.calls.append(request)
        reply = SimpleNamespace(
            stop_reason=self.stops.pop(0) if self.stops else "end_turn",
            stop_details=None,
            model=request["model"],
            content=[SimpleNamespace(type="text", text=self.answer)],
            usage=self.usage,
        )
        begin = self.begin

        class Stream:
            async def __aenter__(self) -> Any:
                return self

            async def __aexit__(self, *_: object) -> None:
                return None

            async def __aiter__(self) -> Any:
                if begin is not None:
                    await begin.wait()
                yield SimpleNamespace(type="message_start")

            async def get_final_message(self) -> Any:
                return reply

        return Stream()


def _explainer(claude: FakeClaude, uses: list[AIUse] | None = None) -> AnthropicExplainer:
    async def record(use: AIUse) -> None:
        if uses is not None:
            uses.append(use)

    return AnthropicExplainer(
        claude,  # type: ignore[arg-type]
        model=OPUS,
        reader_model=SONNET,
        notes_model=HAIKU,
        effort="medium",
        max_tokens=16000,
        record=record,
    )


def test_thinking_harder_on_the_same_model_leaves_the_everyday_copy_alone() -> None:
    claude = FakeClaude()
    explainer = AnthropicExplainer(
        claude,  # type: ignore[arg-type]
        model=OPUS,
        effort="recommended",
        max_tokens=16000,
    )

    async def run() -> None:
        await explainer.chat(PAPER, ChatRequest("q", Level.GRAD))
        await explainer.chat(PAPER, ChatRequest("q", Level.GRAD, hard=True))

    asyncio.run(run())
    sent = [
        (call["output_config"]["effort"], call["system"][1]["cache_control"]["ttl"])
        for call in claude.calls
    ]
    # Claude caches a paper for each effort; the copy for a hard question is needed only briefly.
    assert sent == [("medium", "1h"), ("high", "5m")]
    assert len(explainer._used_at) == 2


def test_each_task_goes_to_its_model() -> None:
    claude, uses = FakeClaude(), []  # type: ignore[var-annotated]
    explainer = _explainer(claude, uses)

    async def run() -> None:
        await explainer.digest(PAPER, DigestRequest(DigestStage.MAP))
        await explainer.prerequisites(PAPER, PrereqRequest(Level.GRAD))
        await explainer.structured_summary(PAPER, SummaryRequest(Level.GRAD))
        await explainer.chat(PAPER, ChatRequest("q", Level.GRAD))
        await explainer.chat(PAPER, ChatRequest("q", Level.GRAD, hard=True))
        await explainer.explain(PAPER, ExplainRequest(Target.PAPER, Level.GRAD))

    asyncio.run(run())
    assert [(use.task, use.model) for use in uses] == [
        (Task.NOTES, HAIKU),
        (Task.GUIDE, SONNET),
        (Task.SUMMARY, SONNET),
        (Task.QUESTION, SONNET),
        (Task.QUESTION, OPUS),
        (Task.EXPLAIN, SONNET),
    ]
    assert {use.paper_id for use in uses} == {"p1"}
    ttls = [call["system"][1]["cache_control"]["ttl"] for call in claude.calls]
    assert ttls == ["5m", "1h", "1h", "1h", "5m", "1h"]
    # Haiku has no server-side fallback; the others keep theirs.
    assert ["fallbacks" in call for call in claude.calls] == [False, True, True, True, True, True]


def test_the_guide_does_not_wait_for_notes_written_by_another_model() -> None:
    async def run() -> None:
        claude, started = FakeClaude(), asyncio.Event()
        claude.begin = asyncio.Event()
        request = DigestRequest(DigestStage.MAP, on_start=started.set)
        notes = asyncio.create_task(_explainer(claude).digest(PAPER, request))
        await asyncio.wait_for(started.wait(), 1)
        claude.begin.set()
        await notes

    asyncio.run(run())


def test_notes_the_small_model_declines_are_written_by_the_reader_model() -> None:
    claude = FakeClaude()
    claude.stops = ["refusal"]
    notes = asyncio.run(_explainer(claude).digest(PAPER, DigestRequest(DigestStage.MAP)))
    assert notes == "A" and [c["model"] for c in claude.calls] == [HAIKU, SONNET]


def _drafting(claude: FakeClaude) -> AnthropicExplainer:
    return AnthropicExplainer(
        claude,  # type: ignore[arg-type]
        model=OPUS,
        reader_model=SONNET,
        notes_model=HAIKU,
        draft_model=HAIKU,
        effort="high",
        max_tokens=16000,
    )


def test_first_drafts_go_to_the_draft_model_and_deeper_ones_to_the_reader_model() -> None:
    async def run() -> None:
        claude = FakeClaude()
        explainer = _drafting(claude)
        assert (await explainer.structured_summary(PAPER, SummaryRequest(Level.GRAD))).first_draft
        assert (await explainer.prerequisites(PAPER, PrereqRequest(Level.GRAD))).first_draft
        deeper = SummaryRequest(Level.GRAD, deeper=True)
        assert not (await explainer.structured_summary(PAPER, deeper)).first_draft
        await explainer.chat(PAPER, ChatRequest("q", Level.GRAD))
        assert [c["model"] for c in claude.calls] == [HAIKU, HAIKU, SONNET, SONNET]
        # The cheap copy is kept for minutes and is the same as the notes', the other for an hour.
        ttls = [c["system"][1]["cache_control"]["ttl"] for c in claude.calls]
        assert ttls == ["5m", "5m", "1h", "1h"]
        assert [c["output_config"]["effort"] for c in claude.calls] == ["medium"] * 2 + ["high"] * 2

    asyncio.run(run())


def test_a_draft_the_small_model_declines_is_written_by_the_reader_model() -> None:
    claude = FakeClaude()
    claude.stops = ["refusal"]
    draft = asyncio.run(_drafting(claude).prerequisites(PAPER, PrereqRequest(Level.GRAD)))
    assert not draft.first_draft
    assert [c["model"] for c in claude.calls] == [HAIKU, SONNET]
    # The small model's extra instructions are for it alone.
    small, usual = (c["messages"][0]["content"] for c in claude.calls)
    assert usual == prerequisites_instruction(PrereqRequest(Level.GRAD))
    assert small.startswith(usual) and len(small) > len(usual)


def test_without_a_draft_model_the_reader_model_writes_everything(tmp_path: Path) -> None:
    def models(**env: Any) -> HostedModels:
        return HostedModels(Settings(anthropic_api_key="k", storage_dir=tmp_path, **env))

    for blank in ({}, {"anthropic_draft_model": " "}):
        explainer = models(**blank).explainer()
        assert isinstance(explainer, AnthropicExplainer) and explainer.models.draft is None
    drafting = models(anthropic_draft_model=HAIKU)
    explainer = drafting.explainer()
    assert isinstance(explainer, AnthropicExplainer) and explainer.models.draft == HAIKU
    # Another model chosen in the app for reading papers writes the first version too.
    chosen = Tuning(reader_model=OPUS, strong_model=OPUS, effort="recommended")
    explainer = drafting.save(Provider.ANTHROPIC, chosen, None)
    assert isinstance(explainer, AnthropicExplainer) and explainer.models.draft is None


def test_abstracts_are_rated_first_by_the_small_model() -> None:
    async def run() -> None:
        claude = FakeClaude()
        claude.answer = json.dumps({"ratings": []})
        explainer = AnthropicExplainer(
            claude,  # type: ignore[arg-type]
            model=OPUS,
            screen_model=HAIKU,
            effort="medium",
            max_tokens=16000,
        )
        request = ScreenRequest("q", [], [MapCandidate("T", [], 2020, "A.")])
        assert (await explainer.screen_papers(request)).first_pass
        assert not (await explainer.screen_papers(replace(request, closely=True))).first_pass
        # What the small model declines, the strongest rates at once, so it needs no second look.
        claude.stops = ["refusal"]
        assert not (await explainer.screen_papers(request)).first_pass
        assert [c["model"] for c in claude.calls] == [HAIKU, OPUS, HAIKU, OPUS]

    asyncio.run(run())


def test_an_empty_screen_model_in_env_means_the_default() -> None:
    assert Settings(anthropic_screen_model="").anthropic_screen_model == HAIKU
    assert Settings(anthropic_screen_model=OPUS).anthropic_screen_model == OPUS


def test_a_reply_that_misses_the_schema_is_asked_for_once_more() -> None:
    claude = FakeClaude()
    claude.stops = ["schema_enforcement_failed"]
    explainer = _explainer(claude)
    assert asyncio.run(explainer.chat(PAPER, ChatRequest("q", Level.GRAD))).answer == "A"
    claude.stops = ["schema_enforcement_failed"] * 2
    with pytest.raises(AIProviderError, match="wrong shape"):
        asyncio.run(explainer.chat(PAPER, ChatRequest("q", Level.GRAD)))
    assert len(claude.calls) == 4


def test_calls_made_together_load_the_paper_once() -> None:
    async def run() -> None:
        claude = FakeClaude()
        claude.begin = asyncio.Event()
        explainer = _explainer(claude)
        other = PaperContext("p2", "Other", [], [(1, "Other page.")])
        together = [
            asyncio.create_task(explainer.prerequisites(PAPER, PrereqRequest(Level.GRAD))),
            asyncio.create_task(explainer.structured_summary(PAPER, SummaryRequest(Level.GRAD))),
            asyncio.create_task(explainer.chat(PAPER, ChatRequest("q", Level.GRAD))),
            asyncio.create_task(explainer.chat(other, ChatRequest("q", Level.GRAD))),
        ]
        await asyncio.sleep(0.01)
        assert len(claude.calls) == 2  # one for each paper; the rest wait for the cached copy
        claude.begin.set()
        await asyncio.gather(*together)
        assert len(claude.calls) == 4
        # Once it is loaded, nothing waits for anything.
        claude.begin = asyncio.Event()
        more = [
            asyncio.create_task(explainer.chat(PAPER, ChatRequest("q", Level.GRAD)))
            for _ in range(2)
        ]
        await asyncio.sleep(0.01)
        assert len(claude.calls) == 6
        claude.begin.set()
        await asyncio.gather(*more)

    asyncio.run(run())


def test_the_next_in_line_loads_the_paper_when_the_first_call_fails() -> None:
    async def run() -> None:
        claude = FakeClaude()
        answer = claude._stream

        def fail_first(**request: Any) -> Any:
            if not claude.calls:
                claude.calls.append(request)
                raise RuntimeError("lost")
            return answer(**request)

        claude.beta.messages.stream = fail_first
        explainer = _explainer(claude)
        results = await asyncio.gather(
            *(explainer.chat(PAPER, ChatRequest("q", Level.GRAD)) for _ in range(3)),
            return_exceptions=True,
        )
        assert [isinstance(r, RuntimeError) for r in results] == [True, False, False]

    asyncio.run(run())


def test_an_open_paper_is_used_again_just_before_it_is_forgotten(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = 0.0
    monkeypatch.setattr(
        hosted_explainer, "time", SimpleNamespace(monotonic=lambda: now), raising=True
    )
    claude, uses = FakeClaude(), []  # type: ignore[var-annotated]
    explainer = _explainer(claude, uses)

    async def load() -> PaperContext:
        return PAPER

    async def run() -> None:
        nonlocal now
        await explainer.keep_ready("p1", load)
        assert claude.calls == []  # never asked about: there is nothing to keep
        await explainer.chat(PAPER, ChatRequest("q", Level.GRAD))
        asked = claude.calls[0]
        for minute in range(1, 60):
            now = minute * 60.0
            await explainer.keep_ready("p1", load)
        assert len(claude.calls) == 2  # once in the hour, though asked every minute
        kept = claude.calls[1]
        # The same up to the end of the cached part, or it would not count as a use.
        assert all(kept[k] == asked[k] for k in ("model", "system", "output_config"))
        assert kept["max_tokens"] == 1 and uses[1].task is Task.KEEP_READY
        now += 7200
        await explainer.keep_ready("p1", load)
        assert len(claude.calls) == 2  # already forgotten: not loaded again on a guess

    asyncio.run(run())


def test_cost_follows_the_price_list() -> None:
    # The first read of a paper by Sonnet: 21,500 tokens kept for an hour, 2,000 written.
    first = Tokens(input=100, cache_write_1h=21_500, output=2_000)
    assert cost_usd(SONNET, first) == pytest.approx(0.0002 + 0.086 + 0.02)
    assert cost_usd(OPUS, Tokens(cache_read=1_000_000, cache_write_5m=1_000_000)) == 5.2
    # Haiku's higher price starts above 100,000 tokens of prompt, cached ones included.
    assert cost_usd(HAIKU, Tokens(cache_read=100_000)) == pytest.approx(0.001)
    assert cost_usd(HAIKU, Tokens(input=1, cache_read=100_000)) == pytest.approx(0.0050005)
    assert cost_usd("somebody-elses-model", first) is None


def test_tokens_are_split_by_cache_term_and_by_the_model_that_used_them() -> None:
    claude, uses = FakeClaude(), []  # type: ignore[var-annotated]
    claude.usage = _usage(
        input_tokens=7,
        output_tokens=3,
        cache_read_input_tokens=50,
        cache_creation_input_tokens=30,
        cache_creation=SimpleNamespace(ephemeral_1h_input_tokens=20, ephemeral_5m_input_tokens=10),
    )
    explainer = _explainer(claude, uses)
    asyncio.run(explainer.chat(PAPER, ChatRequest("q", Level.GRAD)))
    assert uses[0].tokens == Tokens(7, 10, 20, 50, 3)
    # Sonnet declined part way and Opus finished: each is paid for at its own price.
    claude.usage = _usage(
        output_tokens=9,
        iterations=[
            _usage(model=SONNET, input_tokens=1, output_tokens=4),
            _usage(model=OPUS, input_tokens=1, output_tokens=9),
        ],
    )
    asyncio.run(explainer.chat(PAPER, ChatRequest("q", Level.GRAD)))
    assert [(u.model, u.tokens.output) for u in uses[1:]] == [(SONNET, 4), (OPUS, 9)]


def _paper(client: TestClient, title: str) -> str:
    pdf = make_pdf([[title, "Some text on the page."]], title=title)
    files = {"file": ("p.pdf", pdf, "application/pdf")}
    return str(client.post("/api/v1/papers/upload", files=files).json()["id"])


def test_calls_on_a_chatgpt_plan_cost_nothing_and_are_told_apart(client: TestClient) -> None:
    first, second = _paper(client, "Paper One About Sparse"), _paper(client, "Paper Two On Dense")
    log = CostLog(client.app.state.session_factory)  # type: ignore[attr-defined]
    for paper_id, on_plan in ((first, True), (first, False), (second, True)):
        use = AIUse(Task.QUESTION, "gpt-6.2-sol", Tokens(output=10_000), paper_id, on_plan)
        client.portal.call(log.record, use)  # type: ignore[union-attr]
    found = client.get(f"/api/v1/papers/{first}/cost").json()
    assert [(t["on_plan"], t["cost_usd"]) for t in found["tasks"]] == [(False, 0.1), (True, 0.0)]
    assert (found["cost_usd"], found["unpriced_calls"]) == (0.1, 0)
    # The paper read only on the plan does not pull the average down.
    assert found["library"] == {"papers": 1, "cost_usd": 0.1}


def test_the_counter_adds_up_a_paper_and_the_library(client: TestClient) -> None:
    first, second = _paper(client, "Paper One About Sparse"), _paper(client, "Paper Two On Dense")
    log = CostLog(client.app.state.session_factory)  # type: ignore[attr-defined]

    def record(task: Task, model: str, paper_id: str | None) -> None:
        use = AIUse(task, model, Tokens(output=10_000), paper_id)
        client.portal.call(log.record, use)  # type: ignore[union-attr]

    empty = client.get(f"/api/v1/papers/{first}/cost").json()
    assert (empty["calls"], empty["cost_usd"], empty["tasks"]) == (0, 0, [])
    record(Task.GUIDE, SONNET, first)
    record(Task.QUESTION, SONNET, first)
    record(Task.QUESTION, SONNET, first)
    record(Task.QUESTION, "local-model", first)
    record(Task.NOTES, HAIKU, second)
    record(Task.REVIEW, OPUS, None)  # belongs to no paper
    found = client.get(f"/api/v1/papers/{first}/cost").json()
    assert found["cost_usd"] == pytest.approx(0.3)
    assert (found["calls"], found["unpriced_calls"]) == (4, 1)
    assert [(t["task"], t["model"], t["calls"]) for t in found["tasks"]] == [
        ("question", SONNET, 2),
        ("guide", SONNET, 1),
        ("question", "local-model", 1),
    ]
    assert found["tasks"][2]["cost_usd"] is None
    assert found["library"]["papers"] == 2
    assert found["library"]["cost_usd"] == pytest.approx(0.305)
    # Merging copies of a paper brings their costs together.
    client.patch(f"/api/v1/papers/{first}", json={"title": "Paper Two On Dense"})
    merge = {"keep_id": second, "merge_ids": [first]}
    assert client.post("/api/v1/duplicates/merge", json=merge).status_code == 200
    assert client.get(f"/api/v1/papers/{second}/cost").json()["calls"] == 5


def test_keep_ready_answers_without_fuss(client: TestClient) -> None:
    paper_id = _paper(client, "Paper One About Sparse")
    assert client.post(f"/api/v1/papers/{paper_id}/keep-ready").status_code == 204
    assert client.post("/api/v1/papers/none/keep-ready").status_code == 404


def test_earlier_turns_are_sent_short_and_the_last_ones_whole() -> None:
    long = "word " * 200
    turns = [MemoryTurn("user" if n % 2 == 0 else "assistant", "chat", long) for n in range(6)]
    turns[0] = MemoryTurn("user", "chat", "Short question?")
    read = condensed(turns)
    assert read[0].content == "Short question?"
    assert len(read[1].content) < 320 and read[1].content.endswith("word … [shortened]")
    assert [turn.content for turn in read[2:]] == [long] * 4
