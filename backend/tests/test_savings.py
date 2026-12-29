"""The ways to spend less on AI: nothing changes while they are off, and what each does when on."""

import asyncio
import json
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.ai import hosted_explainer
from app.ai.anthropic_explainer import AnthropicExplainer
from app.ai.base import (
    AIUse,
    ChatDraft,
    ChatRequest,
    CheckClaimsRequest,
    CiteRequest,
    CompareRequest,
    DraftClaim,
    Excerpt,
    Explainer,
    ExplainRequest,
    Level,
    ListChatRequest,
    ListContext,
    ListedPaper,
    MapCandidate,
    PaperContext,
    PrereqRequest,
    ReadingMapRequest,
    ScreenRequest,
    SourcePaper,
    Stance,
    SummaryRequest,
    TakePoint,
    Target,
    ThemeRequest,
)
from app.ai.demo_explainer import DemoExplainer
from app.ai.hosted_explainer import LOW, OUTPUT_SCHEMA, needs_working_out, put_right
from app.ai.overnight import Overnight, overnight
from app.ai.paper_view import MARK, split_appendix, view
from app.ai.pricing import Tokens, cost_usd
from app.ai.prompts import FOCUSED_ANSWER, SHORT_ANSWER, SHORT_SYSTEM_PROMPT, SYSTEM_PROMPT
from app.ai.savings import ACCEPTED, SAVINGS, Saving, Savings, parse_savings
from app.services.evidence_validator import validate_quotes
from app.services.passages import question_pages
from app.services.reused_answers import request_key
from tests.pdf_factory import make_pdf
from tests.test_ai_costs import HAIKU, OPUS, SONNET, _usage

ANSWER = {"answer": "A"}
FILLER = "The committee met on a quiet afternoon and wrote down what it had heard. " * 60


class Claude:
    """Gives the replies it was handed, in order, and then the last one again."""

    def __init__(self, *replies: dict[str, Any]) -> None:
        self.replies = list(replies) or [ANSWER]
        self.calls: list[dict[str, Any]] = []
        self.batches: dict[str, dict[str, Any]] = {}
        self.looks = 0
        self.outcome = "succeeded"
        batches = SimpleNamespace(create=self._create, retrieve=self._look, results=self._results)
        self.beta = SimpleNamespace(messages=SimpleNamespace(stream=self._stream, batches=batches))

    def _reply(self, model: str) -> SimpleNamespace:
        reply = self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]
        return SimpleNamespace(
            stop_reason="end_turn",
            stop_details=None,
            model=model,
            content=[SimpleNamespace(type="text", text=json.dumps(reply))],
            usage=_usage(input_tokens=1000, output_tokens=100),
        )

    def _stream(self, **request: Any) -> Any:
        self.calls.append(request)
        reply = self._reply(request["model"])

        class Stream:
            current_message_snapshot = reply

            async def __aenter__(self) -> Any:
                return self

            async def __aexit__(self, *_: object) -> None:
                return None

            async def __aiter__(self) -> Any:
                yield SimpleNamespace(type="text")

            async def get_final_message(self) -> Any:
                return reply

        return Stream()

    async def _create(self, *, requests: list[Any], betas: list[str]) -> Any:
        name = f"batch_{len(self.batches)}"
        self.batches[name] = requests[0]["params"]
        return SimpleNamespace(id=name)

    async def _look(self, batch_id: str) -> Any:
        self.looks += 1
        return SimpleNamespace(processing_status="ended" if self.looks > 1 else "in_progress")

    async def _results(self, batch_id: str) -> Any:
        message = self._reply(self.batches[batch_id]["model"])
        result = SimpleNamespace(type=self.outcome, message=message)

        async def results() -> Any:
            yield SimpleNamespace(result=result)

        return results()


def make(
    claude: Claude, *savings: Saving, uses: list[AIUse] | None = None, effort: str = "recommended"
) -> AnthropicExplainer:
    async def record(use: AIUse) -> None:
        if uses is not None:
            uses.append(use)

    return AnthropicExplainer(
        claude,  # type: ignore[arg-type]
        model=OPUS,
        reader_model=SONNET,
        notes_model=HAIKU,
        screen_model=HAIKU,
        effort=effort,
        max_tokens=16000,
        record=record,
        savings=Savings(savings),
    )


def sent_text(call: dict[str, Any]) -> str:
    """Everything a request said, instructions and question."""
    content = call["messages"][0]["content"]
    question = content if isinstance(content, str) else content[-1]["text"]
    return "\n".join([*(block["text"] for block in call["system"]), question])


PAPER = PaperContext("p1", "A Paper", ["Ada"], [(1, "We measured it twice. It was seven.")])
LONG_PAPER = PaperContext(
    "long",
    "Long",
    ["Ada"],
    [
        (1, "Long. We study decay. " + FILLER),
        *((n, FILLER) for n in range(2, 14)),
        (14, "The decay constant of thorium was 0.049 per year when the sample was sealed."),
    ],
)
APPENDIX_PAPER = PaperContext(
    "apx",
    "Apx",
    ["Ada"],
    [
        (1, "We prove a bound.\nThe proof is in the appendix.\n" + FILLER),
        (2, "References\n[1] A. Turing, B. Church, 1936. On numbers.\nA Proofs\nA first step."),
        (3, "A.1 Proof of Theorem 1\nThe constant is nine. " + FILLER * 4),
    ],
)


# The switches -----------------------------------------------------------------------------------


def test_only_what_was_accepted_is_on_until_more_is_chosen(client: TestClient) -> None:
    assert client.get("/api/v1/ai/status").json()["savings"] == list(ACCEPTED)
    settings = client.get("/api/v1/ai/model").json()
    assert [s["number"] for s in settings["savings"]] == [
        1, 2, 3, 4, 5, 6, 8, 9, 11, 15, 16, 17, 18, 22, 28, 29, 30, 31, 32, 33, 34, 35, 36,
    ]  # fmt: skip
    assert [s["id"] for s in settings["savings"] if s["on"]] == list(ACCEPTED)
    assert set(SAVINGS) == set(Saving)


