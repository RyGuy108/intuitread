"""The comparison of first drafts, with stand-ins for every model."""

import asyncio
import json
from types import SimpleNamespace
from typing import Any

import pytest

from app.ai.anthropic_explainer import AnthropicExplainer
from app.ai.base import AIUse, PaperContext
from app.compare_drafts import SOURCES, Judge, Row, compare, estimate, report, verdict

OPUS, SONNET, HAIKU = "claude-opus-5-5", "claude-sonnet-5-6", "claude-haiku-5-5"
PAPER = PaperContext("p", "A Paper", [], [(1, "It reaches 28.4 BLEU. See Layer Normalization.")])
SECTIONS = ("problem", "method", "results", "limitations")
QUOTE = "It reaches 28.4 BLEU."


def _written(quote: str = QUOTE, sections: tuple[str, ...] = SECTIONS) -> str:
    points = [
        {"section": s, "text": f"Gets 28.4, not 99.9 ({s}).", "quotes": [quote]} for s in sections
    ]
    papers = [{"title": t, "reason": "R"} for t in ("Layer Normalization", "Another Paper")]
    return json.dumps({"answer": "Overview.", "points": points, "papers": papers})


def _judged(better: str = "same", margin: str = "none", mistakes_in: str = "") -> str:
    mistake = [{"claim": "Wrong claim.", "paper_says": "Right."}]
    one = {
        "a_mistakes": mistake if mistakes_in == "A" else [],
        "b_mistakes": mistake if mistakes_in == "B" else [],
        "a_missing": [],
        "b_missing": [],
        "why": "Because.",
        "better": better,
        "margin": margin,
    }
    return json.dumps({"summary": one, "guide": one})


class Claude:
    def __init__(self, cheap: str, judged: list[str], cheap_stop: str = "end_turn") -> None:
        self.calls: list[dict[str, Any]] = []
        self._cheap, self._judged, self._stop = cheap, judged, cheap_stop
        self.beta = SimpleNamespace(messages=SimpleNamespace(stream=self._stream))

    def _stream(self, **request: Any) -> Any:
        self.calls.append(request)
        model = request["model"]
        text = {HAIKU: self._cheap, SONNET: _written()}.get(model) or self._judged.pop(0)
        usage = SimpleNamespace(
            input_tokens=0,
            cache_creation_input_tokens=0,
            cache_creation=None,
            cache_read_input_tokens=0,
            output_tokens=1000,
            iterations=None,
        )
        reply = SimpleNamespace(
            stop_reason=self._stop if model == HAIKU else "end_turn",
            stop_details=None,
            model=model,
            content=[SimpleNamespace(type="text", text=text)],
            usage=usage,
        )

        class Stream:
            async def __aenter__(self) -> Any:
                return self

            async def __aexit__(self, *_: object) -> None:
                return None

            async def __aiter__(self) -> Any:
                yield SimpleNamespace(type="message_start")

            async def get_final_message(self) -> Any:
                return reply

        return Stream()


def _run(claude: Claude, papers: int = 2) -> list[Row]:
    def record(uses: list[AIUse]) -> Any:
        async def keep(use: AIUse) -> None:
            uses.append(use)

        return keep

    def build(uses: list[AIUse]) -> AnthropicExplainer:
        return AnthropicExplainer(
            claude,  # type: ignore[arg-type]
            model=OPUS,
            reader_model=SONNET,
            draft_model=HAIKU,
            effort="recommended",
            max_tokens=16000,
            record=record(uses),
        )

    def judge(uses: list[AIUse]) -> Judge:
        return Judge(
            claude,  # type: ignore[arg-type]
            model=OPUS,
            effort="recommended",
            max_tokens=16000,
            record=record(uses),
        )

    chosen = [(source, PAPER) for source in SOURCES[:papers]]
    return asyncio.run(compare(chosen, build, judge, lambda _: None))


def _report(rows: list[Row]) -> str:
    return report(rows, HAIKU, SONNET, OPUS)


