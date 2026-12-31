"""The API keys of a team on the Team plan: who may see and change them, and when they pay."""

import asyncio
import json
import logging
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import func, select

from app.ai.base import (
    AILimitError,
    AIProviderError,
    AIUse,
    ChatRequest,
    ConceptRequest,
    Level,
    Task,
)
from app.ai.pricing import Tokens
from app.core.config import AIProviderName, Settings
from app.core.viewer import acting_as
from app.db.models import AICall, FreeUse, PaperStart, TeamKey
from app.main import create_app
from app.services.ai_costs import CostLog
from tests.conftest import _create_schema
from tests.test_accounts import ADA, API, BO, sign_in, sign_up
from tests.test_chatgpt import ASTRA, PAPER
from tests.test_hosting import HOSTED, invite, put_on_plan
from tests.test_keys import ATHARV, RYAN, TwoAccounts

SERVER_KEY = "sk-env-secret"
SECRET = "a-long-secret-only-for-these-tests-0123456789"
CY = {"name": "Cy", "email": "cy@example.org", "password": "correct staple"}


@pytest.fixture
def server() -> TwoAccounts:
    found = TwoAccounts()
    found.text = json.dumps({"answer": "It weighs words.", "builds_on": []})
    return found


def hosted(settings: Settings, server: TwoAccounts, **more: Any) -> TestClient:
    changed = HOSTED | {
        "database_url": settings.database_url,
        "ai_provider": AIProviderName.OPENAI,
        "openai_api_key": SecretStr(SERVER_KEY),
        "team_keys_secret": SecretStr(SECRET),
    }
    if not Path(settings.database_url.split("///")[1]).exists():
        asyncio.run(_create_schema(settings.database_url))
    app = create_app(settings.model_copy(update=changed | more), hosted_http=server.http())
    return TestClient(
        app, base_url="https://testserver", headers={"Origin": "https://read.example.org"}
    )


@pytest.fixture
def app(settings: Settings, server: TwoAccounts) -> TestClient:
    return hosted(settings, server)


@pytest.fixture
def lab(app: TestClient) -> dict[str, str]:
    """Ada's team, on the Team plan, with Bo in it. Cy, on Free, is not. Ada is signed in."""
    cy = sign_up(app, CY | {"invitation": invite(app, CY["email"])})["user"]["id"]
    ada = sign_up(app, ADA | {"invitation": invite(app, "ada@example.org")})["user"]["id"]
    put_on_plan(app, ada, "team")
    team = app.post(f"{API}/teams", json={"name": "Lab"}).json()["id"]
    invited = app.post(f"{API}/teams/{team}/invites", json={"email": BO["email"]}).json()
    token = invited["link"].split("/join#")[1]
    bo = sign_up(app, BO | {"invitation": token})["user"]["id"]
    sign_in(app, ADA)
    on = app.put(f"{API}/teams/{team}/members/{bo}/ai", json={"uses_ai": True})
    assert on.status_code == 200, on.text
    return {"team": team, "ada": ada, "bo": bo, "cy": cy, "url": f"{API}/teams/{team}/keys"}


def add(app: TestClient, lab: dict[str, str], name: str, key: str) -> Any:
    return app.post(lab["url"], json={"name": name, "api_key": key})


def ask(app: TestClient, who: str) -> str:
    async def run() -> str:
        with acting_as(who):
            state = app.app.state  # type: ignore[attr-defined]
            request = ConceptRequest("attention", Level.GRAD, "A Paper")
            draft = await state.explainer.teach(None, request)
            return str(draft.answer)

    return asyncio.run(run())


def use_up(app: TestClient, who: str, dollars: float = 80.0) -> None:
    """Has someone use this much of the plan: two people's $76.20 by default."""

    async def run() -> None:
        state = app.app.state  # type: ignore[attr-defined]
        with acting_as(who):
            log = CostLog(state.session_factory, state.settings)
            await log.record(AIUse(Task.REVIEW, ASTRA, Tokens(output=1_000)))
            async with state.session_factory() as session:
                call = (await session.scalars(select(AICall).limit(1))).one()
                call.cost_usd = dollars
                await session.commit()

    asyncio.run(run())