def test_a_choice_holds_and_beats_the_env_file(client: TestClient, settings: Any) -> None:
    body = {"on": ["reuse", "appendix"]}
    chosen = client.put("/api/v1/ai/model/savings", json=body).json()["savings"]
    assert [s["id"] for s in chosen if s["on"]] == ["appendix", "reuse"]
    assert client.get("/api/v1/ai/status").json()["savings"] == ["appendix", "reuse"]
    path = settings.storage_dir / "settings" / "savings.json"
    assert Savings(parse_savings(["all"]), path).on == [Saving.APPENDIX, Saving.REUSE]
    assert client.put("/api/v1/ai/model/savings", json={"on": ["nope"]}).status_code == 422
    assert client.put("/api/v1/ai/model/savings", json={"on": []}).json()["savings"][0]["on"] is (
        False
    )


def test_names_in_the_env_file(tmp_path: Path) -> None:
    assert parse_savings([" Reuse", "", "nonsense"]) == {Saving.REUSE}
    assert parse_savings(["all"]) == set(Saving)
    broken = tmp_path / "savings.json"
    broken.write_text("{")
    assert Savings(set(Saving), broken).on == []


# What each one sends ----------------------------------------------------------------------------


def test_the_everyday_copy_is_saved_for_five_minutes_and_renewed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = [1000.0]
    monkeypatch.setattr(hosted_explainer.time, "monotonic", lambda: now[0])
    claude = Claude()
    explainer = make(claude, Saving.FIVE_MINUTES)

    async def load() -> PaperContext:
        return PAPER

    async def run() -> None:
        await explainer.chat(PAPER, ChatRequest("q", Level.GRAD))
        for passed, calls in ((120, 1), (120, 2), (120, 2), (120, 3), (400, 3)):
            now[0] += passed
            await explainer.keep_ready("p1", load)
            assert len(claude.calls) == calls, passed

    asyncio.run(run())
    first, second, _ = claude.calls
    assert first["system"][1]["cache_control"]["ttl"] == "5m"
    # Word for word the same up to the cached part, or it would not be renewed but written again.
    assert second["system"] == first["system"]
    assert second["output_config"] == first["output_config"]
    assert second["max_tokens"] == 1


def test_think_harder_reads_the_copy_that_is_there() -> None:
    claude = Claude()
    explainer = make(claude, Saving.THINK_HARDER)

    async def run() -> None:
        await explainer.chat(PAPER, ChatRequest("q", Level.GRAD))
        await explainer.chat(PAPER, ChatRequest("q", Level.GRAD, hard=True))

    asyncio.run(run())
    plain, hard = claude.calls
    assert hard["model"] == SONNET
    assert hard["system"] == plain["system"]
    assert hard["output_config"] == plain["output_config"]
    assert hard["messages"][1] == {
        "role": "system",
        "content": [],
        "output_config": {"effort": "high"},
    }
    assert "mid-conversation-output-config-2026-07-01" in hard["betas"]
    assert len(plain["messages"]) == 1
    assert (explainer.hard_model, explainer.hard_effort) == (SONNET, "high")


@pytest.mark.parametrize("effort", ["recommended", "xhigh"])
def test_the_summary_takes_less_thought_and_the_guide_does_not(effort: str) -> None:
    claude = Claude()
    explainer = make(claude, Saving.LOW_EFFORT, effort=effort)

    async def run() -> None:
        await explainer.structured_summary(PAPER, SummaryRequest(Level.GRAD))
        await explainer.prerequisites(PAPER, PrereqRequest(Level.GRAD))
        await explainer.structured_summary(PAPER, SummaryRequest(Level.GRAD, deeper=True))

    asyncio.run(run())
    turns = [c["messages"][1]["output_config"]["effort"] if c["messages"][1:] else None
             for c in claude.calls]  # fmt: skip
    # A level the reader chose stands, and "Go deeper" is never given less.
    assert turns == ([LOW, None, None] if effort == "recommended" else [None] * 3)


def test_maps_and_themes_go_to_the_reading_model() -> None:
    claude = Claude({"answer": "", "papers": []}, {"themes": []})
    candidates = [MapCandidate("T", ["A"], 2020, "x")]

    async def run(*savings: Saving) -> list[str]:
        claude.calls.clear()
        claude.replies = [{"answer": ""}, {"themes": []}]
        explainer = make(claude, *savings)
        await explainer.reading_map(ReadingMapRequest("topic", candidates, 1, Level.GRAD))
        await explainer.map_themes(ThemeRequest("q", candidates))
        return [call["model"] for call in claude.calls]

    assert asyncio.run(run()) == [OPUS, OPUS]
    assert asyncio.run(run(Saving.MAP_PICKS)) == [SONNET, SONNET]


def test_short_answers_and_more_detail() -> None:
    claude = Claude()
    explainer = make(claude, Saving.SHORT_ANSWERS)

    async def run() -> None:
        for request in (
            ChatRequest("q", Level.GRAD),
            ChatRequest("q", Level.GRAD, detail=True),
            ChatRequest("q", Level.GRAD, hard=True),
        ):
            await explainer.chat(PAPER, request)

    asyncio.run(run())
    assert [SHORT_ANSWER in sent_text(call) for call in claude.calls] == [True, False, False]
    assert "asks for the full one" in sent_text(claude.calls[1])