def test_equally_good_drafts_hold_up_and_the_report_shows_both() -> None:
    rows = _run(Claude(_written(), [_judged()] * 6), 6)
    text = _report(rows)
    assert verdict(rows).held_up and "**Haiku 5.5 held up** (6 compared)." in text
    assert "FAIL" not in text
    assert "#### Guide by Haiku 5.5" in text and "#### Guide by Sonnet 5.6" in text
    assert "Numbers that are not in the paper: 99.9" in text
    assert "1 of its 2 papers are named in this paper" in text
    # 1,000 tokens written in each call: two by Haiku and two by Sonnet a paper, one by the judge.
    assert "cost $0.0010 a paper with Haiku 5.5 and $0.0200 with Sonnet 5.6" in text
    assert "This run cost $0.25, $0.12 of it for the judge (Opus 5.5)" in text


def test_a_draft_that_is_clearly_worse_on_most_papers_does_not_hold_up() -> None:
    # The cheaper model is A in every other paper.
    judged = [_judged("B" if n % 2 == 0 else "A", "clear") for n in range(6)]
    rows = _run(Claude(_written(), judged), 6)
    assert verdict(rows).held_up is False
    assert "**Haiku 5.5 did not hold up** (6 compared)." in _report(rows)


def test_the_judge_is_not_told_who_wrote_what() -> None:
    claude = Claude(_written(), [_judged()])
    _run(claude, papers=1)
    asked = json.dumps(next(c for c in claude.calls if c["model"] == OPUS)["messages"])
    system = json.dumps(next(c for c in claude.calls if c["model"] == OPUS)["system"])
    for name in ("haiku", "sonnet", "cheap"):
        assert name not in (asked + system).lower()


@pytest.mark.parametrize("papers", [1, 2])
def test_mistakes_are_counted_against_whoever_made_them(papers: int) -> None:
    # The cheaper model is A in the first paper and B in the second.
    judged = [_judged("B", "clear", "A"), _judged("A", "clear", "B")][:papers]
    rows = _run(Claude(_written(), judged), papers)
    assert [len(r.mistakes("summary", cheap=True)) for r in rows] == [1] * papers
    assert not any(r.mistakes("guide", cheap=False) for r in rows)
    assert all(r.preferred("guide") == "Sonnet 5.6 (clear)" for r in rows)
    assert verdict(rows).held_up is None
    # In a small run, not one is let off.
    assert sum(not passed for _, passed in verdict(rows).rules) == 3
    assert "**Too few papers to decide whether Haiku 5.5 holds up**" in _report(rows)
    assert "- MISTAKE: Wrong claim. The paper: Right." in _report(rows)


def test_uncited_points_and_empty_sections_fail() -> None:
    made_up = _run(Claude(_written("Not a sentence of the paper."), [_judged()]), 1)
    failed = [rule for rule, passed in verdict(made_up).rules if not passed]
    assert any("100% of its points had no quote" in rule for rule in failed)
    short = _run(Claude(_written(sections=SECTIONS[:3]), [_judged()]), 1)
    failed = [rule for rule, passed in verdict(short).rules if not passed]
    assert failed == ["it left 1 sections empty that the other filled (none allowed)"]


def test_a_paper_the_cheaper_model_declines_counts_against_it_and_is_not_judged() -> None:
    claude = Claude("{}", [], cheap_stop="refusal")
    rows = _run(claude, 1)
    assert rows[0].cheap.declined == ["summary", "guide"] and rows[0].judged is None
    assert not verdict(rows).held_up
    assert "It declined, so this is Sonnet 5.6's." in _report(rows)
    assert OPUS not in [c["model"] for c in claude.calls]


def test_a_failed_judge_does_not_lose_the_report() -> None:
    rows = _run(Claude(_written(), ["not json"]), 1)
    assert not verdict(rows).held_up
    assert "The judge failed: Claude returned an answer in the wrong shape" in _report(rows)


def test_the_estimate_grows_with_the_papers() -> None:
    one = estimate([PAPER], HAIKU, SONNET, OPUS)
    assert 0 < one < estimate([PAPER, PAPER], HAIKU, SONNET, OPUS)
