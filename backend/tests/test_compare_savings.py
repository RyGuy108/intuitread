"""The comparison of each saving with today's answers, against a stand-in for Claude."""

import asyncio
import html
import json
import re
from collections.abc import Iterable
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from app.ai.anthropic_explainer import AnthropicExplainer
from app.ai.base import AIUse, MapCandidate, PaperContext, Task
from app.ai.pricing import Tokens
from app.ai.savings import ACCEPTED, Saving
from app.compare_savings import (
    AFTER_BREAK_BEFORE,
    AGAIN,
    AGAIN_LATER,
    CLEARER,
    DRAFT_RUNS,
    HARD_NEW,
    HARD_TODAY,
    NOW,
    ON_NOW,
    PLAIN_AGAIN,
    PROVED,
    REASONED,
    TIMED,
    TIMED_LAST,
    TIMED_LATER,
    TODAY,
    TODAY_LATER,
    TOGETHER,
    UNSEEN,
    VISIT,
    Answer,
    Checked,
    Comparison,
    Kept,
    Mistake,
    Results,
    claims_request,
    costs,
    estimate,
    fresh_asks,
    picked_costs,
    quicker_asks,
    shuffled,
    timed_asks,
    visit_cost,
)
from app.savings_questions import DRAFT, LISTS, NEW_PAPERS, PAPERS
from app.savings_report import Tally, prose, report, tally, worse_in
from tests.test_ai_costs import HAIKU, OPUS, SONNET, _usage

# Those that change how a question about one paper is answered.
ANSWERS = {Saving.PLAIN_TERMS, Saving.FIVE_MINUTES, Saving.AT_ONCE}
FILLER = "The committee met on a quiet afternoon and wrote down what it had heard. " * 90


class Claude:
    """Answers in whatever shape is asked for, and remembers prompts as the real cache does."""

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.cached: set[str] = set()
        self.batch: dict[str, Any] = {}
        batches = SimpleNamespace(create=self._create, retrieve=self._look, results=self._results)
        self.beta = SimpleNamespace(messages=SimpleNamespace(stream=self._stream, batches=batches))

    def _message(self, request: dict[str, Any]) -> Any:
        content = request["messages"][0]["content"]
        schema = request["output_config"]["format"]["schema"]
        fields = schema["properties"]
        reply: dict[str, Any] = {name: _empty(kind) for name, kind in fields.items()}
        if "answer" in fields:
            reply["answer"] = f"**It** <script>decays</script> at $a_1 * b$ ({len(self.calls)})."
            if "<doubts>" in str(request["messages"]):
                was, now = "<script>decays</script>", "falls"
                reply["answer"] = f"<fix><was>{was}</was><now>{now}</now></fix>"
            reply["quotes"] = ["The decay constant was 0.049 per year.", "This is not in there."]
        if "claims" in fields and "doubt" in str(schema):
            reply["claims"] = [{"words": "decays", "paper": "", "doubt": "It falls."}]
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

    async def _create(self, *, requests: list[Any], betas: list[str]) -> Any:
        self.batch = requests[0]["params"]
        self.calls.append(self.batch)
        return SimpleNamespace(id="batch")

    async def _look(self, _: str) -> Any:
        return SimpleNamespace(processing_status="ended")

    async def _results(self, _: str) -> Any:
        message = self._message(self.batch)

        async def results() -> Any:
            yield SimpleNamespace(result=SimpleNamespace(type="succeeded", message=message))

        return results()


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


RECORDS = [MapCandidate(f"Novel {n}", ["Ada"], 2020, "Arcs of novels.") for n in range(1, 21)]
CHOSEN = [(PAPERS[0], _paper(PAPERS[0].arxiv_id))]
NEW = [(NEW_PAPERS[0], _paper(NEW_PAPERS[0].arxiv_id))]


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

    async def no_wait(_: float) -> None:
        return None

    comparison = Comparison(build, kept, (SONNET, OPUS), lambda _: None, sleep=no_wait)
    return asyncio.run(comparison.run(CHOSEN, [(LISTS[0], RECORDS)], NEW)), kept