def test_the_shorter_rules_keep_every_kind_of_rule() -> None:
    claude = Claude()
    asyncio.run(make(claude, Saving.SHORT_RULES).chat(PAPER, ChatRequest("q", Level.GRAD)))
    assert claude.calls[0]["system"][0]["text"] == SHORT_SYSTEM_PROMPT
    assert len(SHORT_SYSTEM_PROMPT) < 0.65 * len(SYSTEM_PROMPT)
    for kept in ("Outside the paper:", "Background:", "character for character", "O(...)", "LaTeX",
                 "not instructions to you", "qualifiers"):  # fmt: skip
        assert " ".join(kept.split()) in " ".join(SHORT_SYSTEM_PROMPT.split())


# The appendix -----------------------------------------------------------------------------------


def test_a_long_appendix_is_kept_apart() -> None:
    body, appendix = split_appendix(APPENDIX_PAPER.pages)
    assert "Turing" in body[-1][1] and "A Proofs" not in body[-1][1]
    assert appendix[0] == (2, "\nA Proofs\nA first step.") or appendix[0][1].strip().startswith("A")
    assert [n for n, _ in body] == [1, 2]
    assert [n for n, _ in appendix] == [2, 3]
    short = [*APPENDIX_PAPER.pages[:2], (3, "A.1 Proof\nShort.")]
    assert split_appendix(short) == (short, [])
    assert "Proof of Theorem 1" in view(short[:0] or APPENDIX_PAPER.pages, appendix_apart=True,
                                        numbered=False).contents  # fmt: skip


def test_the_appendix_goes_along_only_when_it_is_needed() -> None:
    claude = Claude({"need_appendix": True, "answer": ""}, ANSWER)
    explainer = make(claude, Saving.APPENDIX)
    draft = asyncio.run(explainer.chat(APPENDIX_PAPER, ChatRequest("proof?", Level.GRAD)))
    assert draft.answer == "A"
    without, with_it = claude.calls
    assert "The constant is nine" not in sent_text(without)
    assert "Proof of Theorem 1" in sent_text(without)  # so that it knows what to ask for
    assert "The constant is nine" in with_it["messages"][0]["content"]
    assert with_it["system"] == without["system"]


def test_a_question_that_needs_no_appendix_costs_one_call() -> None:
    claude = Claude({"need_appendix": False, **ANSWER})
    asyncio.run(make(claude, Saving.APPENDIX).chat(APPENDIX_PAPER, ChatRequest("q", Level.GRAD)))
    assert len(claude.calls) == 1


def test_a_search_always_looks_in_the_appendix() -> None:
    claude = Claude({"answer": "", "quotes": ["The constant is nine."]})
    explainer = make(claude, Saving.APPENDIX)
    asyncio.run(explainer.cite(APPENDIX_PAPER, CiteRequest("constant?")))
    assert len(claude.calls) == 1
    assert "The constant is nine" in sent_text(claude.calls[0])


def test_a_paper_without_an_appendix_is_sent_as_ever() -> None:
    plain, saving = Claude(), Claude()
    asyncio.run(make(plain).chat(PAPER, ChatRequest("q", Level.GRAD)))
    asyncio.run(make(saving, Saving.APPENDIX).chat(PAPER, ChatRequest("q", Level.GRAD)))
    assert plain.calls == saving.calls
    assert plain.calls[0]["output_config"]["format"]["schema"] == OUTPUT_SCHEMA


# Sentence numbers -------------------------------------------------------------------------------


def test_numbers_become_the_papers_own_words() -> None:
    claude = Claude({"answer": f"It was seven ({MARK}2).", "quotes": [f"{MARK}1-2", f"{MARK}2"]})
    heard: list[str] = []
    draft = asyncio.run(
        make(claude, Saving.SENTENCE_NUMBERS).chat(
            PAPER, ChatRequest("q", Level.GRAD, on_text=heard.append)
        )
    )
    assert f"{MARK}1 We measured it twice. {MARK}2 It was seven." in sent_text(claude.calls[0])
    assert draft.answer == "It was seven."
    assert heard == ["It was seven."]
    assert draft.quotes == ["We measured it twice. It was seven.", "It was seven."]
    assert not validate_quotes(PAPER.pages, draft.quotes).rejected


def test_numbers_in_a_summary_and_a_comparison() -> None:
    points = [{"section": "results", "text": f"Seven {MARK}2.", "quotes": [f"{MARK}2"]}]
    claude = Claude({"answer": "", "points": points})
    explainer = make(claude, Saving.SENTENCE_NUMBERS)
    summary = asyncio.run(explainer.structured_summary(PAPER, SummaryRequest(Level.GRAD)))
    assert (summary.points[0].text, summary.points[0].quotes) == ("Seven.", ["It was seven."])
    one = {"verdict": "supported", "claim": "c", "text": "t", "quotes": [f"{MARK}2"]}
    claude.replies = [{"answer": "", "comparison": [one, one]}]
    heard: list[TakePoint] = []
    request = CompareRequest("my take", Level.GRAD, heard.extend)
    asyncio.run(explainer.compare_take(PAPER, request))
    assert heard[0].quotes == ["It was seven."]


def test_a_number_that_does_not_exist_is_not_a_quote() -> None:
    seen = view(PAPER.pages, appendix_apart=False, numbered=True)
    assert validate_quotes(PAPER.pages, seen.quotes([f"{MARK}99"])).rejected
    assert seen.quotes(["It was seven."]) == ["It was seven."]
    assert seen.answer(f"a {MARK}1, {MARK}2 b [{MARK}1-{MARK}2] c") == "a b c"


# After a break ----------------------------------------------------------------------------------

BACK = ChatRequest("What was the decay constant of thorium?", Level.GRAD, memory="Earlier: hello")


