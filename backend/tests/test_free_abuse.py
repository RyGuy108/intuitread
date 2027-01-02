"""What keeps bots from running up a bill on the Free plan of a hosted copy."""

# ruff: noqa: F401, F811

import asyncio
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import select

from app.ai.anthropic_explainer import AnthropicExplainer
from app.ai.base import AILimitError, AIUse, ChatRequest, Level, Task
from app.ai.overnight import Overnight, overnight
from app.ai.pricing import Tokens, cost_usd
from app.core.config import AIProviderName, AppEnvironment, SignUps
from app.core.viewer import acting_as
from app.db.models import AICall, FreeUse, UsedAllowance, User
from app.main import create_app
from app.services.ai_costs import CostLog
from app.services.bot_check import BotCheck
from app.services.mailboxes import is_throwaway, mailbox_of
from app.services.plans import PlanLimits
from tests.test_accounts import API, BO
from tests.test_ai_costs import OPUS, PAPER, SONNET, FakeClaude, _usage
from tests.test_credits import _give, _run, _try_plus, _use
from tests.test_hosting import HOSTED, Sent, invite, mail, on_plan, put_on_plan
from tests.test_sign_in import FakeGoogle, code_in, google, run_sql

HOST = {"Origin": "https://testserver"}


@pytest.fixture
def hosted(client: TestClient, mail: Sent) -> TestClient:
    client.app.state.settings.app_env = AppEnvironment.PRODUCTION  # type: ignore[attr-defined]
    client.base_url = "https://testserver"  # its cookies are only for https
    return client


def ask(client: TestClient, email: str, **more: str) -> httpx.Response:
    client.cookies.clear()
    who = {"name": "Someone", "email": email, "password": "correct horse"}
    found: httpx.Response = client.post(f"{API}/account/sign-up", json=who | more)
    return found


def finish(client: TestClient, mail: Sent, asked: httpx.Response) -> httpx.Response:
    assert asked.status_code == 202, asked.text
    sent = {"ticket": asked.json()["email_check"], "code": code_in(mail)}
    found: httpx.Response = client.post(f"{API}/account/email-check", json=sent)
    return found


def make(client: TestClient, mail: Sent, email: str) -> str:
    made = finish(client, mail, ask(client, email))
    assert made.status_code == 200, made.text
    user_id: str = made.json()["user"]["id"]
    return user_id


def tools(client: TestClient) -> tuple[PlanLimits, CostLog]:
    state = client.app.state  # type: ignore[attr-defined]
    return (
        PlanLimits(state.settings, state.session_factory),
        CostLog(state.session_factory, state.settings),
    )


def spend(client: TestClient, user_id: str, credits: int) -> None:
    _, log = tools(client)

    async def work() -> None:
        await log.record(_use(credits))

    _run(user_id, work)


def refused(client: TestClient, user_id: str) -> str | None:
    """Why this person can't use the AI now, if so."""
    limits, _ = tools(client)
    why: list[str] = []

    async def work() -> None:
        try:
            await limits.allow(None)
        except AILimitError as error:
            why.append(str(error))

    _run(user_id, work)
    return why[0] if why else None


# The cap on Free altogether --------------------------------------------------------------------


@pytest.mark.parametrize(
    ("limit", "again"),
    [("free_daily_budget_usd", "tomorrow"), ("free_monthly_budget_usd", "on ")],
)
def test_free_stops_for_everyone_and_paid_plans_go_on(
    hosted: TestClient, mail: Sent, limit: str, again: str
) -> None:
    setattr(hosted.app.state.settings, limit, 1.0)  # type: ignore[attr-defined]
    ada, bo = make(hosted, mail, "ada@example.org"), make(hosted, mail, "bo@example.org")
    spend(hosted, ada, 60)
    assert refused(hosted, bo) is None
    spend(hosted, bo, 45)
    for user_id in (ada, bo):
        why = refused(hosted, user_id)
        assert why and f"back {again}" in why
    # Extra credits were given to someone; a plan is paid for.
    _give(hosted, ada, 10)
    assert refused(hosted, ada) is None
    put_on_plan(hosted, bo, "pro")
    assert refused(hosted, bo) is None
    # What a paid plan costs is not Free's.
    before = run_sql(hosted, select(FreeUse.usd))
    spend(hosted, bo, 50)
    assert run_sql(hosted, select(FreeUse.usd)) == before == [(pytest.approx(1.05),)]