def test_every_question_is_answered_every_way_and_graded_blind(tmp_path: Path) -> None:
    claude = Claude()
    results, kept = compare(claude, tmp_path)
    assert results.problems == []
    hard, *_ = results.asked
    assert hard.ask.hard
    alone = {"short-answers", "sentence-numbers", "short-rules", "appendix"}
    later = {"after-break", "plain-terms", "plain-short", TODAY_LATER, AGAIN_LATER}
    everyday = {TODAY.name, AGAIN.name, TOGETHER.name, *alone, *later}
    timed = {arm.name for arm in (*TIMED, *TIMED_LATER, *TIMED_LAST)} | {PLAIN_AGAIN}
    assert set(hard.answers) == {*everyday, *timed, HARD_TODAY.name, HARD_NEW.name}
    assert set(hard.checked) == set(hard.followed) == set(hard.answers)
    assert set(results.asked[1].answers) == everyday | timed
    assert set(results.asked[2].answers) == everyday  # timing two questions a paper is enough
    assert all(
        (hard.answers[name].first_word is not None) == (name in timed) for name in hard.answers
    )
    # The quote that is not in the paper is counted, not shown.
    assert (len(hard.answers["today"].quotes), hard.answers["today"].dropped) == (1, 1)
    assert set(results.lists[0].answers) == {"today", "again", "list-chat"}
    assert len(results.versus) == 3
    assert [len(run.verdicts) for run in results.draft_new] == [2] * DRAFT_RUNS
    assert results.night and results.night.cost == pytest.approx(results.night.day_cost / 2)
    assert kept.spent > 0
    # The judge is told letters, and never the names of the ways.
    graded = [str(c["messages"]) for c in claude.calls if '<answer letter="A">' in str(c)]
    assert graded
    assert not any(name in text for text in graded for name in ("short-rules", "again\\n"))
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
    assert second.asked[0].answers == first.asked[0].answers
    assert second.asked[0].checked == first.asked[0].checked


def test_what_an_earlier_version_paid_for_is_used_again(tmp_path: Path) -> None:
    """Runs before the later ways had the first "after a break", and graded it with the rest."""
    first, _ = compare(Claude(), tmp_path)
    kept = Kept(tmp_path, 1000.0)
    old = Answer(text="The answer of before.")
    for asked in first.asked:
        about = [SONNET, OPUS, AFTER_BREAK_BEFORE.key, CHOSEN[0][0].arxiv_id]
        about += [asked.ask.question, asked.ask.level]
        kept._path("answer", about).write_text(old.model_dump_json(), encoding="utf-8")
    claude = Claude()
    once, _ = compare(claude, tmp_path)
    # The judge sees it once, with the answers it was graded with.
    assert len(claude.calls) == 2 * len(first.asked)
    assert all("The answer of before." in str(call["messages"]) for call in claude.calls)
    assert all(a.answers["after-break"].text != old.text for a in once.asked)
    again = Claude()
    compare(again, tmp_path)
    assert again.calls == []


def test_it_stops_at_the_limit_and_goes_on_later(tmp_path: Path) -> None:
    claude = Claude()
    results, kept = compare(claude, tmp_path, limit=0.05)
    assert any("limit of $0.05" in problem for problem in results.problems)
    assert kept.spent < 0.6  # what was already on its way
    page = report(results, kept.spent, kept.limit, SONNET, OPUS)
    assert "Not finished." in page
    done = len(claude.calls)
    whole, _ = compare(claude, tmp_path)
    assert whole.problems == []
    fresh = Claude()
    compare(fresh, tmp_path / "other")
    assert len(claude.calls) == len(fresh.calls) > done


def test_the_page_shows_every_pair_and_escapes_what_was_written(tmp_path: Path) -> None:
    results, kept = compare(Claude(), tmp_path)
    page = report(results, kept.spent, kept.limit, SONNET, OPUS)
    assert "<script>decays" not in page
    assert "&lt;script&gt;decays" in page
    for number in (
        1,
        2,
        3,
        4,
        5,
        6,
        8,
        9,
        11,
        15,
        16,
        17,
        18,
        22,
        28,
        29,
        30,
        31,
        32,
        33,
        34,
        35,
        36,
    ):
        assert f"<b>{number}. " in page
    for place in re.findall(r'data-from="([^"]+)"', page):
        assert f'<template id="{place}">' in page
    for place in re.findall(r'href="#([^"]+)"', page):
        assert f'id="{place}"' in page
    assert report(Results(), 0.0, 25.0, SONNET, OPUS)


