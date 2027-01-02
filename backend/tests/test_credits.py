"""Credits: what is counted, where it went, and extra ones on top of a plan."""

import asyncio
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, update

from app.ai.anthropic_explainer import AnthropicExplainer
from app.ai.base import AILimitError, AIUse, ChatRequest, Level, Task
from app.ai.overnight import Overnight, overnight
from app.ai.pricing import Tokens
from app.core.viewer import LOCAL_USER_ID, acting_as
from app.db.models import AICall, User
from app.services.ai_costs import CostLog
from app.services.plans import PLANS, PlanLimits, change_plan, month_of, start_trial
from tests.test_accounts import ADA, API
from tests.test_ai_costs import PAPER, SONNET, FakeClaude, _paper, _usage
from tests.test_hosting import on_plan, put_on_plan

# A thousand tokens written by Sonnet cost one cent, which is one credit.
ONE = 1_000


def _use(credits: int, task: Task = Task.QUESTION, paper_id: str | None = None) -> AIUse:
    return AIUse(task, SONNET, Tokens(output=credits * ONE), paper_id)


def _run(user_id: str, work: Callable[[], Awaitable[None]]) -> None:
    async def run() -> None:
        with acting_as(user_id):
            await work()

    asyncio.run(run())


def _signed(client: TestClient) -> dict[str, str]:
    found = client.post(f"{API}/account/sign-in", json=ADA)
    return {"Cookie": f"intuitread_session={found.cookies['intuitread_session']}"}


def _give(client: TestClient, user_id: str, credits: float) -> None:
    async def give() -> None:
        async with client.app.state.session_factory() as session:  # type: ignore[attr-defined]
            await session.execute(
                update(User).where(User.id == user_id).values(extra_credits=credits)
            )
            await session.commit()

    asyncio.run(give())


def test_plans_have_the_credits_their_budgets_pay_for() -> None:
    assert {name: plan.credits for name, plan in PLANS.items()} == {
        "free": 200,
        "plus": 800,
        "pro": 4000,
        "max": 4800,
        "team_plus": 1000,
        "team": 4500,
        "trial": 800,  # all of Plus's
    }
    assert PLANS["pro"].papers == 5 * PLANS["plus"].papers


def test_max_is_shown_only_to_those_still_on_it(client: TestClient) -> None:
    _, user_id = on_plan(client, "max")
    signed = _signed(client)

    def shown() -> list[str]:
        found = client.get(f"{API}/account/usage/history", headers=signed).json()
        return [plan["label"] for plan in found["plans"]]

    assert client.get(f"{API}/account/usage", headers=signed).json()["included"] == 4800
    assert shown() == ["Free", "Plus", "Pro", "Max", "Team Plus", "Team Pro"]
    put_on_plan(client, user_id, "pro")
    assert shown() == ["Free", "Plus", "Pro", "Team Plus", "Team Pro"]


def test_credits_are_counted_without_an_account_or_a_limit(client: TestClient) -> None:
    paper_id = _paper(client, "Paper One About Sparse")
    log = CostLog(client.app.state.session_factory)  # type: ignore[attr-defined]

    async def work() -> None:
        await log.record(_use(4, paper_id=paper_id))
        await log.record(_use(9, Task.GUIDE, paper_id))
        await log.record(_use(15, Task.REVIEW))
        await log.record(AIUse(Task.QUESTION, "local-model", Tokens(output=5), paper_id))

    _run(LOCAL_USER_ID, work)
    usage = client.get(f"{API}/account/usage").json()
    assert (usage["used"], usage["left"], usage["plan"]) == (28, None, None)
    assert usage["usd_per_credit"] == 0.01
    found = client.get(f"{API}/account/usage/history").json()
    assert [(t["task"], t["credits"]) for t in found["tasks"]] == [
        ("review", 15),
        ("guide", 9),
        ("question", 4),
    ]
    assert found["papers"] == [
        {"paper_id": paper_id, "title": "Paper One About Sparse", "credits": 13}
    ]
    assert (found["elsewhere"], found["uncounted"]) == (15, 1)
    assert sum(day["credits"] for day in found["days"]) == 28
    assert len(found["months"]) == 6 and found["months"][0]["credits"] == 28