def test_deleting_an_account_does_not_take_its_cost_off_the_cap(
    hosted: TestClient, mail: Sent
) -> None:
    ada = make(hosted, mail, "ada@example.org")
    spend(hosted, ada, 150)
    gone = hosted.post(f"{API}/account/delete", json={"password": "correct horse"})
    assert gone.status_code == 204, gone.text
    assert run_sql(hosted, select(AICall.id)) == []
    assert run_sql(hosted, select(FreeUse.usd)) == [(pytest.approx(1.5),)]
    # Nor does it give a new allowance, by any address of the mailbox.
    again = make(hosted, mail, "ada+new@example.org")
    usage = hosted.get(f"{API}/account/usage").json()
    assert (usage["used"], usage["left"]) == (150, 50)
    spend(hosted, again, 50)
    assert "all 200 credits" in (refused(hosted, again) or "")
    hosted.post(f"{API}/account/delete", json={"password": "correct horse"})
    assert run_sql(hosted, select(UsedAllowance.usd)) == [(pytest.approx(2.0),)]


def test_an_answer_gets_no_more_than_is_left_for_everyone(hosted: TestClient, mail: Sent) -> None:
    hosted.app.state.settings.free_daily_budget_usd = 0.06  # type: ignore[attr-defined]
    ada = make(hosted, mail, "ada@example.org")
    limits, log = tools(hosted)
    claude = FakeClaude()
    claude.stops = ["max_tokens"]
    explainer = AnthropicExplainer(
        claude,  # type: ignore[arg-type]
        model=OPUS,
        reader_model=SONNET,
        effort="medium",
        max_tokens=16_000,
        record=log.record,
        allow=limits.allow,
    )

    async def work() -> None:
        with pytest.raises(AILimitError, match="taking a break"):
            await explainer.chat(PAPER, ChatRequest("q", Level.GRAD))
        assert claude.calls[0]["max_tokens"] < 6_000

    _run(ada, work)


# Answers that are cut short --------------------------------------------------------------------


@pytest.mark.parametrize("night", ["none", "app closed", "review deleted"])
def test_leaving_before_an_answer_is_done_is_counted(tmp_path: Path, night: str) -> None:
    uses: list[AIUse] = []

    async def record(use: AIUse) -> None:
        await asyncio.sleep(0)
        uses.append(use)

    claude = FakeClaude()
    explainer = AnthropicExplainer(
        claude,  # type: ignore[arg-type]
        model=OPUS,
        reader_model=SONNET,
        effort="medium",
        max_tokens=16_000,
        record=record,
    )

    async def sent(**_: Any) -> Any:
        return SimpleNamespace(id="batch")

    async def still(_: str) -> Any:
        return SimpleNamespace(processing_status="in_progress")

    claude.beta.messages.batches = SimpleNamespace(create=sent, retrieve=still)

    async def work() -> None:
        claude.begin = asyncio.Event()
        batches = None if night == "none" else Overnight(tmp_path / "review.json")
        with overnight(batches):
            task = asyncio.create_task(explainer.chat(PAPER, ChatRequest("q", Level.GRAD)))
        await asyncio.sleep(0.05)
        task.cancel()
        if night == "review deleted":
            Overnight(tmp_path / "review.json").finish()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(work())
    if night == "app closed":  # it is taken up again, and counted then
        assert uses == []
        return
    [use] = uses
    assert use.tokens.prompt > 0 and use.tokens.output > 0
    assert use.batch is (night == "review deleted")


# One account for each mailbox ------------------------------------------------------------------


def test_mailboxes() -> None:
    same = ["ada.l@gmail.com", "a.d.a.l+x@Gmail.com", "adal@googlemail.com"]
    assert len({mailbox_of(email) for email in same}) == 1
    assert mailbox_of("a.b@example.org") != mailbox_of("ab@example.org")
    assert is_throwaway("x@mailinator.com") and is_throwaway("x@some.mailinator.com")
    for kept in ("x@gmail.com", "x@utexas.edu", "x@proton.me", "x@icloud.com", "x@qq.com"):
        assert not is_throwaway(kept)


def test_one_mailbox_makes_one_account(hosted: TestClient, mail: Sent) -> None:
    first, second = ask(hosted, "ada.l@gmail.com"), None
    second = ask(hosted, "adal+2@gmail.com")
    later = {"ticket": second.json()["email_check"], "code": code_in(mail)}
    mail.pop()
    assert finish(hosted, mail, first).status_code == 200
    # Also when both codes were asked for before either was used.
    hosted.cookies.clear()
    assert "mailbox" in hosted.post(f"{API}/account/email-check", json=later).json()["detail"]
    assert "mailbox" in ask(hosted, "a.dal@googlemail.com").json()["detail"]
    assert "throwaway" in ask(hosted, "ada@mailinator.com").json()["detail"]