def test_the_page_says_how_quick_answers_are(tmp_path: Path) -> None:
    results, kept = compare(Claude(), tmp_path)
    for asked in results.asked[:2]:
        times = (15.0, 19.0, 14.0, 8.0, 9.0, 15.0, 13.0, 7.5, 6.0, 5.0, 20.0, 9.0, 8.0)
        for arm, seconds in zip((*TIMED, *TIMED_LATER, *TIMED_LAST), times, strict=True):
            asked.answers[arm.name].seconds, asked.answers[arm.name].first_word = seconds, 5.0
    page = report(results, kept.spent, kept.limit, SONNET, OPUS)
    speed = page.split('id="speed"')[1].split("</section>")[0]
    assert "The same 2 questions" in speed
    for title, seconds in (("Without clearer", "15.0"), ("28, ", "19.0"), ("29, ", "14.0")):
        assert re.search(rf"<td>{title}[^/]*</td><td>5.0 s</td><td>{seconds} s[ <]", speed)
    assert "<td>7.5 s (50% less)</td>" in speed  # beside the one asked at the same moment
    assert "Draft check, all on the reading model" in speed
    assert f"{DRAFT_RUNS} times over" in page


def test_the_check_of_an_answer_is_tried_on_answers_that_are_there(tmp_path: Path) -> None:
    results, kept = compare(Claude(), tmp_path)
    ask = results.asked[0].ask
    before = results.asked[0].answers[NOW.name].text
    proof = results.proofs[ask.question, NOW.name]
    assert proof.doubts == ["decays: It falls."]
    assert proof.text == before.replace("<script>decays</script>", "falls") != before
    timed = {asked.ask.question for asked in results.asked[:2]}
    assert {key for key in results.settled if key[0] in timed} == {
        (question, arm.name) for question in timed for arm in PROVED
    }
    results.settled[ask.question, NOW.name].spoiled = ["Now <b>wrong</b>."]
    page = report(results, kept.spent, kept.limit, SONNET, OPUS)
    table = page.split('id="answer-check"')[1].split("</section>")[0]
    assert "Now &lt;b&gt;wrong&lt;/b&gt;." in table
    # Going on from there pays for nothing again.
    again = Claude()
    compare(again, tmp_path)
    assert again.calls == []


def test_33_with_the_papers_reasons_is_held_against_today(tmp_path: Path) -> None:
    results, kept = compare(Claude(), tmp_path)
    test = PAPERS[0]
    fresh = fresh_asks(test)
    assert [asked.ask for asked in results.fresh] == fresh == [test.asks[2], *test.more]
    # The derivation and the worked example are answered as before.
    assert [asked.ask for asked in results.again] == quicker_asks(test) == fresh
    for asked in results.again:
        assert set(asked.answers) == set(asked.checked) == {NOW.name, REASONED.name}
        assert "falls" in results.proofs[asked.ask.question, REASONED.name].text
    first, second, _ = results.again
    for asked in (first, second):
        asked.checked[REASONED.name].mistakes = [Mistake(claim="<b>A</b>", truth="B", kind="other")]
    results.settled[first.ask.question, REASONED.name].fixed = [1]
    page = report(results, kept.spent, kept.limit, SONNET, OPUS)
    section = page.split('id="reasons"')[1].split("</section>")[0]
    assert "The same 3 questions" in section
    assert "Mistakes: 0 now, 2 with 33, 1 with 33 after the check (34)." in section
    assert "&lt;b&gt;A" in section


def test_whole_visits_are_held_against_the_answers_that_are_there(tmp_path: Path) -> None:
    results, kept = compare(Claude(), tmp_path)
    test = PAPERS[0]
    assert [a.ask for a in results.visits] == [*timed_asks(test), *fresh_asks(test)]
    for asked in results.visits:
        quicker = asked.ask in quicker_asks(test)
        names = {NOW.name, VISIT.name} | ({REASONED.name} if quicker else set())
        assert set(asked.answers) == set(asked.checked) == names
        assert asked.answers[VISIT.name].first > 0
    there = {a.ask.question: a.answers[NOW.name] for a in results.again}
    for asked in results.visits:
        if asked.ask.question in there:
            assert asked.answers[NOW.name] == there[asked.ask.question]
    page = report(results, kept.spent, kept.limit, SONNET, OPUS)
    section = page.split('id="visits"')[1].split("</section>")[0]
    assert "with 35. The goal is $0.13." in section and "3 without a calculation: 35" in section