def test_history_is_split_by_the_viewers_own_days_and_by_month(client: TestClient) -> None:
    log = CostLog(client.app.state.session_factory)  # type: ignore[attr-defined]
    start = datetime.now(UTC).replace(day=1, hour=0, minute=30, second=0, microsecond=0)

    async def work() -> None:
        await log.record(_use(3))
        await log.record(_use(5))
        async with client.app.state.session_factory() as session:  # type: ignore[attr-defined]
            first, second = (await session.scalars(select(AICall).order_by(AICall.cost_usd))).all()
            first.created_at = start
            second.created_at = start - timedelta(hours=1)
            await session.commit()

    _run(LOCAL_USER_ID, work)

    def history(offset: int) -> Any:
        return client.get(f"{API}/account/usage/history", params={"offset": offset}).json()

    # Half past midnight on the 1st in UTC is still the month before in Chicago. It counts for
    # this month, so it is shown on its first day.
    for offset in (0, -360):
        found = history(offset)
        assert found["days"] == [{"day": f"{start:%Y-%m-%d}", "credits": 3}]
        assert [month["credits"] for month in found["months"][:3]] == [3, 5, 0]
    assert client.get(f"{API}/account/usage/history?offset=9999").status_code == 422


def test_extra_credits_are_used_only_after_the_plans(client: TestClient) -> None:
    limits, user_id = on_plan(client, "free")
    state = client.app.state  # type: ignore[attr-defined]
    log = CostLog(state.session_factory, state.settings)
    signed = _signed(client)
    _give(client, user_id, 20)

    def usage() -> Any:
        found = client.get(f"{API}/account/usage", headers=signed).json()
        return found["used"], found["included"], found["extra"], found["left"]

    _run(user_id, lambda: log.record(_use(195)))
    assert usage() == (195, 200, 20, 25)
    # Five from the plan, seven of the extra ones.
    _run(user_id, lambda: log.record(_use(12)))
    assert usage() == (207, 200, 13, 13)
    _run(user_id, lambda: limits.allow("paper"))
    _run(user_id, lambda: log.record(_use(30)))
    assert usage() == (237, 200, 0, 0)

    async def refused() -> None:
        with pytest.raises(AILimitError, match="all 200 credits of the Free plan"):
            await limits.allow("paper")

    _run(user_id, refused)


def test_extra_credits_also_pay_for_papers_beyond_the_plan(client: TestClient) -> None:
    limits, user_id = on_plan(client, "free")

    async def work() -> None:
        for n in range(5):
            await limits.allow(f"paper{n}")
        with pytest.raises(AILimitError, match="5 new papers"):
            await limits.allow("one more")

    _run(user_id, work)
    _give(client, user_id, 1)
    _run(user_id, lambda: limits.allow("one more"))


def test_a_hosted_copy_does_not_say_what_a_credit_costs(client: TestClient) -> None:
    on_plan(client, "plus")
    signed = _signed(client)
    assert client.get(f"{API}/account/usage", headers=signed).json()["usd_per_credit"] is None
    client.cookies.clear()
    assert client.get(f"{API}/account/usage").status_code == 401


def _limited(claude: FakeClaude, client: TestClient, limits: PlanLimits) -> AnthropicExplainer:
    state = client.app.state  # type: ignore[attr-defined]
    return AnthropicExplainer(
        claude,  # type: ignore[arg-type]
        model=SONNET,
        effort="medium",
        max_tokens=16_000,
        record=CostLog(state.session_factory, state.settings).record,
        allow=limits.allow,
    )


def test_free_is_stopped_in_the_middle_of_an_answer(client: TestClient) -> None:
    limits, user_id = on_plan(client, "free")
    claude = FakeClaude()
    claude.usage = _usage(output_tokens=2_000)
    claude.stops = ["end_turn", "max_tokens"]
    explainer = _limited(claude, client, limits)
    state = client.app.state  # type: ignore[attr-defined]
    log = CostLog(state.session_factory, state.settings)

    async def work() -> None:
        await explainer.chat(PAPER, ChatRequest("q", Level.GRAD))
        assert claude.calls[0]["max_tokens"] == 16_000
        await log.record(_use(192))
        # Six credits are left, which is six thousand tokens less what the question takes.
        with pytest.raises(AILimitError, match="ran out of credits partway"):
            await explainer.chat(PAPER, ChatRequest("q", Level.GRAD))
        assert 3_000 < claude.calls[1]["max_tokens"] < 6_000
        await log.record(_use(3))
        with pytest.raises(AILimitError, match="too few credits left"):
            await limits_and_ask()
        assert len(claude.calls) == 2  # not asked: there was no room for an answer

    async def limits_and_ask() -> None:
        await log.record(AIUse(Task.QUESTION, SONNET, Tokens(output=900)))
        await explainer.chat(PAPER, ChatRequest("q", Level.GRAD))

    _run(user_id, work)


def test_calls_made_together_do_not_each_get_the_last_credits(client: TestClient) -> None:
    limits, user_id = on_plan(client, "free")
    log = CostLog(client.app.state.session_factory)  # type: ignore[attr-defined]

    async def work() -> None:
        await log.record(_use(190))
        first, second = await limits.allow(None), await limits.allow(None)
        assert first and second
        assert first.left() == pytest.approx(0.10)
        first.hold(0.06)
        assert second.left() == pytest.approx(0.04)
        first.hold(-0.06)
        assert second.left() == pytest.approx(0.10)

    _run(user_id, work)