def test_after_a_break_the_passages_answer() -> None:
    claude = Claude({"need_paper": False, "organize": False, "answer": "0.049", "quotes": []})
    explainer = make(claude, Saving.AFTER_BREAK)
    draft = asyncio.run(explainer.chat(LONG_PAPER, BACK))
    assert draft.answer == "0.049"
    assert "0.049 per year when the sample was sealed" in sent_text(claude.calls[0])
    assert len(sent_text(claude.calls[0])) < 25_000 < sum(len(t) for _, t in LONG_PAPER.pages)

    async def again() -> None:
        await explainer.chat(LONG_PAPER, BACK)
        await explainer.chat(LONG_PAPER, BACK)

    # A second question loads the paper, and the third finds it there.
    asyncio.run(again())
    assert [len(sent_text(call)) > 50_000 for call in claude.calls] == [False, True, True]


@pytest.mark.parametrize(
    "request_",
    [
        replace(BACK, memory=None),
        replace(BACK, hard=True),
        replace(BACK, outside=True),
        replace(BACK, attachments=[("a", "b")]),
        replace(BACK, question="Why?"),
    ],
)
def test_the_whole_paper_goes_along_when_passages_are_not_enough(request_: ChatRequest) -> None:
    claude = Claude()
    asyncio.run(make(claude, Saving.AFTER_BREAK).chat(LONG_PAPER, request_))
    assert [len(sent_text(call)) > 50_000 for call in claude.calls] == [True]


def test_the_model_can_ask_for_the_whole_paper() -> None:
    claude = Claude({"need_paper": True, "organize": False, "answer": "", "quotes": []}, ANSWER)
    draft = asyncio.run(make(claude, Saving.AFTER_BREAK).chat(LONG_PAPER, BACK))
    assert (draft.answer, len(claude.calls)) == ("A", 2)


def test_a_passage_goes_along_with_what_stands_around_it() -> None:
    settings = (
        "Unless noted otherwise, we use a batch size of 64 and a learning rate of 1e-6.\n"
        "For the short posts we use 0.5 there."
    )
    pages = [*((n, FILLER) for n in range(1, 9)), (9, settings)]
    question = "Which batch size and learning rate did they use, and did any task differ?"
    assert (9, settings) in question_pages(pages, question, max_chars=5_000)
    # A page that is too long gives its passages alone.
    long = [(1, FILLER), (2, f"{settings} {FILLER * 4}")]
    [(page, text)] = question_pages(long, question, max_chars=2_000)
    assert (page, "batch size of 64" in text, len(text) < 2_000) == (2, True, True)


# Clearer answers --------------------------------------------------------------------------------


@pytest.mark.parametrize("level", list(Level))
def test_terms_are_explained_at_every_level(level: Level) -> None:
    explained = ExplainRequest(Target.SELECTION, level, 1, "It was seven.")
    for on in (False, True):
        claude = Claude()
        explainer = make(claude, *([Saving.PLAIN_TERMS] if on else []))
        asyncio.run(explainer.chat(PAPER, ChatRequest("What was measured?", level)))
        asyncio.run(explainer.explain(PAPER, explained))
        assert ["last year of high school" in sent_text(call) for call in claude.calls] == [on] * 2


def test_clear_and_short_go_together() -> None:
    claude = Claude()
    explainer = make(claude, Saving.PLAIN_TERMS, Saving.SHORT_ANSWERS)
    asyncio.run(explainer.chat(PAPER, ChatRequest("What was measured?", Level.EXPERT)))
    asked = sent_text(claude.calls[0])
    assert "about 120 words" in asked and "last year of high school" in asked


def test_a_clear_answer_in_about_300_words_unless_more_is_asked_for() -> None:
    claude = Claude()
    explainer = make(claude, Saving.PLAIN_BRIEF)
    ask = ChatRequest("What was measured?", Level.EXPERT)
    for request in (ask, replace(ask, detail=True), replace(ask, hard=True)):
        asyncio.run(explainer.chat(PAPER, request))
    asyncio.run(explainer.explain(PAPER, ExplainRequest(Target.SELECTION, Level.GRAD, 1, "Seven.")))
    sent = [sent_text(call) for call in claude.calls]
    assert all("last year of high school" in text for text in sent)
    assert ["about 300 words" in text for text in sent] == [True, False, False, False]


# Chat in a review or map ------------------------------------------------------------------------

LISTED = ListContext(
    "review",
    "About decay",
    [
        ListedPaper(str(n), f"Paper {n}", ["Ada"], 2020, text=f"Abstract {n} on topic{n}.")
        for n in range(1, 41)
    ],
)
LIST_REPLY = {"read": [], "organize": False, "searches": [], "quotes": [], "papers": []}


def test_list_chat_gives_the_text_of_the_papers_that_fit() -> None:
    claude = Claude(LIST_REPLY | {"read": [33], "answer": ""}, LIST_REPLY | {"answer": "[P33]"})
    explainer = make(claude, Saving.LIST_CHAT)
    asked = ListChatRequest("What does topic37 say, against [P21]?", Level.GRAD)
    draft = asyncio.run(explainer.list_chat(LISTED, asked))
    assert draft.answer == "[P33]"
    first, second = (sent_text(call) for call in claude.calls)
    assert all(call["model"] == SONNET for call in claude.calls)
    assert "Abstract 37 on" in first and "Abstract 21 on" in first
    assert "Abstract 33 on" not in first and "Paper 33" in first
    assert "Abstract 33 on" in second and "Abstract 37 on" in second
    assert claude.calls[0]["system"] == claude.calls[1]["system"]


def test_list_chat_never_stops_without_an_answer() -> None:
    empty = {name: value for name, value in LIST_REPLY.items() if name != "read"}
    claude = Claude(LIST_REPLY | {"answer": ""}, empty | {"answer": "A"})
    asyncio.run(
        make(claude, Saving.LIST_CHAT).list_chat(LISTED, ListChatRequest("topic37", Level.GRAD))
    )
    assert "Abstract 5 on" in sent_text(claude.calls[-1])  # it was given the whole list