def test_answers_that_keep_to_the_point_are_held_against_what_is_on(tmp_path: Path) -> None:
    results, kept = compare(Claude(), tmp_path)
    test = PAPERS[0]
    assert ON_NOW.on == frozenset(ACCEPTED) & ANSWERS
    assert [a.ask for a in results.clearer] == [*timed_asks(test), *fresh_asks(test)]
    for asked in results.clearer:
        assert set(asked.answers) == set(asked.checked) == {arm.name for arm in CLEARER}
        assert all(answer.first_word is not None for answer in asked.answers.values())
    first = results.clearer[0]
    first.checked[ON_NOW.name].facts[0].verdict = "missing"
    page = report(results, kept.spent, kept.limit, SONNET, OPUS)
    section = page.split('id="clearer"')[1].split("</section>")[0]
    assert "The same 5 questions" in section and "36, with a short list first" in section
    assert f"<b>Left out or wrong</b> {html.escape(first.ask.facts[0])[:20]}" in section


def test_the_last_check_is_on_questions_that_came_after(tmp_path: Path) -> None:
    results, kept = compare(Claude(), tmp_path)
    assert [a.ask for a in results.unseen] == list(NEW_PAPERS[0].asks)
    for asked in results.unseen:
        assert set(asked.answers) == set(asked.checked) == {arm.name for arm in UNSEEN}
    # Nothing else is asked about them.
    others = (*results.asked, *results.fresh, *results.again, *results.visits, *results.clearer)
    assert not any(asked.title == NEW_PAPERS[0].title for asked in others)
    page = report(results, kept.spent, kept.limit, SONNET, OPUS)
    section = page.split('id="unseen"')[1].split("</section></div>")[0]
    assert "The same 4 questions" in section and "36, to the point" in section
    for key in re.findall(r'data-from="([^"]+)"', section):
        assert f'<template id="{key}">' in page


def test_the_new_questions_are_ones_that_36_changes() -> None:
    asks = [ask for paper in NEW_PAPERS for ask in paper.asks]
    assert len(asks) == 20 == sum(len(quicker_asks(paper)) for paper in NEW_PAPERS)
    assert not {p.arxiv_id for p in NEW_PAPERS} & {p.arxiv_id for p in PAPERS}
    assert {ask.level for ask in asks} == set(type(asks[0].level))
    assert all(len(ask.facts) >= 4 for ask in asks)


def test_the_small_models_copy_in_a_visit_is_priced_for_an_hour() -> None:
    use = AIUse(Task.QUESTION, HAIKU, Tokens(cache_write_5m=50_000))
    assert visit_cost([use]) == pytest.approx(50_000 * 0.20e-6)


def test_the_timed_answers_find_the_paper_at_hand(tmp_path: Path) -> None:
    """Whatever ran before them, none of them is timed while it loads the paper."""
    compare(Claude(), tmp_path)
    for asked in PAPERS[0].asks:
        for arm in (*TIMED, *TIMED_LATER, *TIMED_LAST):
            Kept(tmp_path, 1.0)._path(
                "answer",
                [SONNET, OPUS, arm.key, PAPERS[0].arxiv_id, asked.question, asked.level],
            ).unlink(missing_ok=True)
    claude = Claude()  # its cache is empty
    compare(claude, tmp_path)
    asked_first = str(claude.calls[0]["messages"])
    assert "What is this about, in one line?" in asked_first
    # Copies, answers and gradings; then each of six answers checked and settled, and judged.
    answered = 2 * (2 + 5 + 2) + 2 * (3 + 5 + 2) + 2 * (1 + 3 + 2)
    # The third question lost its two answers as well: a copy, both again, gradings, their checks,
    # and the grading beside the later way.
    third = 1 + 2 + 2 + (2 * 2 + 1) + 2
    # Each question of the visit is graded beside the new answers.
    visit = 2 * 3
    assert len(claude.calls) == answered + 2 * (6 + 6 + 1) + third + visit


def test_what_an_answer_costs_with_the_paper_loaded_and_at_hand() -> None:
    use = AIUse(Task.QUESTION, SONNET, Tokens(cache_write_5m=1_000_000))
    assert costs([use]) == pytest.approx((4.0, 0.1))
    assert costs([use], hour=False) == pytest.approx((2.5, 0.1))
    # A second call of the same answer reads the copy that the first one loaded.
    assert costs([use, use]) == pytest.approx((4.1, 0.2))
    passages = replace(use, tokens=Tokens(input=1_000_000))
    assert costs([passages]) == pytest.approx((2.0, 2.0))


