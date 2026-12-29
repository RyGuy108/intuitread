"""The comparison of new ways to answer with what is on now, against a stand-in for Claude."""

import asyncio
import html
import json
import re
from collections.abc import Iterable
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from app.ai.anthropic_explainer import AnthropicExplainer
from app.ai.base import AIUse, ChatRequest, PaperContext, Task
from app.ai.hosted_explainer import needs_working_out
from app.ai.pricing import Tokens
from app.ai.savings import ACCEPTED, Saving
from app.compare_savings import (
    ARMS,
    BEFORE,
    Checked,
    Comparison,
    Kept,
    Mistake,
    Results,
    costs,
    estimate,
    shuffled,
)
from app.savings_questions import CALCULATED_PAPERS, HARD_PAPERS, NEW_PAPERS, PAPERS, TESTED
from app.savings_report import prose, report, tally
from tests.test_ai_costs import HAIKU, OPUS, SONNET, _usage

# Those that change how a question about one paper is answered.
ANSWERS = {Saving.PLAIN_TERMS, Saving.FIVE_MINUTES, Saving.AT_ONCE, Saving.COMPLETE}
FILLER = "The committee met on a quiet afternoon and wrote down what it had heard. " * 90


class Claude:
    """Answers in whatever shape is asked for, and remembers prompts as the real cache does."""

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.cached: set[str] = set()
        self.beta = SimpleNamespace(messages=SimpleNamespace(stream=self._stream))

    def _message(self, request: dict[str, Any]) -> Any:
        content = request["messages"][0]["content"]
        schema = request["output_config"]["format"]["schema"]
        fields = schema["properties"]
        reply: dict[str, Any] = {name: _empty(kind) for name, kind in fields.items()}
        if "answer" in fields:
            reply["answer"] = f"**It** <script>decays</script> at $a_1 * b$ ({len(self.calls)})."
            reply["quotes"] = ["The decay constant was 0.049 per year.", "This is not in there."]
        if "answers" in fields:
            facts = len(re.findall(r"(?m)^\d+\. ", content))
            reply["answers"] = [
                {
                    **{k: _empty(v) for k, v in fields["answers"]["items"]["properties"].items()},
                    "letter": letter,
                    **(
                        {"facts": [{"number": n + 1, "verdict": "right"} for n in range(facts)]}
                        if "facts" in fields["answers"]["items"]["properties"]
                        else {}
                    ),
                }
                for letter in re.findall(r'<answer letter="(\w)">', content)
            ]
        seen, usage = "", {"input_tokens": len(content), "output_tokens": 100}
        for block in request["system"]:
            seen += block["text"]
            if "cache_control" in block:
                known = seen in self.cached
                usage["cache_read_input_tokens" if known else "cache_creation_input_tokens"] = len(
                    seen
                )
                self.cached.add(seen)
        return SimpleNamespace(
            stop_reason="end_turn",
            model=request["model"],
            content=[SimpleNamespace(type="text", text=json.dumps(reply))],
            usage=_usage(**usage),
        )

    def _stream(self, **request: Any) -> Any:
        self.calls.append(request)
        message = self._message(request)

        class Stream:
            async def __aenter__(self) -> Any:
                return self

            async def __aexit__(self, *_: object) -> None:
                return None

            async def __aiter__(self) -> Any:
                yield SimpleNamespace(type="start")
                yield SimpleNamespace(type="text")

            current_message_snapshot = message

            async def get_final_message(self) -> Any:
                return message

        return Stream()


def _empty(kind: dict[str, Any]) -> Any:
    if "enum" in kind:
        return kind["enum"][0]
    return {"string": "", "array": [], "boolean": False, "integer": 1}[kind["type"]]


def _paper(arxiv_id: str) -> PaperContext:
    pages = [
        (1, "We study decay. " + FILLER),
        *((n, FILLER) for n in range(2, 9)),
        (9, "The decay constant was 0.049 per year. The beta and learning rate were small."),
        (10, "References\n[1] A. Turing, B. Church, 1936. On numbers.\nA Proofs\nA first step."),
        *((n, FILLER) for n in range(11, 15)),
    ]
    return PaperContext(arxiv_id, "Decay", ["Ada"], pages)