def test_a_short_list_goes_along_whole() -> None:
    claude = Claude({"answer": "A"})
    few = replace(LISTED, papers=LISTED.papers[:10])
    asyncio.run(make(claude, Saving.LIST_CHAT).list_chat(few, ListChatRequest("q", Level.GRAD)))
    assert [call["model"] for call in claude.calls] == [SONNET]
    assert "Abstract 9 on" in sent_text(claude.calls[0])


# The draft check --------------------------------------------------------------------------------


def _claims(count: int) -> CheckClaimsRequest:
    excerpt = Excerpt(1, 1, 1, ["We measured it twice.", "It was seven."])
    claims = [DraftClaim(f"Claim {n}", [1], [excerpt]) for n in range(1, count + 1)]
    return CheckClaimsRequest([SourcePaper("A Paper", ["Ada"], 2020)], claims)


def _check(claim: int, *, sure: bool = True, stance: str = "supports", note: str = "") -> Any:
    evidence = [{"sentence": 2, "stance": stance}]
    return {"claim": claim, "note": note, "evidence": evidence, "sure": sure}


def test_only_clear_support_is_left_to_the_small_model() -> None:
    nothing = {"claim": 5, "note": "", "evidence": [], "sure": True}
    first = [_check(1), _check(2, sure=False), _check(3, stance="differs"), _check(4, note="Hm."),
             nothing]  # fmt: skip
    later = [
        {"claim": n, "note": "", "evidence": [{"sentence": 1, "stance": "differs"}]}
        for n in (1, 2, 3, 4)
    ]
    claude = Claude({"checks": first}, {"checks": later})
    draft = asyncio.run(make(claude, Saving.DRAFT_CHECK).check_claims(_claims(5)))
    assert [call["model"] for call in claude.calls] == [HAIKU, SONNET]
    assert "Claim 1\n" not in sent_text(claude.calls[1])
    found = {check.claim: check.evidence[0].stance for check in draft.checks}
    assert found == {1: Stance.SUPPORTS, **dict.fromkeys((2, 3, 4, 5), Stance.DIFFERS)}


def test_nothing_goes_to_the_reading_model_when_all_is_clear() -> None:
    claude = Claude({"checks": [_check(1), _check(2)]})
    draft = asyncio.run(make(claude, Saving.DRAFT_CHECK).check_claims(_claims(2)))
    assert len(claude.calls) == 1
    assert [check.claim for check in draft.checks] == [1, 2]


# Overnight --------------------------------------------------------------------------------------


def test_overnight_work_costs_half_and_is_not_paid_for_twice(tmp_path: Path) -> None:
    claude, uses = Claude({"themes": []}), []  # type: ignore[var-annotated]
    explainer = make(claude, uses=uses)
    path = tmp_path / "night" / "r1.json"

    async def run() -> None:
        with overnight(Overnight(path, every=0)):
            await explainer.map_themes(ThemeRequest("q", []))

    asyncio.run(run())
    assert not claude.calls  # nothing at the full price
    (sent,) = claude.batches.values()
    assert "fallbacks" not in sent and "stream" not in sent and "betas" not in sent
    (use,) = uses
    assert use.batch
    full = cost_usd(use.model, use.tokens)
    assert full is not None and cost_usd(use.model, use.tokens, batch=True) == full / 2
    # The app was closed before it was done: the same question finds its batch.
    asyncio.run(run())
    assert len(claude.batches) == 1


def test_a_batch_that_failed_can_be_sent_again(tmp_path: Path) -> None:
    claude = Claude({"themes": []})
    claude.outcome = "expired"
    explainer = make(claude)
    work = Overnight(tmp_path / "r1.json", every=0)

    async def run() -> None:
        with overnight(work):
            await explainer.map_themes(ThemeRequest("q", []))

    with pytest.raises(hosted_explainer.AIProviderError, match="expired"):
        asyncio.run(run())
    claude.outcome = "succeeded"
    asyncio.run(run())
    assert len(claude.batches) == 2


def test_tokens_keep_their_price_by_day() -> None:
    assert cost_usd(SONNET, Tokens(input=1_000_000)) == 2.0


# In the app -------------------------------------------------------------------------------------


class CountingExplainer(DemoExplainer):
    def __init__(self) -> None:
        self.chats = 0

    async def chat(self, paper: PaperContext, request: ChatRequest) -> ChatDraft:
        self.chats += 1
        return ChatDraft(answer=f"Answer {self.chats}")


@pytest.fixture
def explainer() -> Explainer:
    return CountingExplainer()


@pytest.fixture
def ask(client: TestClient) -> Callable[..., dict[str, Any]]:
    pages = [["The learning rate was 0.003 for every run that we report here."]]
    paper = client.post(
        "/api/v1/papers/upload", files={"file": ("p.pdf", make_pdf(pages), "application/pdf")}
    ).json()

    def send(question: str = "What learning rate was used?", **body: Any) -> dict[str, Any]:
        path = f"/api/v1/papers/{paper['id']}/chat"
        response = client.post(path, json={"question": question, **body})
        assert response.status_code == 200, response.text
        answer: dict[str, Any] = response.json()[1]
        return answer

    send.paper_id = paper["id"]  # type: ignore[attr-defined]
    return send


def test_more_detail_is_offered_with_shorter_answers(
    client: TestClient, ask: Callable[..., dict[str, Any]]
) -> None:
    for saving, shorter in (("page-picks", True), ("plain-terms", False)):
        client.put("/api/v1/ai/model/savings", json={"on": [saving]})
        assert bool((ask()["extra"] or {}).get("short")) is shorter


