"""What a hosted copy adds: invitations, emails, plans, and refusing to start when it isn't safe."""

import asyncio
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import update

from app.ai.base import AILimitError, Task
from app.ai.pricing import Tokens
from app.core.config import AccountsMode, AppEnvironment, Settings, SignUps
from app.core.viewer import acting_as
from app.db.models import User
from app.main import create_app
from app.services.ai_costs import CostLog
from app.services.plans import PLANS, PlanLimits
from tests.test_accounts import ADA, API, BO, sign_up

HOSTED: dict[str, Any] = {
    "app_env": AppEnvironment.PRODUCTION,
    "accounts": AccountsMode.ON,
    "own_model_enabled": False,
    "database_url": "postgresql+asyncpg://intuitread:long-and-random@database/intuitread",
    "cors_origins": ["https://read.example.org"],
}


@pytest.mark.parametrize(
    ("change", "why"),
    [
        ({"accounts": AccountsMode.AUTO}, "ACCOUNTS"),
        ({"own_model_enabled": True}, "OWN_MODEL_ENABLED"),
        ({"database_url": "postgresql+asyncpg://intuitread:intuitread@db/x"}, "password"),
        ({"cors_origins": ["http://read.example.org"]}, "https"),
        ({"smtp_host": "mail.example.org"}, "MAIL_FROM"),
    ],
)
def test_it_does_not_start_while_unsafe(
    settings: Settings, change: dict[str, Any], why: str
) -> None:
    with pytest.raises(RuntimeError, match=why):
        create_app(settings.model_copy(update=HOSTED | change))


def test_a_hosted_copy_keeps_its_routes_and_metrics_to_itself(settings: Settings) -> None:
    hosted = TestClient(create_app(settings.model_copy(update=HOSTED)))
    for path in ("/docs", "/openapi.json", "/metrics"):
        assert hosted.get(path).status_code == 404
    assert hosted.get(f"{API}/health").status_code == 200


# Invitations and emails -------------------------------------------------------------------------


class Sent(list[tuple[str, str, str]]):
    on = True

    async def send(self, to: str, subject: str, text: str) -> bool:
        self.append((to, subject, text))
        return True


@pytest.fixture
def mail(client: TestClient) -> Iterator[Sent]:
    sent = Sent()
    client.app.state.mailer = sent  # type: ignore[attr-defined]
    yield sent


def invite(client: TestClient, email: str) -> str:
    async def make() -> str:
        state = client.app.state  # type: ignore[attr-defined]
        async with state.session_factory() as session:
            token: str = await state.accounts.make_invite(session, email)
            return token

    return asyncio.run(make())


def test_only_invited_people_make_an_account(client: TestClient) -> None:
    client.app.state.settings.sign_ups = SignUps.INVITED  # type: ignore[attr-defined]
    assert client.get(f"{API}/account").json()["invited_only"]
    refused = client.post(f"{API}/account/sign-up", json=ADA)
    assert refused.status_code == 422 and "invitation" in refused.json()["detail"]

    token = invite(client, "ADA@example.org")
    shown = client.post(f"{API}/account/invitation", json={"token": token})
    assert shown.json() == {"email": "ada@example.org", "team": None, "has_account": False}
    other = client.post(f"{API}/account/sign-up", json=BO | {"invitation": token})
    assert other.status_code == 422 and "ada@example.org" in other.json()["detail"]
    sign_up(client, ADA | {"invitation": token})
    # It works once.
    assert client.post(f"{API}/account/invitation", json={"token": token}).status_code == 404


def test_a_forgotten_password(client: TestClient, mail: Sent) -> None:
    sign_up(client, ADA)
    client.cookies.clear()
    assert client.get(f"{API}/account").json()["sends_mail"]
    for email in ("ada@example.org", "nobody@example.org"):
        assert client.post(f"{API}/account/forgot", json={"email": email}).status_code == 204
    [(to, _, text)] = mail
    assert to == "ada@example.org"
    token = text.split("/reset#")[1].split()[0]
    new = {"token": token, "password": "a new password"}
    assert client.post(f"{API}/account/reset", json=new).status_code == 200