def test_a_paid_plan_finishes_the_answer_it_began(client: TestClient) -> None:
    limits, user_id = on_plan(client, "plus")
    claude = FakeClaude()
    explainer = _limited(claude, client, limits)
    log = CostLog(client.app.state.session_factory)  # type: ignore[attr-defined]

    async def work() -> None:
        await log.record(_use(524))
        assert (await explainer.chat(PAPER, ChatRequest("q", Level.GRAD))).answer
        assert claude.calls[0]["max_tokens"] == 16_000

    _run(user_id, work)


def test_free_cannot_leave_more_for_the_night_than_it_can_pay_for(
    client: TestClient, tmp_path: Path
) -> None:
    limits, user_id = on_plan(client, "free")
    claude = FakeClaude()
    explainer = _limited(claude, client, limits)
    log = CostLog(client.app.state.session_factory)  # type: ignore[attr-defined]

    async def work() -> None:
        await log.record(_use(199))
        await log.record(AIUse(Task.QUESTION, SONNET, Tokens(output=900)))
        with (
            overnight(Overnight(tmp_path / "night.json")),
            pytest.raises(AILimitError, match="too few credits left"),
        ):
            await explainer.chat(PAPER, ChatRequest("q", Level.GRAD))
        assert not claude.calls

    _run(user_id, work)


def _day(text: str) -> datetime:
    return datetime.fromisoformat(text).replace(tzinfo=UTC)


@pytest.mark.parametrize(
    ("since", "now", "start", "after"),
    [
        (None, "2027-02-10T08:00", "2027-02-01", "2027-03-01"),
        (None, "2026-12-31T23:59", "2026-12-01", "2027-01-01"),
        # Up to the minute it was paid for, it is still the month before.
        ("2027-01-15T10:30", "2027-02-15T10:29", "2027-01-15T10:30", "2027-02-15T10:30"),
        ("2027-01-15T10:30", "2027-02-15T10:30", "2027-02-15T10:30", "2027-03-15T10:30"),
        # From the 31st: the last day of a short month, and the 31st again after it.
        ("2027-01-31", "2027-02-27", "2027-01-31", "2027-02-28"),
        ("2027-01-31", "2027-02-28", "2027-02-28", "2027-03-31"),
        ("2027-01-31", "2027-04-02", "2027-03-31", "2027-04-30"),
        ("2027-10-31", "2028-02-29", "2028-02-29", "2028-03-31"),
        # A yearly plan has months too.
        ("2027-06-20", "2028-05-25", "2028-05-20", "2028-06-20"),
    ],
)
def test_a_month_is_counted_from_the_day_the_plan_began(
    since: str | None, now: str, start: str, after: str
) -> None:
    assert month_of(_day(now), since and _day(since)) == (_day(start), _day(after))


def _change(client: TestClient, user_id: str, plan: str, now: datetime) -> None:
    async def change() -> None:
        async with client.app.state.session_factory() as session:  # type: ignore[attr-defined]
            change_plan(await session.get_one(User, user_id), plan, now)
            await session.commit()

    asyncio.run(change())


def _calls_were_at(client: TestClient, moment: datetime) -> None:
    async def move() -> None:
        async with client.app.state.session_factory() as session:  # type: ignore[attr-defined]
            await session.execute(update(AICall).values(created_at=moment))
            await session.commit()

    asyncio.run(move())


def test_one_payment_gives_one_set_of_credits(client: TestClient) -> None:
    limits, user_id = on_plan(client, "free")
    log = CostLog(client.app.state.session_factory)  # type: ignore[attr-defined]
    signed = _signed(client)
    now = datetime.now(UTC)

    def usage() -> dict[str, Any]:
        found = client.get(f"{API}/account/usage", headers=signed).json()
        return {key: found[key] for key in ("plan", "used", "papers")} | {
            "renews": datetime.fromisoformat(found["renews_at"])
        }

    async def use() -> None:
        await limits.allow("paper")
        await log.record(_use(150))

    # Free's use is not taken from the plan that is paid for.
    _run(user_id, use)
    _calls_were_at(client, now - timedelta(minutes=1))
    joined = now - timedelta(seconds=30)
    _change(client, user_id, "pro", joined)
    assert usage()["used"] == 0
    assert usage()["renews"] == month_of(now, joined)[1]

    # Another paid plan goes on with the same month and what was used in it.
    _run(user_id, use)
    _change(client, user_id, "max", now)
    assert usage() == {"plan": "Max", "used": 150, "papers": 1, "renews": month_of(now, joined)[1]}
    _change(client, user_id, "max", now)
    assert usage()["used"] == 150
    # Back on Free, what was used this month counts there too.
    _change(client, user_id, "free", now)
    assert usage()["renews"] == month_of(now)[1]