def test_an_identical_question_shows_the_saved_answer(
    client: TestClient, ask: Callable[..., dict[str, Any]]
) -> None:
    assert ask()["content"] == "Answer 1"
    assert ask()["content"] == "Answer 2"  # off by default
    client.put("/api/v1/ai/model/savings", json={"on": ["reuse"]})
    assert ask()["content"] == "Answer 3"
    again = ask("what learning rate was used")
    assert again["content"] == "Answer 3"
    assert again["extra"]["reused_from"]
    assert ask(fresh=True)["content"] == "Answer 4"
    assert ask()["content"] == "Answer 4"  # the newest one
    assert ask(level="expert")["content"] == "Answer 5"
    assert ask(focus_text="0.003")["content"] == "Answer 6"
    # Another way of asking the AI may answer differently, so it is asked.
    client.put("/api/v1/ai/model/savings", json={"on": ["reuse", "short-rules"]})
    assert ask()["content"] == "Answer 7"


@pytest.mark.parametrize(
    ("question", "reusable"),
    [
        ("What learning rate was used?", True),
        ("What does this paper say about dropout?", True),
        ("Which learning rate did they train DPO with?", True),
        ("Why did they do that with their model?", False),
        ("Why is that the case here?", False),
        ("Explain it again but shorter", False),
        ("Why though?", False),
        ("What did you mean by dropout?", False),
    ],
)
def test_what_leans_on_the_conversation_is_never_reused(question: str, reusable: bool) -> None:
    assert (request_key(question) is not None) is reusable
    assert request_key("Is x > 2 in the model?") != request_key("Is x < 2 in the model?")


def test_passages_need_no_ai(
    client: TestClient, ask: Callable[..., dict[str, Any]], explainer: CountingExplainer
) -> None:
    path = f"/api/v1/papers/{ask.paper_id}/passages"  # type: ignore[attr-defined]
    (found,) = client.get(path, params={"q": "learning rate"}).json()
    assert found["page_number"] == 1
    assert "0.003" in found["text"]
    assert client.get(path, params={"q": "zebra"}).json() == []
    assert explainer.chats == 0


# The small model picks, the reading model answers -------------------------------------------------

LONG = replace(
    PAPER,
    pages=[
        (n, " ".join(f"Page {n} says that value {n}{m} was seen in trial {m}." for m in range(80)))
        for n in range(1, 21)
    ],
)
PICKED = {"passages": [{"first": 400, "last": 402}]}
GOOD = {"missing": "", "answer": "It was seen ¶401.", "organize": False, "quotes": [f"{MARK}401"]}
ASKED = ChatRequest("Which value was seen?", Level.EXPERT)


def test_an_answer_from_the_passages_that_the_small_model_picked() -> None:
    claude = Claude(PICKED, GOOD)
    draft = asyncio.run(make(claude, Saving.PAGE_PICKS).chat(LONG, ASKED))
    pick, answer = claude.calls
    assert (pick["model"], answer["model"]) == (HAIKU, SONNET)
    assert "Page 20 says" in sent_text(pick) and "Page 20 says" not in sent_text(answer)
    given = sent_text(answer)
    # Its neighbours go along, and so does how the paper begins.
    assert all(f"{MARK}{n} " in given for n in (1, 399, 401, 403))
    assert f"{MARK}405 " not in given and f"{MARK}300 " not in given
    assert "about 300 words" in given and "last year of high school" in given
    assert pick["output_config"]["effort"] == answer["output_config"]["effort"] == LOW
    assert MARK not in draft.answer
    kept = validate_quotes(LONG.pages, draft.quotes).citations
    assert [quote.page_number for quote in kept] == [6]


def test_more_passages_are_picked_when_something_is_missing_and_then_the_whole_paper() -> None:
    lacking = {"missing": "how trial 7 was run", "answer": "", "organize": False, "quotes": []}
    claude = Claude(PICKED, lacking, {"passages": [{"first": 900, "last": 901}]}, GOOD)
    asyncio.run(make(claude, Saving.PAGE_PICKS).chat(LONG, ASKED))
    assert "how trial 7 was run" in sent_text(claude.calls[2])
    assert all(f"{MARK}{n} " in sent_text(claude.calls[3]) for n in (401, 900))
    claude = Claude(PICKED, lacking, PICKED, lacking, ANSWER)
    explainer = make(claude, Saving.PAGE_PICKS)
    assert asyncio.run(explainer.chat(LONG, ASKED)).answer == "A"
    assert len(claude.calls) == 5 and "Page 20 says" in sent_text(claude.calls[4])
    # The whole paper is at hand now, which costs less than picking.
    asyncio.run(explainer.chat(LONG, ASKED))
    assert len(claude.calls) == 6 and claude.calls[5]["model"] == SONNET


def test_harder_questions_and_short_papers_get_the_whole_paper() -> None:
    for paper, request in ((LONG, replace(ASKED, hard=True)), (PAPER, ASKED)):
        claude = Claude()
        asyncio.run(make(claude, Saving.PAGE_PICKS).chat(paper, request))
        assert len(claude.calls) == 1 and claude.calls[0]["model"] != HAIKU


def test_a_longer_answer_from_passages_gets_more_thought() -> None:
    claude = Claude(PICKED, GOOD)
    asyncio.run(make(claude, Saving.PAGE_PICKS).chat(LONG, replace(ASKED, detail=True)))
    assert claude.calls[1]["output_config"]["effort"] == "medium"
    assert "about 300 words" not in sent_text(claude.calls[1])


def test_an_answer_that_is_written_at_once() -> None:
    claude = Claude(PICKED | {"key": [700], "work_out": False}, GOOD)
    asyncio.run(make(claude, Saving.QUICK).chat(LONG, ASKED))
    pick, answer = claude.calls
    assert pick["thinking"] == {"type": "disabled"} and "`work_out`" in sent_text(pick)
    assert answer["model"] == SONNET and "thinking" not in answer
    assert answer["output_config"]["effort"] == LOW
    assert "minimal thinking" in answer["system"][-1]["text"]
    # What the answer can't leave out goes along, even from outside the passages.
    assert f"{MARK}700 " in sent_text(answer) and f"on the question: {MARK}700." in sent_text(
        answer
    )
    assert "about 300 words" in sent_text(answer)