CHOSEN = [(NEW_PAPERS[0], _paper(NEW_PAPERS[0].arxiv_id))]


def compare(claude: Claude, folder: Path, limit: float = 1000.0) -> tuple[Results, Kept]:
    kept = Kept(folder, limit)

    def build(
        kind: type[AnthropicExplainer], on: Iterable[Saving], uses: list[AIUse]
    ) -> AnthropicExplainer:
        return kind(
            claude,  # type: ignore[arg-type]
            model=OPUS,
            reader_model=SONNET,
            screen_model=HAIKU,
            effort="recommended",
            max_tokens=16000,
            cache_ttl="5m",
            record=kept.recorder(uses),
            allow=kept.allow,
            savings=frozenset(on),
        )

    comparison = Comparison(build, kept, (SONNET, OPUS), lambda _: None)
    return asyncio.run(comparison.run(CHOSEN)), kept


def test_every_question_is_answered_every_way_and_graded_blind(tmp_path: Path) -> None:
    claude = Claude()
    results, kept = compare(claude, tmp_path)
    assert results.problems == []
    assert ARMS[-1].on == frozenset(ACCEPTED) & ANSWERS
    assert [asked.ask for asked in results.asked] == list(NEW_PAPERS[0].asks)
    for asked in results.asked:
        names = {arm.name for arm in ARMS}
        assert set(asked.answers) == set(asked.checked) == set(asked.followed) == names
        for answer in asked.answers.values():
            assert answer.first_word is not None
            # The quote that is not in the paper is counted, not shown.
            assert (len(answer.quotes), answer.dropped) == (1, 1)
    assert kept.spent > 0
    # The judge is told letters, and never the names of the ways.
    graded = [str(c["messages"]) for c in claude.calls if '<answer letter="A">' in str(c)]
    assert len(graded) == 2 * len(results.asked)
    assert not any(arm.name in text for text in graded for arm in ARMS)
    # Whoever judges whether answers can be followed does not get the paper.
    follow = [c for c in claude.calls if "judge whether answers can be followed" in str(c)]
    assert follow
    assert not any("0.049" in block["text"] for c in follow for block in c["system"])


def test_a_second_run_pays_for_nothing(tmp_path: Path) -> None:
    first, kept = compare(Claude(), tmp_path)
    again = Claude()
    second, later = compare(again, tmp_path)
    assert again.calls == []
    assert later.spent == pytest.approx(kept.spent)
    assert second.asked == first.asked


def test_it_stops_at_the_limit_and_goes_on_later(tmp_path: Path) -> None:
    claude = Claude()
    results, kept = compare(claude, tmp_path, limit=0.05)
    assert any("limit of $0.05" in problem for problem in results.problems)
    assert kept.spent < 0.6  # what was already on its way
    page = report(results, kept.spent, kept.limit, SONNET, OPUS)
    assert "Not finished." in page
    whole, _ = compare(claude, tmp_path)
    assert whole.problems == [] and len(whole.asked) == len(NEW_PAPERS[0].asks)


def test_the_page_shows_every_pair_and_what_went_wrong(tmp_path: Path) -> None:
    results, kept = compare(Claude(), tmp_path)
    first = results.asked[0].checked[BEFORE.name]
    first.facts[0].verdict = "missing"
    first.mistakes.append(Mistake(claim="a <b>", truth="not a", kind="maths"))
    page = report(results, kept.spent, kept.limit, SONNET, OPUS)
    assert "<script>decays" not in page
    assert "&lt;script&gt;decays" in page
    assert "The same 4 questions" in page
    assert "<b>Mistake</b> a &lt;b&gt; <i>In truth:</i> not a" in page
    assert f"<b>Left out or wrong</b> {html.escape(results.asked[0].ask.facts[0])}" in page
    shown = re.findall(r'data-from="([^"]+)"', page)
    assert len(shown) == 2 * (len(ARMS) - 1) * len(results.asked)
    assert all(page.count(f'<template id="{key}">') == 1 for key in shown)
    assert page.count('data-differs="1"') == len(ARMS) - 1


