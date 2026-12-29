"""Credits: what is counted, where it went, and extra ones on top of a plan."""

import asyncio
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, update

from app.ai.base import AILimitError, AIUse, Task
from app.ai.pricing import Tokens
from app.core.viewer import LOCAL_USER_ID, acting_as
from app.db.models import AICall, User
from app.services.ai_costs import CostLog
from app.services.plans import PLANS
from tests.test_accounts import ADA, API
from tests.test_ai_costs import SONNET, _paper
from tests.test_hosting import on_plan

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
        "free": 100,
        "plus": 525,
        "pro": 1155,
        "max": 3063,
        "enterprise": 1750,
    }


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

    _run(user_id, lambda: log.record(_use(95)))
    assert usage() == (95, 100, 20, 25)
    # Five from the plan, seven of the extra ones.
    _run(user_id, lambda: log.record(_use(12)))
    assert usage() == (107, 100, 13, 13)
    _run(user_id, lambda: limits.allow("paper"))
    _run(user_id, lambda: log.record(_use(30)))
    assert usage() == (137, 100, 0, 0)

    async def refused() -> None:
        with pytest.raises(AILimitError, match="all 100 credits of the Free plan"):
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