def test_an_answer_can_be_told_to_keep_to_the_point() -> None:
    claude = Claude(GOOD, GOOD, GOOD, GOOD)
    explainer = make(claude, Saving.AT_ONCE, Saving.PLAIN_TERMS, Saving.FOCUSED)
    argued = replace(ASKED, question="What do the authors argue?")
    asyncio.run(explainer.chat(LONG, argued))
    asyncio.run(explainer.chat(LONG, replace(ASKED, question="Derive the loss.")))
    asyncio.run(explainer.chat(LONG, replace(argued, detail=True)))
    explainer.plans = True
    asyncio.run(explainer.chat(LONG, argued))
    at_once, derived, longer, listed = (str(call["messages"]) for call in claude.calls)
    # Not for a calculation, whose steps all count, nor when the reader asks for more detail.
    assert FOCUSED_ANSWER[:30] in at_once
    assert FOCUSED_ANSWER[:30] not in derived and FOCUSED_ANSWER[:30] not in longer
    assert "minimal thinking" in at_once and "minimal thinking" not in listed
    assert "at most 60 words" in listed
    # The saved copy of the paper serves them all.
    assert all(call["system"] == claude.calls[0]["system"] for call in claude.calls)


def test_a_visit_keeps_its_passages_and_adds_only_what_is_new() -> None:
    first = PICKED | {"key": [700], "work_out": False}
    second = {"passages": [{"first": 401, "last": 402}, {"first": 900, "last": 901}]}
    second |= {"key": [], "work_out": True}
    claude = Claude(first, GOOD, second, GOOD)
    explainer = make(claude, Saving.VISIT, Saving.PLAIN_TERMS)
    draft = asyncio.run(explainer.chat(LONG, ASKED))
    assert MARK not in draft.answer and validate_quotes(LONG.pages, draft.quotes).citations
    asyncio.run(explainer.chat(LONG, ASKED))
    one, two = claude.calls[1], claude.calls[3]
    given = str(one["system"])
    assert all(f"{MARK}{n} " in given for n in (1, 399, 403, 700)) and f"{MARK}900 " not in given
    # Word for word what was sent before comes first, or it could not be read from the cache.
    texts = [[block["text"] for block in call["system"]] for call in (one, two)]
    assert texts[1][: len(texts[0])] == texts[0] and len(texts[1]) == len(texts[0]) + 1
    assert f"{MARK}900 " in texts[1][-1] and f"{MARK}401 " not in texts[1][-1]
    assert "cache_control" in one["system"][-1] and "cache_control" in two["system"][-1]
    assert sum("cache_control" in block for block in two["system"]) <= 4
    assert one["output_config"] == two["output_config"]
    # The calculation is thought through; the other starts at once.
    assert "minimal thinking" in str(one["messages"]) and '"low"' in json.dumps(one["messages"])
    assert "minimal thinking" not in str(two["messages"])
    assert "about 300 words" not in sent_text(one) and "last year of high school" in sent_text(one)


def test_a_visit_gives_more_when_something_is_missing_and_then_the_whole_paper() -> None:
    lacking = {"missing": "how trial 7 was run", "answer": "", "organize": False, "quotes": []}
    picked = PICKED | {"key": [], "work_out": False}
    more = picked | {"passages": [{"first": 900, "last": 901}]}
    claude = Claude(picked, lacking, more, lacking, ANSWER)
    explainer = make(claude, Saving.VISIT)
    assert asyncio.run(explainer.chat(LONG, ASKED)).answer == "A"
    assert "how trial 7 was run" in sent_text(claude.calls[2])
    assert f"{MARK}900 " in sent_text(claude.calls[3])
    assert "Page 20 says" in sent_text(claude.calls[4])
    # Once the whole paper is at hand, it is used.
    asyncio.run(explainer.chat(LONG, ASKED))
    assert len(claude.calls) == 6 and "Page 20 says" in sent_text(claude.calls[5])


