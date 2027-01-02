"""Giving people credits: by hand in Settings, and for the first steps on a new account."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, update

from app.db.models import CreditGrant, FreeUse, User
from app.services.credit_grants import STARTER_CREDITS
from tests.test_accounts import API
from tests.test_ai_costs import _paper
from tests.test_free_abuse import (  # noqa: F401
    Sent,
    hosted,
    mail,
    make,
    refused,
    run_sql,
    spend,
)

ADMIN = "ada@example.org"


@pytest.fixture
def copy(hosted: TestClient) -> TestClient:  # noqa: F811
    hosted.app.state.settings.admin_emails = f" {ADMIN.upper()} , cy@example.org"  # type: ignore[attr-defined]
    return hosted


def steps(client: TestClient) -> dict[str, tuple[bool, bool]]:
    found = client.get(f"{API}/account/starters").json()
    return {each["name"]: (each["done"], each["claimed"]) for each in found}


def extra(client: TestClient) -> float:
    return float(client.get(f"{API}/account/usage").json()["extra"])


def test_an_admin_finds_an_account_and_gives_it_credits(copy: TestClient, mail: Sent) -> None:  # noqa: F811
    bo = make(copy, mail, "bo@example.org")
    make(copy, mail, ADMIN)
    assert copy.get(f"{API}/account").json()["admin"] is True
    accounts = f"{API}/admin/accounts"
    assert [a["email"] for a in copy.get(accounts).json()] == [ADMIN, "bo@example.org"]
    assert [a["id"] for a in copy.get(accounts, params={"q": " BO@"}).json()] == [bo]
    assert copy.get(accounts, params={"q": "%"}).json() == []

    given = copy.post(f"{accounts}/{bo}/credits", json={"credits": 150}).json()
    assert (given["extra"], given["plan"]) == (150, "Free")
    # No more can be taken back than there are, and the list says what really was.
    taken = copy.post(f"{accounts}/{bo}/credits", json={"credits": -500}).json()
    assert taken["extra"] == 0
    assert [(g["credits"], g["by"]) for g in taken["grants"]] == [
        (-150, "Someone"),
        (150, "Someone"),
    ]
    assert copy.post(f"{accounts}/nobody/credits", json={"credits": 5}).status_code == 404
    assert copy.post(f"{accounts}/{bo}/credits", json={"credits": 10**7}).status_code == 422


def test_nobody_else_can(copy: TestClient, mail: Sent) -> None:  # noqa: F811
    ada = make(copy, mail, ADMIN)
    key = copy.post(f"{API}/account/keys", json={"name": "Claude"}).json()["secret"]
    accounts = f"{API}/admin/accounts"

    def refused_to_all() -> None:
        assert copy.get(accounts).status_code in (401, 404)
        gift = copy.post(f"{accounts}/{ada}/credits", json={"credits": 5})
        assert gift.status_code in (401, 404)

    copy.cookies.clear()
    refused_to_all()
    # A key can't, even an admin's.
    assert copy.get(accounts, headers={"X-API-Key": key}).status_code == 401
    make(copy, mail, "bo@example.org")
    assert copy.get(f"{API}/account").json()["admin"] is False
    refused_to_all()
    # Nor someone whose address nobody checked, nor anyone where no admins are named.
    make(copy, mail, "cy@example.org")
    assert copy.get(accounts).status_code == 200
    run_sql(
        copy,
        update(User)
        .where(User.email == "cy@example.org")
        .values(email_confirmed=False)
        .returning(User.id),
    )
    refused_to_all()
    assert run_sql(copy, select(CreditGrant.id)) == []


def test_each_first_step_gives_credits_once(copy: TestClient, mail: Sent) -> None:  # noqa: F811
    bo = make(copy, mail, "bo@example.org")
    claim = f"{API}/account/starters"
    assert steps(copy) == dict.fromkeys(("paper", "note", "write"), (False, False))
    assert copy.post(f"{claim}/paper").status_code == 409

    paper = _paper(copy, "Paper One About Sparse")
    note = {"page_number": 1, "y": 0.2, "text": "Check this"}
    assert copy.post(f"{API}/papers/{paper}/margin-notes", json=note).status_code == 201
    assert steps(copy) == {
        "paper": (True, False),
        "note": (True, False),
        "write": (False, False),
    }
    assert copy.post(f"{claim}/paper").status_code == 204
    assert copy.post(f"{claim}/paper").status_code == 409
    assert copy.post(f"{claim}/note").status_code == 204
    assert copy.post(f"{claim}/write").status_code == 409
    book = copy.post(f"{API}/notebooks", json={"title": "Log"}).json()
    for words, enough in ((49, False), (50, True)):
        text = {"type": "text", "text": "word " * words}
        content = {"type": "doc", "content": [{"type": "paragraph", "content": [text]}]}
        sent = {"content": content, "revision": book["revision"]}
        saved = copy.put(f"{API}/notebooks/{book['id']}/content", json=sent)
        assert saved.status_code == 200, saved.text
        book["revision"] = saved.json()["revision"]
        assert steps(copy)["write"] == (enough, False)
    assert copy.post(f"{claim}/other").status_code == 422
    assert extra(copy) == 2 * STARTER_CREDITS

    # Free's limit for everyone counts them when they are given, and not again when they are used.
    cost = 2 * STARTER_CREDITS / 100
    assert run_sql(copy, select(FreeUse.usd)) == [(pytest.approx(cost),)]
    spend(copy, bo, 200)
    spend(copy, bo, 30)
    assert run_sql(copy, select(FreeUse.usd)) == [(pytest.approx(cost + 2.0),)]
    assert extra(copy) == 10

    # A new account with the same mailbox doesn't get them again.
    gone = copy.post(f"{API}/account/delete", json={"password": "correct horse"})
    assert gone.status_code == 204, gone.text
    make(copy, mail, "bo+again@example.org")
    _paper(copy, "Paper Two On Dense")
    assert steps(copy)["paper"] == (True, True)
    assert copy.post(f"{claim}/paper").status_code == 409
    assert extra(copy) == 0


def test_first_steps_wait_while_free_is_used_up(copy: TestClient, mail: Sent) -> None:  # noqa: F811
    make(copy, mail, "bo@example.org")
    _paper(copy, "Paper One About Sparse")
    copy.app.state.settings.free_daily_budget_usd = 0.1  # type: ignore[attr-defined]
    found = copy.post(f"{API}/account/starters/paper")
    assert found.status_code == 409 and "tomorrow" in found.json()["detail"]
    assert (steps(copy)["paper"], extra(copy)) == ((True, False), 0)
    copy.app.state.settings.free_daily_budget_usd = 20  # type: ignore[attr-defined]
    assert copy.post(f"{API}/account/starters/paper").status_code == 204


def test_there_are_none_on_ones_own_computer(client: TestClient) -> None:
    who = {"name": "Ada", "email": ADMIN, "password": "correct horse"}
    client.app.state.settings.admin_emails = ADMIN  # type: ignore[attr-defined]
    client.post(f"{API}/account/sign-up", json=who)
    assert client.get(f"{API}/account").json()["admin"] is False
    assert client.get(f"{API}/account/starters").json() == []
    assert client.post(f"{API}/account/starters/paper").status_code == 404
    assert client.get(f"{API}/admin/accounts").status_code == 404