def test_no_way_is_timed_while_it_loads_the_paper(tmp_path: Path) -> None:
    results, _ = compare(Claude(), tmp_path)
    for asked in results.asked:
        assert all(answer.first > answer.later > 0 for answer in asked.answers.values())


def test_what_an_answer_costs_with_the_paper_loaded_and_at_hand() -> None:
    use = AIUse(Task.QUESTION, SONNET, Tokens(cache_write_5m=1_000_000))
    assert costs([use]) == pytest.approx((2.5, 0.1))
    # A second call of the same answer reads the copy that the first one loaded.
    assert costs([use, use]) == pytest.approx((2.6, 0.2))


def test_a_fact_the_judge_skips_counts_as_missing(tmp_path: Path) -> None:
    results, _ = compare(Claude(), tmp_path)
    asked = results.asked[0]
    asked.checked[BEFORE.name] = Checked(letter="A", facts=[], mistakes=[])
    assert tally([asked], BEFORE.name).right == 0
    assert tally([asked], BEFORE.name).facts == len(asked.ask.facts)


def test_letters_are_shuffled_the_same_way_each_time(tmp_path: Path) -> None:
    results, _ = compare(Claude(), tmp_path)
    orders = [list(shuffled(results.asked[0].answers, str(n))[0]) for n in range(20)]
    assert orders == [list(shuffled(results.asked[0].answers, str(n))[0]) for n in range(20)]
    assert len({tuple(order) for order in orders}) == 2


def test_formulas_survive_the_formatting() -> None:
    shown = prose("Then **so**:\n$$\n- x_1 * y_2 < 3\n$$\n1. one\n2. two\n\n| a | b |\n|---|---|")
    assert "$$\n- x_1 * y_2 &lt; 3\n$$" in shown
    assert "<strong>so</strong>" in shown
    assert "<ol><li>one</li><li>two</li></ol>" in shown
    assert "<table><tr><td>a</td><td>b</td></tr></table>" in shown


def test_the_questions_are_varied_and_have_facts() -> None:
    every = (*PAPERS, *NEW_PAPERS, *HARD_PAPERS)
    assert len({paper.arxiv_id for paper in every}) == len(every) == 21
    # The first four are papers of the last test, with new questions.
    known = {paper.arxiv_id for paper in every}
    assert [paper.arxiv_id in known for paper in TESTED] == [True] * 4 + [False] * 3
    every = (*every, *CALCULATED_PAPERS)
    assert len({paper.subject for paper in PAPERS}) == len(PAPERS)
    asks = [ask for paper in every for ask in paper.asks]
    assert len({ask.question for ask in asks}) == len(asks) == 98
    assert all(len(ask.facts) >= 3 for ask in asks)


def test_the_new_questions_need_no_calculation() -> None:
    asks = [ask for paper in (*NEW_PAPERS, *HARD_PAPERS) for ask in paper.asks]
    assert not any(needs_working_out(ChatRequest(ask.question, ask.level)) for ask in asks)
    assert {ask.level for ask in asks} == set(type(asks[0].level))


def test_calculations_are_told_from_the_other_questions() -> None:
    asks = [ask for paper in CALCULATED_PAPERS for ask in paper.asks]
    others = [a for a in asks if not needs_working_out(ChatRequest(a.question, a.level))]
    assert (len(asks), len(others)) == (13, 3)


def test_the_estimate_grows_with_the_work() -> None:
    small, large = (estimate(CHOSEN * n, SONNET, OPUS) for n in (1, 2))
    assert 0 < small < large


def test_calculations_are_also_counted_apart(tmp_path: Path) -> None:
    results, kept = compare(Claude(), tmp_path)
    assert "Calculations and" not in report(results, kept.spent, kept.limit, SONNET, OPUS)
    results.asked[0].ask = CALCULATED_PAPERS[0].asks[0]
    page = report(results, kept.spent, kept.limit, SONNET, OPUS)
    assert page.index("Calculations and derivations") < page.index("The other questions")
    assert "The same 1 questions" in page and "The same 3 questions" in page