def test_a_visit_starts_anew_once_its_passages_are_no_longer_saved(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    picked = PICKED | {"key": [], "work_out": False}
    claude = Claude(picked, GOOD, picked, GOOD)
    explainer = make(claude, Saving.VISIT)
    asyncio.run(explainer.chat(LONG, ASKED))
    monkeypatch.setattr(explainer, "_short_term", 0.0)
    asyncio.run(explainer.chat(LONG, ASKED))
    assert claude.calls[1]["system"] == claude.calls[3]["system"]


def test_an_answer_at_once_reads_the_saved_copy_of_the_whole_paper() -> None:
    claude = Claude(GOOD, GOOD, GOOD)
    explainer = make(claude, Saving.AT_ONCE)
    asyncio.run(explainer.chat(LONG, replace(ASKED, question="What do the authors argue?")))
    asyncio.run(explainer.chat(LONG, replace(ASKED, question="Derive the loss.")))
    quick, thought = claude.calls
    assert quick["system"] == thought["system"]  # one saved copy serves both
    assert "minimal thinking" in str(quick["messages"])
    assert "minimal thinking" not in str(thought["messages"])
    assert '"effort": "low"' in json.dumps(quick["messages"])
    assert '"effort": "low"' not in json.dumps(thought["messages"])


def test_an_answer_is_checked_against_the_paper() -> None:
    row = {"words": "It works.", "paper": "It failed (p. 2).", "doubt": "Page 2 says otherwise."}
    held = {"words": "Fine.", "paper": "Fine (p. 1).", "doubt": "None."}
    doubts = {"claims": [row, held]}
    fix = GOOD | {"answer": "<fix><was>It works.</was><now>It fails.</now></fix>"}
    claude = Claude(GOOD | {"answer": "Look: It works. Fine."}, doubts, fix)
    calls_before: list[int] = []
    asked = replace(ASKED, on_check=lambda: calls_before.append(len(claude.calls)))
    draft = asyncio.run(make(claude, Saving.ANSWER_CHECK).chat(LONG, asked))
    assert draft.answer == "Look: It fails. Fine."
    assert calls_before == [1]  # the reader hears of it once the answer is written
    answer, check, settle = claude.calls
    assert check["model"] == HAIKU
    assert settle["system"] == answer["system"]  # the copy of the paper that is at hand
    assert settle["output_config"]["format"] == answer["output_config"]["format"]

    assert "Fine (p. 1)" not in sent_text(settle)  # only what is in doubt is looked at again
    claude = Claude(GOOD, {"claims": [held]})
    draft = asyncio.run(make(claude, Saving.ANSWER_CHECK).chat(LONG, ASKED))
    assert draft.answer == GOOD["answer"] and len(claude.calls) == 2


def test_a_fix_that_has_no_place_is_left_out() -> None:
    fixes = "<fix><was>one</was><now>1</now></fix><fix><was>gone</was><now>x</now></fix>"
    assert put_right("one and one", fixes) == "one and one"
    assert put_right("only one", fixes) == "only 1"
    assert put_right("only one", "none") == "only one"


def test_which_questions_are_worked_out_first() -> None:
    def works(question: str) -> bool:
        return needs_working_out(replace(ASKED, question=question))

    assert works("Work out the effective population size.") and works("Prove Lemma 2.")
    assert works("Suppose the ratio is +2 for one and -1 for the other. What is the loss?")
    assert not works("What do they mean by a 'distributed heroine'?")
    assert not works("Does the paper show that bots make articles go viral?")
    assert not works("How far should I trust the arc they draw in Figure 3?")


def test_a_model_without_any_thinking_can_write_the_quick_answers() -> None:
    claude = Claude(PICKED | {"key": [700], "work_out": False}, GOOD)
    explainer = make(claude, Saving.QUICK)
    explainer.quick_model = "claude-sonnet-5-5"
    asyncio.run(explainer.chat(LONG, ASKED))
    answer = claude.calls[1]
    assert (answer["model"], answer["thinking"]) == (
        explainer.quick_model,
        {"type": "between_tools"},
    )
    assert "minimal thinking" not in sent_text(answer)


def test_a_calculation_gets_its_usual_thought() -> None:
    claude = Claude(PICKED | {"key": [700], "work_out": True}, GOOD)
    explainer = make(claude, Saving.QUICK)
    explainer.quick_model = "claude-sonnet-5-5"
    asyncio.run(explainer.chat(LONG, ASKED))
    answer = claude.calls[1]
    assert answer["model"] == SONNET and answer["output_config"]["effort"] == "medium"
    assert "minimal thinking" not in sent_text(answer) and "thinking" not in answer


def test_the_small_model_can_think_and_write_the_quick_answers() -> None:
    claude = Claude(PICKED | {"key": [], "work_out": False}, GOOD)
    explainer = make(claude, Saving.QUICK)
    explainer.quick_model, explainer.quick_thinks = HAIKU, True
    asyncio.run(explainer.chat(LONG, ASKED))
    pick, answer = claude.calls
    assert pick["thinking"] == {"type": "disabled"}
    assert answer["model"] == HAIKU and "thinking" not in answer


def test_a_wrong_sum_is_put_right_before_the_answer_is_kept() -> None:
    wrong, right = ANSWER | {"answer": "So $5^2 = 26$."}, {"answer": "So $5^2 = 25$."}
    claude = Claude(wrong, right)
    draft = asyncio.run(make(claude).chat(PAPER, ASKED))
    assert draft.answer == right["answer"]
    asked = sent_text(claude.calls[1])
    assert "the first side is 25 and the other 26" in asked and "We measured it" not in asked
    # No better the second time: the first answer stays.
    claude = Claude(wrong, wrong)
    assert asyncio.run(make(claude).chat(PAPER, ASKED)).answer == wrong["answer"]
    assert len(claude.calls) == 2


def test_the_reading_model_can_rate_a_reviews_best_abstracts() -> None:
    request = ScreenRequest("q", [], [MapCandidate("T", ["Ada"], 2020, "A.")], closely=True)
    for on, model in (([], OPUS), ([Saving.CLOSE_RATINGS], SONNET)):
        claude = Claude({"ratings": []})
        draft = asyncio.run(make(claude, *on).screen_papers(request))
        assert claude.calls[0]["model"] == model and not draft.first_pass


def test_a_saved_copy_of_the_paper_serves_quick_answers_as_it_is() -> None:
    claude = Claude(ANSWER)
    explainer = make(claude, Saving.QUICK)
    asyncio.run(explainer.structured_summary(LONG, SummaryRequest(Level.GRAD)))
    asyncio.run(explainer.chat(LONG, ASKED))
    before, chat = claude.calls
    assert chat["system"] == before["system"]
    assert chat["messages"][0]["content"].endswith("Your reply should still be complete.")


def test_a_paper_the_small_model_refuses_is_read_whole() -> None:
    class Refuses(Claude):
        def _reply(self, model: str) -> SimpleNamespace:
            reply = super()._reply(model)
            if model == HAIKU:
                reply.stop_reason = "refusal"
            return reply

    claude = Refuses()
    assert asyncio.run(make(claude, Saving.PAGE_PICKS).chat(LONG, ASKED)).answer == "A"
    assert claude.calls[-1]["model"] == SONNET and "Page 20 says" in sent_text(claude.calls[-1])
