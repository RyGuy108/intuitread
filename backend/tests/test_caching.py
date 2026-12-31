"""What is read from the model's cache, against a stand-in that caches and bills as Claude does."""

import asyncio
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.ai import hosted_explainer
from app.ai.anthropic_explainer import AnthropicExplainer
from app.ai.base import (
    AIUse,
    ChatRequest,
    Excerpt,
    FolderContext,
    FolderRequest,
    Kept,
    Level,
    ListChatRequest,
    ListContext,
    ListedPaper,
    PaperContext,
    SourcePaper,
    Task,
)
from app.ai.hosted_explainer import LIST_RENEWALS, with_turns
from app.ai.pricing import Tokens
from app.ai.savings import ACCEPTED, Savings
from app.cache_report import Row, recorded, report
from app.core.viewer import set_viewer
from app.db.models import ListMessage
from app.services.ai_costs import CostLog
from app.services.cross_paper import latest
from tests.cache_sim import CachingClaude

ANSWER = {"answer": "word " * 400}
PAPERS = [
    ListedPaper(str(n), f"Title {n}", ["Ada"], 2020, "V", "An abstract. " * 80) for n in range(40)
]
REVIEW = ListContext("review", "Q", PAPERS, "review:r")
FOLDER = FolderContext(
    "Mine",
    [SourcePaper(f"T{n}", ["A"], 2020, Excerpt(n, 1, n, ["So it is. " * 60])) for n in range(1, 9)],
    "folder:f",
)


class Clock:
    now = 1000.0


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> Clock:
    clock = Clock()
    monkeypatch.setattr(hosted_explainer.time, "monotonic", lambda: clock.now)
    return clock


def make(clock: Clock, *replies: dict[str, Any]) -> tuple[AnthropicExplainer, list[Tokens]]:
    uses: list[Tokens] = []

    async def record(use: AIUse) -> None:
        uses.append(use.tokens)

    explainer = AnthropicExplainer(
        CachingClaude(lambda: clock.now, *(replies or (ANSWER,))),  # type: ignore[arg-type]
        model="claude-opus-5-5",
        reader_model="claude-sonnet-5-6",
        effort="recommended",
        max_tokens=16000,
        record=record,
        savings=Savings(ACCEPTED),
    )
    return explainer, uses


def loading(kept: Kept) -> Callable[[], Awaitable[Kept]]:
    async def load() -> Kept:
        return kept

    return load


def in_list(said: str = "", must_answer: bool = False) -> ListChatRequest:
    return ListChatRequest(
        "Which first?", Level.GRAD, state="Kept: P2.", conversation=said, must_answer=must_answer
    )


def test_a_conversation_about_a_list_is_read_from_the_cache_too(clock: Clock) -> None:
    explainer, uses = make(clock)
    turns = [f"Reader: Question {n}?\n\nYou: {'Because. ' * 200}" for n in range(3)]

    async def run() -> None:
        for n in range(4):
            await explainer.list_chat(REVIEW, in_list("\n\n".join(turns[:n])))
            clock.now += 60

    asyncio.run(run())
    first, *_, third, fourth = uses
    assert first.cache_read == 0 and first.cache_write_1h == 0
    # The list and the earlier turns are read, and only the newest turn is written.
    assert fourth.cache_read == third.cache_read + third.cache_write_5m > first.cache_write_5m
    assert fourth.cache_write_5m < 600 and fourth.input < 200


def test_cutting_a_conversation_into_turns_changes_no_word() -> None:
    asked = (
        "<conversation>\nReader: A?\n\nYou: B.\n\nReader: C?\n\nYou: D.\n</conversation>\nNow: E?"
    )
    question = with_turns(asked)
    assert len(question.earlier) == 2
    assert "".join(question.earlier) + question.text == asked
    assert with_turns("Just this?").earlier == ()


def test_insisting_on_an_answer_keeps_the_list(clock: Clock) -> None:
    explainer, uses = make(clock, {"answer": ""}, ANSWER)

    async def run() -> None:
        await explainer.list_chat(REVIEW, in_list())
        assert (await explainer.list_chat(REVIEW, in_list(must_answer=True))).answer

    asyncio.run(run())
    assert len(uses) == 2 and uses[1].cache_read == uses[0].cache_write_5m > 0