def rows(app: TestClient, query: Any) -> list[Any]:
    async def run() -> list[Any]:
        async with app.app.state.session_factory() as session:  # type: ignore[attr-defined]
            return list((await session.execute(query)).all())

    return asyncio.run(run())


def test_the_plan_pays_first_and_then_the_teams_keys_one_after_another(
    app: TestClient, server: TwoAccounts, lab: dict[str, str]
) -> None:
    assert add(app, lab, "Ryan", RYAN).status_code == 201
    assert add(app, lab, "Atharv", ATHARV).status_code == 201
    ask(app, lab["bo"])
    assert server.paid == [SERVER_KEY]
    use_up(app, lab["ada"])
    before = app.get(f"{API}/account/usage").json()
    assert before["left"] == 0 and before["team_keys"]
    ask(app, lab["bo"])
    assert server.paid == [SERVER_KEY, RYAN]
    server.refuses = {RYAN: (429, "insufficient_quota")}
    ask(app, lab["bo"])
    assert server.paid[-1] == ATHARV and set(server.paid[2:-1]) == {RYAN}
    # What the keys paid is shown to owners, and is no use of the plan.
    ryan, atharv = app.get(lab["url"]).json()["keys"]
    assert ryan["spent_this_month"] > 0 and atharv["spent_this_month"] > 0
    assert "out of" in ryan["problem"] or "no credit" in ryan["problem"]
    assert atharv["problem"] is None and atharv["added_by"] == "Ada"
    assert app.get(f"{API}/account/usage").json()["used"] == before["used"]
    history = app.get(f"{API}/account/usage/history").json()
    assert history["months"][0]["credits"] == pytest.approx(before["used"], abs=1)
    assert rows(app, select(func.count()).select_from(FreeUse)) == [(0,)]


def test_a_new_paper_past_the_plans_papers_goes_to_the_key(
    app: TestClient, server: TwoAccounts, lab: dict[str, str]
) -> None:
    add(app, lab, "Ryan", RYAN)
    use_up(app, lab["ada"])

    async def read() -> None:
        with acting_as(lab["bo"]):
            state = app.app.state  # type: ignore[attr-defined]
            await state.explainer.chat(PAPER, ChatRequest("q", Level.GRAD))

    asyncio.run(read())
    assert server.paid == [RYAN]
    assert rows(app, select(func.count()).select_from(PaperStart)) == [(0,)]


def test_when_no_key_can_pay_it_says_whom_to_ask(
    app: TestClient, server: TwoAccounts, lab: dict[str, str]
) -> None:
    use_up(app, lab["ada"])
    with pytest.raises(AILimitError, match="Your team has used all"):
        ask(app, lab["bo"])
    assert not server.paid
    used = app.get(f"{API}/account/usage")
    assert used.json().get("team_keys") is False, used.text
    add(app, lab, "Ryan", RYAN)
    server.refuses = {RYAN: (429, "insufficient_quota")}
    with pytest.raises(AILimitError, match="An owner of the team can add credit"):
        ask(app, lab["bo"])
    # A key that was withdrawn is not passed over in silence.
    server.refuses = {RYAN: (401, "invalid_api_key")}
    with pytest.raises(AIProviderError, match="key Ryan was not accepted; an owner") as refused:
        ask(app, lab["bo"])
    assert ".env" not in str(refused.value)
    assert "not accepted" in app.get(lab["url"]).json()["keys"][0]["problem"]