def test_credits_start_again_a_month_after_the_plan_began_and_not_on_the_1st(
    client: TestClient,
) -> None:
    limits, user_id = on_plan(client, "free")
    log = CostLog(client.app.state.session_factory)  # type: ignore[attr-defined]
    signed = _signed(client)
    now = datetime.now(UTC)
    pro = int(PLANS["pro"].credits)

    def left() -> float:
        found = client.get(f"{API}/account/usage", headers=signed).json()
        return float(found["left"])

    async def use_all() -> None:
        await log.record(_use(pro))

    async def refused() -> None:
        with pytest.raises(AILimitError, match="start again on"):
            await limits.allow("paper")

    async def allowed() -> None:
        await limits.allow("paper")

    # Joined 20 days ago: whatever the calendar says, it is still the month that was paid for.
    _change(client, user_id, "pro", now - timedelta(days=20))
    _run(user_id, use_all)
    _calls_were_at(client, now - timedelta(days=19))
    assert left() == 0
    _run(user_id, refused)
    # Once a month has passed there is a new set.
    _change(client, user_id, "free", now)
    _change(client, user_id, "pro", now - timedelta(days=40))
    _calls_were_at(client, now - timedelta(days=39))
    assert left() == pro
    _run(user_id, allowed)
    found = client.get(f"{API}/account/usage/history", headers=signed).json()
    assert [month["credits"] for month in found["months"][:3]] == [0, pro, 0]
    began = month_of(now, now - timedelta(days=40))[0]
    assert found["months"][0]["month"] == f"{began:%Y-%m-%d}"


def _try_plus(client: TestClient, user_id: str, now: datetime) -> bool:
    async def start() -> bool:
        async with client.app.state.session_factory() as session:  # type: ignore[attr-defined]
            started = await start_trial(session, await session.get_one(User, user_id), now)
            await session.commit()
            return started

    return asyncio.run(start())


def test_a_trial_is_a_month_of_plus_and_then_free_again(client: TestClient) -> None:
    limits, user_id = on_plan(client, "free")
    log = CostLog(client.app.state.session_factory)  # type: ignore[attr-defined]
    signed = _signed(client)
    now = datetime.now(UTC)
    plus = PLANS["plus"]

    def usage() -> dict[str, Any]:
        return dict(client.get(f"{API}/account/usage", headers=signed).json())

    def plans() -> list[str]:
        found = client.get(f"{API}/account/usage/history", headers=signed).json()["plans"]
        return [plan["label"] for plan in found]

    assert usage()["trial"] is False
    began = now - timedelta(days=10)
    assert _try_plus(client, user_id, began)
    found = usage()
    assert (found["plan"], found["trial"]) == ("Plus trial", True)
    assert (found["included"], found["papers_included"]) == (plus.credits, plus.papers)
    assert datetime.fromisoformat(found["renews_at"]) == month_of(now, began)[1]
    assert "Plus trial" in plans()

    async def use_all() -> None:
        await log.record(_use(plus.credits))
        with pytest.raises(AILimitError, match="Plus trial, which ends on .* Then you are on Free"):
            await limits.allow(None)

    _run(user_id, use_all)

    # Over by itself, a month after it began.
    async def began_long_ago() -> None:
        async with client.app.state.session_factory() as session:  # type: ignore[attr-defined]
            await session.execute(update(User).values(plan_since=now - timedelta(days=32)))
            await session.commit()

    asyncio.run(began_long_ago())
    found = usage()
    assert (found["plan"], found["trial"]) == ("Free", False)
    assert found["included"] == PLANS["free"].credits
    assert datetime.fromisoformat(found["renews_at"]) == month_of(now)[1]
    assert "Plus trial" not in plans()


def test_there_is_one_trial(client: TestClient) -> None:
    _, user_id = on_plan(client, "free")
    now = datetime.now(UTC)
    assert _try_plus(client, user_id, now - timedelta(days=40))
    assert not _try_plus(client, user_id, now)
    _change(client, user_id, "free", now)
    assert not _try_plus(client, user_id, now)

    # Paying during a trial starts a month of its own.
    paid = User(plan="trial", plan_since=now - timedelta(days=5), trial_used=True)
    change_plan(paid, "pro", now)
    assert (paid.plan, paid.plan_since) == ("pro", now)


def test_no_trial_after_a_paid_plan(client: TestClient) -> None:
    _, user_id = on_plan(client, "free")
    now = datetime.now(UTC)
    _change(client, user_id, "max", now)
    assert not _try_plus(client, user_id, now)
    _change(client, user_id, "free", now)
    assert not _try_plus(client, user_id, now)