def test_what_an_answer_from_picked_passages_costs() -> None:
    small = AIUse(Task.QUESTION, HAIKU, Tokens(cache_read=50_000, output=100))
    rules = AIUse(Task.QUESTION, SONNET, Tokens(cache_read=3_000, input=5_000, output=500))
    first, later = picked_costs([small, rules], SONNET)
    # The first question of a visit loads both copies, whatever was at hand when it was timed.
    assert first == pytest.approx(0.01 + 0.00005 + 0.0075 + 0.01 + 0.005)
    assert later == pytest.approx(50_000 * 0.01e-6 + 0.00005 + 0.0003 + 0.01 + 0.005)
    # A question the passages did not do for pays for the whole paper, first or not.
    whole = replace(rules, tokens=Tokens(cache_write_5m=20_000))
    assert picked_costs([small, rules, whole], SONNET)[1] == pytest.approx(later + 0.05)


def test_a_saving_is_flagged_only_when_it_is_worse_than_todays_own_differences() -> None:
    today = Tally(10, facts=40, right=36, mistakes=2, judged=10, undergraduate=9, high_schooler=5)
    again = replace(today, right=32, mistakes=4)
    assert worse_in(replace(today, right=31, mistakes=5), [today, again]) == []
    assert worse_in(replace(today, right=28), [today, again]) == ["fewer facts right"]
    assert worse_in(replace(today, mistakes=6), [today, again]) == ["more mistakes"]
    assert worse_in(replace(today, undergraduate=7), [today, again]) == [
        "harder for an undergraduate"
    ]


def test_a_fact_the_judge_skips_counts_as_missing(tmp_path: Path) -> None:
    results, _ = compare(Claude(), tmp_path)
    asked = results.asked[0]
    asked.checked["today"] = Checked(letter="A", facts=[], mistakes=[])
    assert tally([asked], "today").right == 0
    assert tally([asked], "today").facts == len(asked.ask.facts)


def test_letters_are_shuffled_the_same_way_each_time(tmp_path: Path) -> None:
    results, _ = compare(Claude(), tmp_path)
    orders = [list(shuffled(results.asked[0].answers, seed)[0]) for seed in ("a", "a", "b")]
    assert orders[0] == orders[1] != orders[2]


def test_formulas_survive_the_formatting() -> None:
    shown = prose("Then **so**:\n$$\n- x_1 * y_2 < 3\n$$\n1. one\n2. two\n\n| a | b |\n|---|---|")
    assert "$$\n- x_1 * y_2 &lt; 3\n$$" in shown
    assert "<strong>so</strong>" in shown
    assert "<ol><li>one</li><li>two</li></ol>" in shown
    assert "<table><tr><td>a</td><td>b</td></tr></table>" in shown


def test_the_questions_are_varied_and_have_facts() -> None:
    asks = [ask for paper in PAPERS for ask in paper.asks]
    assert len({paper.subject for paper in PAPERS}) == len(PAPERS) == 11
    assert all(len(paper.asks) == 3 for paper in PAPERS)
    # With the 22 that were timed before, fifty.
    assert sum(len(fresh_asks(paper)) for paper in PAPERS) == 28
    assert sum(len(quicker_asks(paper)) for paper in PAPERS) == 39
    assert all(sum(ask.hard for ask in paper.asks) == 1 for paper in PAPERS)
    assert {ask.level for ask in asks} == set(type(asks[0].level))
    assert all(len(ask.facts) >= 3 for ask in asks)
    assert {line.arxiv_id for line in DRAFT} <= {paper.arxiv_id for paper in PAPERS}
    assert len({line.text for line in DRAFT}) == len(DRAFT)
    assert sum(bool(line.changed) for line in DRAFT) == len(DRAFT) / 2
    assert all(len(test.works) == len(set(test.works)) == 40 for test in LISTS)


def test_sentences_of_a_draft_are_numbered_through(tmp_path: Path) -> None:
    request = claims_request({CHOSEN[0][0].arxiv_id: CHOSEN[0][1]})
    excerpts = [excerpt for claim in request.claims for excerpt in claim.excerpts]
    following = 1
    for excerpt in excerpts:
        assert excerpt.first == following
        following += len(excerpt.sentences)


def test_the_estimate_grows_with_the_work() -> None:
    small, large = (estimate(CHOSEN * n, n - 1, SONNET, OPUS) for n in (1, 2))
    assert 0 < small < large