def test_other_people_do_not_use_them(
    app: TestClient, server: TwoAccounts, lab: dict[str, str]
) -> None:
    add(app, lab, "Ryan", RYAN)
    use_up(app, lab["cy"], 5.0)
    with pytest.raises(AILimitError, match="Free"):
        ask(app, lab["cy"])
    # Once the owner's plan ends, the team's keys pay for nobody either.
    put_on_plan(app, lab["ada"], "free")
    use_up(app, lab["bo"], 5.0)
    with pytest.raises(AILimitError):
        ask(app, lab["bo"])
    assert not server.paid
    assert app.get(lab["url"]).json()["available"] == "plan"
    assert add(app, lab, "Atharv", ATHARV).status_code == 403


def test_only_owners_see_and_change_them(app: TestClient, lab: dict[str, str]) -> None:
    key = add(app, lab, "Ryan", RYAN).json()["keys"][0]["id"]
    for who, status in ((BO, 403), (CY, 404)):
        sign_in(app, who)
        assert app.get(lab["url"]).status_code == status
        assert add(app, lab, "Mine", ATHARV).status_code == status
        assert app.delete(f"{lab['url']}/{key}").status_code == status
    # Nor by way of a team of one's own.
    own = app.post(f"{API}/teams", json={"name": "Mine"}).json()["id"]
    assert app.delete(f"{API}/teams/{own}/keys/{key}").status_code == 404
    sign_in(app, ADA)
    assert len(app.get(lab["url"]).json()["keys"]) == 1
    assert app.delete(f"{lab['url']}/{key}").status_code == 204
    assert app.get(lab["url"]).json()["keys"] == []


def test_a_key_is_never_shown_logged_or_saved_as_it_is(
    app: TestClient, server: TwoAccounts, lab: dict[str, str], caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    answers = [
        add(app, lab, "Ryan", RYAN),
        add(app, lab, "Again", RYAN),
        add(app, lab, "ryan", ATHARV),
        add(app, lab, "Wrong", "sk-wrong-secret"),
        app.get(lab["url"]),
        app.get(f"{API}/teams"),
    ]
    assert [a.status_code for a in answers] == [201, 409, 409, 502, 200, 200]
    use_up(app, lab["ada"])
    ask(app, lab["bo"])
    server.refuses = {RYAN: (429, "insufficient_quota")}
    with pytest.raises(AILimitError):
        ask(app, lab["bo"])
    said = caplog.text + "".join(a.text for a in answers)
    assert "-secret" not in said
    [(locked,)] = rows(app, select(TeamKey.locked))
    assert RYAN not in locked


def test_a_key_goes_with_whoever_added_it(app: TestClient, lab: dict[str, str]) -> None:
    members = f"{API}/teams/{lab['team']}/members"
    assert app.patch(f"{members}/{lab['bo']}", json={"role": "owner"}).status_code == 200
    add(app, lab, "Ryan", RYAN)
    sign_in(app, BO)
    assert len(add(app, lab, "Atharv", ATHARV).json()["keys"]) == 2
    sign_in(app, ADA)
    assert app.delete(f"{members}/{lab['bo']}").status_code == 204
    assert [k["name"] for k in app.get(lab["url"]).json()["keys"]] == ["Ryan"]


def test_without_a_secret_or_with_another_one(
    app: TestClient, settings: Settings, server: TwoAccounts, lab: dict[str, str]
) -> None:
    add(app, lab, "Ryan", RYAN)
    use_up(app, lab["ada"])
    off = hosted(settings, server, team_keys_secret=None)
    sign_in(off, ADA)
    assert off.get(lab["url"]).json() == {"available": "off", "provider": None, "keys": []}
    assert add(off, lab, "Atharv", ATHARV).status_code == 409
    other = hosted(settings, server, team_keys_secret=SecretStr("another" * 6))
    with pytest.raises(AILimitError, match="Your team has used all"):
        ask(other, lab["bo"])
    with pytest.raises(RuntimeError, match="TEAM_KEYS_SECRET"):
        hosted(settings, server, team_keys_secret=SecretStr("short"))