def test_nobody_is_sent_many_emails(client: TestClient, mail: Sent) -> None:
    sign_up(client, ADA)
    asked = [
        client.post(f"{API}/account/forgot", json={"email": ADA["email"]}).status_code
        for _ in range(4)
    ]
    assert asked == [204, 204, 204, 429] and len(mail) == 3


# Plans ------------------------------------------------------------------------------------------


def put_on_plan(client: TestClient, user_id: str, plan: str) -> None:
    async def change() -> None:
        async with client.app.state.session_factory() as session:  # type: ignore[attr-defined]
            await session.execute(update(User).where(User.id == user_id).values(plan=plan))
            await session.commit()

    asyncio.run(change())


def on_plan(client: TestClient, plan: str) -> tuple[PlanLimits, str]:
    """The limits of a hosted copy, for someone on this plan."""
    state = client.app.state  # type: ignore[attr-defined]
    user_id: str = sign_up(client, ADA)["user"]["id"]
    put_on_plan(client, user_id, plan)
    state.settings.app_env = AppEnvironment.PRODUCTION
    return PlanLimits(state.settings, state.session_factory), user_id


def test_a_plan_counts_new_papers_only(client: TestClient) -> None:
    limits, user_id = on_plan(client, "free")

    async def work() -> None:
        with acting_as(user_id):
            for n in range(PLANS["free"].papers):
                await limits.allow(f"paper{n}")
                await limits.allow(f"paper{n}")
            with pytest.raises(AILimitError, match="5 new papers"):
                await limits.allow("one more")
            await limits.allow("paper0")
            await limits.allow(None)

    asyncio.run(work())


def test_a_plan_has_a_most_it_can_cost(client: TestClient) -> None:
    limits, user_id = on_plan(client, "free")
    log = CostLog(client.app.state.session_factory)  # type: ignore[attr-defined]

    async def work() -> None:
        from app.ai.base import AIUse

        with acting_as(user_id):
            await limits.allow("paper")
            await log.record(AIUse(Task.MAP, "claude-opus-5-5", Tokens(input=1_000_000)))
            with pytest.raises(AILimitError, match="Free plan"):
                await limits.allow("paper")

    asyncio.run(work())


def test_nothing_is_limited_on_ones_own_computer(client: TestClient) -> None:
    limits, user_id = on_plan(client, "free")
    client.app.state.settings.app_env = AppEnvironment.DEVELOPMENT  # type: ignore[attr-defined]

    async def work() -> None:
        with acting_as(user_id):
            for n in range(20):
                await limits.allow(f"paper{n}")

    asyncio.run(work())
    assert client.get(f"{API}/account/usage").json()["papers_included"] is None


def test_free_has_no_draft_checks(client: TestClient) -> None:
    _, user_id = on_plan(client, "free")
    sign_in = client.post(f"{API}/account/sign-in", json=ADA)
    signed = {"Cookie": f"intuitread_session={sign_in.cookies['intuitread_session']}"}
    draft = {"text": "Attention replaced recurrence in most of the models."}

    def start() -> Any:
        return client.post(f"{API}/manuscripts", json=draft, headers=signed)

    def included() -> Any:
        return client.get(f"{API}/account/usage", headers=signed).json()["draft_checks"]

    refused = start()
    assert refused.status_code == 403 and "Plus plan" in refused.json()["detail"]
    assert included() is False
    assert client.get(f"{API}/manuscripts", headers=signed).json() == []
    for plan in ("plus", "pro", "max", "enterprise"):
        put_on_plan(client, user_id, plan)
        assert start().status_code == 202 and included() is True

    put_on_plan(client, user_id, "free")
    client.app.state.settings.app_env = AppEnvironment.DEVELOPMENT  # type: ignore[attr-defined]
    assert start().status_code == 202 and included() is True