def test_a_changed_address_does_not_free_the_mailbox(hosted: TestClient, mail: Sent) -> None:
    make(hosted, mail, "ada@example.org")
    change = {"email": "ada@elsewhere.org", "password": "correct horse"}
    ticket = hosted.post(f"{API}/account/email", json=change).json()["email_check"]
    sent = {"ticket": ticket, "code": code_in(mail)}
    assert hosted.post(f"{API}/account/email-check", json=sent).status_code == 200
    assert "mailbox" in ask(hosted, "ada@example.org").json()["detail"]


def test_ones_own_computer_has_none_of_this(client: TestClient, mail: Sent) -> None:
    client.app.state.accounts._made_from._limit = 1  # type: ignore[attr-defined]
    for email in ("ada@gmail.com", "ada+2@gmail.com", "ada@mailinator.com"):
        make(client, mail, email)
    assert run_sql(client, select(User.mailbox).where(User.email.is_not(None))) == [(None,)] * 3


# Many accounts from one place ------------------------------------------------------------------


def test_a_network_makes_so_many_accounts_in_a_day(hosted: TestClient, mail: Sent) -> None:
    state = hosted.app.state  # type: ignore[attr-defined]
    state.accounts._made_from._limit = 2
    token = invite(hosted, "cy@example.org")
    make(hosted, mail, "ada@example.org")
    make(hosted, mail, "bo@example.org")
    full = ask(hosted, "cy@example.org")
    assert full.status_code == 429 and "your network" in full.json()["detail"]
    # Whoever runs the copy can still invite people.
    assert ask(hosted, "cy@example.org", invitation=token).status_code == 201


def test_a_teams_invitation_does_not_stand_in_for_the_code(hosted: TestClient, mail: Sent) -> None:
    hosted.app.state.settings.sign_ups = SignUps.INVITED  # type: ignore[attr-defined]
    token = invite(hosted, "ada@example.org")
    assert ask(hosted, "ada@example.org", invitation=token).status_code == 201
    team = hosted.post(f"{API}/teams", json={"name": "Lab"}).json()
    made = hosted.post(f"{API}/teams/{team['id']}/invites", json={"email": BO["email"]})
    token = made.json()["link"].split("#")[1]
    asked = ask(hosted, BO["email"], invitation=token)
    assert "user" not in asked.json() or asked.json()["user"] is None
    assert finish(hosted, mail, asked).status_code == 200
    assert [t["name"] for t in hosted.get(f"{API}/teams").json()] == ["Lab"]


# Bots ------------------------------------------------------------------------------------------


@pytest.mark.parametrize("answer", ["passed", "failed", "down"])
def test_the_check_for_bots(hosted: TestClient, mail: Sent, answer: str) -> None:
    state = hosted.app.state  # type: ignore[attr-defined]
    state.settings.turnstile_site_key = "site"
    state.settings.turnstile_secret_key = SecretStr("secret")
    asked: list[bytes] = []

    def cloudflare(request: httpx.Request) -> httpx.Response:
        asked.append(request.content)
        if answer == "down":
            return httpx.Response(503)
        return httpx.Response(200, json={"success": answer == "passed", "error-codes": []})

    http = httpx.AsyncClient(transport=httpx.MockTransport(cloudflare))
    state.bot_check = BotCheck(state.settings, http)
    assert hosted.get(f"{API}/account").json()["bot_check"] == "site"
    assert "not a bot" in ask(hosted, "ada@example.org").json()["detail"] and not asked
    found = ask(hosted, "ada@example.org", bot_check="token")
    assert found.status_code == (202 if answer == "passed" else 422)
    assert b"secret=secret&response=token" in asked[0]


@pytest.mark.parametrize(
    ("change", "why"),
    [
        ({"turnstile_site_key": "site"}, "TURNSTILE_SECRET_KEY"),
        (
            {"ai_provider": AIProviderName.ANTHROPIC, "anthropic_model": "claude-unheard-of"},
            "price of claude-unheard-of",
        ),
    ],
)
def test_it_does_not_start_with_a_hole_in_the_limits(
    client: TestClient, change: dict[str, Any], why: str
) -> None:
    settings = client.app.state.settings  # type: ignore[attr-defined]
    with pytest.raises(RuntimeError, match=why):
        create_app(settings.model_copy(update=HOSTED | change))


def test_an_account_made_again_gets_no_second_trial(hosted: TestClient, mail: Sent) -> None:
    now = datetime.now(UTC)
    assert _try_plus(hosted, make(hosted, mail, "ada@gmail.com"), now)
    hosted.post(f"{API}/account/delete", json={"password": "correct horse"})
    assert not _try_plus(hosted, make(hosted, mail, "a.da+2@gmail.com"), now)
    assert _try_plus(hosted, make(hosted, mail, "bo@gmail.com"), now)