def test_the_format_that_cannot_put_an_answer_off_is_the_last_resort(clock: Clock) -> None:
    explainer, uses = make(clock, {"answer": ""}, ANSWER)
    assert asyncio.run(explainer.list_chat(REVIEW, in_list(must_answer=True))).answer
    calls = explainer.keys.order()[0].client.calls  # type: ignore[attr-defined]
    formats = [call["output_config"]["format"]["schema"]["required"] for call in calls]
    assert "searches" in formats[0] and formats[1] == ["answer", "quotes", "papers"]


@pytest.mark.parametrize("kept", [REVIEW, FOLDER])
def test_a_list_is_renewed_only_so_often_after_a_question(
    clock: Clock, kept: ListContext | FolderContext
) -> None:
    explainer, uses = make(clock)

    async def ask() -> None:
        if isinstance(kept, FolderContext):
            await explainer.ask_folder(kept, FolderRequest("Is it?", Level.GRAD, []))
        else:
            await explainer.list_chat(kept, in_list())

    async def run() -> None:
        await explainer.keep_ready(kept.saved_as, loading(kept))
        assert not uses  # nobody has asked anything yet
        await ask()
        for _ in range(60):
            clock.now += 60
            await explainer.keep_ready(kept.saved_as, loading(kept))

    asyncio.run(run())
    renewals = uses[1:]
    assert len(renewals) == LIST_RENEWALS
    assert all(use.cache_read and not use.cache_write_5m for use in renewals)


def test_a_list_that_has_changed_is_not_loaded_again_for_nobody(clock: Clock) -> None:
    explainer, uses = make(clock)
    changed = ListContext("review", "Q", PAPERS[1:], "review:r")

    async def run() -> None:
        await explainer.list_chat(REVIEW, in_list())
        clock.now += 240
        await explainer.keep_ready("review:r", loading(changed))

    asyncio.run(run())
    assert len(uses) == 1


def test_the_next_paper_reads_the_instructions_from_the_cache(clock: Clock) -> None:
    explainer, uses = make(clock)

    async def run() -> None:
        for n in range(2):
            paper = PaperContext(f"p{n}", "T", ["A"], [(1, f"Paper {n}. " * 900)])
            await explainer.chat(paper, ChatRequest("What is it?", Level.GRAD))

    asyncio.run(run())
    assert uses[0].cache_read == 0 and uses[1].cache_read > 900


def test_the_start_of_the_history_moves_in_steps() -> None:
    messages = [ListMessage(role="user", content=str(n)) for n in range(60)]
    starts = [int(latest(messages[:n], 20)[0].content) for n in range(2, 61, 2)]
    assert sorted(set(starts)) == [0, 10, 20, 30, 40]
    assert all(len(latest(messages[:n], 20)) >= min(n, 20) for n in range(1, 61))


def test_only_what_is_there_can_be_kept_ready(client: TestClient) -> None:
    folder = client.post("/api/v1/folders", json={"name": "Mine"}).json()["id"]
    assert client.post(f"/api/v1/folders/{folder}/keep-ready").status_code == 204
    for path in ("reviews/x", "reading-maps/x", "folders/x"):
        assert client.post(f"/api/v1/{path}/keep-ready").status_code == 404


def test_the_report_says_what_the_cache_saved() -> None:
    rows = [
        Row("question", "claude-sonnet-5-6", 10, Tokens(0, 100_000, 0, 900_000, 5)),
        Row("question", "no-such-model", 1, Tokens(10)),
    ]
    said = report(rows)
    assert "90%" in said and "$0.34" in said and "$2.00" in said and "no-such" not in said
    assert report([]) == "No AI calls in this time."


def test_the_report_counts_calls_with_nobody_signed_in(client: TestClient) -> None:
    sessions = client.app.state.session_factory  # type: ignore[attr-defined]
    use = AIUse(Task.QUESTION, "claude-sonnet-5-6", Tokens(100, 0, 0, 900, 5), None)

    async def run() -> list[Row]:
        await CostLog(sessions).record(use)
        set_viewer(None)  # type: ignore[arg-type]
        async with sessions() as session:
            return await recorded(session, datetime.now(UTC) - timedelta(days=1))

    rows = asyncio.run(run())
    assert rows == [Row("question", "claude-sonnet-5-6", 1, Tokens(100, 0, 0, 900))]
