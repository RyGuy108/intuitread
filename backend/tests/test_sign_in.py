"""Codes for email addresses, signing in with Google, and where someone is signed in."""

# ruff: noqa: F401, F811

import asyncio
import json
import time
from base64 import urlsafe_b64encode
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import select, update

from app.core.config import SignUps
from app.db.models import EmailCheck, SignIn, User
from app.services.browser_name import browser_name
from app.services.google_sign_in import GoogleSignIn
from tests.test_accounts import ADA, API, BO, sign_in, sign_up
from tests.test_hosting import Sent, invite, mail

EMAIL = "ada@example.org"


def run_sql(client: TestClient, statement: Any) -> Any:
    async def run() -> Any:
        async with client.app.state.session_factory() as session:  # type: ignore[attr-defined]
            found = await session.execute(statement)
            rows = found.all() if statement.is_select else None
            await session.commit()
            return rows

    return asyncio.run(run())


def code_in(sent: Sent) -> str:
    return sent[-1][2].split("\n\n")[1]


def account(client: TestClient) -> dict[str, Any]:
    found: dict[str, Any] = client.get(f"{API}/account").json()
    return found


# Codes ------------------------------------------------------------------------------------------


def ask_for_code(client: TestClient, who: dict[str, str] = ADA) -> str:
    asked = client.post(f"{API}/account/sign-up", json=who)
    assert asked.status_code == 202, asked.text
    ticket: str = asked.json()["email_check"]
    return ticket


def test_an_account_is_made_once_the_code_is_right(
    client: TestClient,
    mail: Sent,
    paper_id: str,
) -> None:
    ticket = ask_for_code(client)
    assert mail[0][0] == EMAIL and ticket not in mail[0][2]
    # Nobody has an account yet, so nobody is locked out by a mistyped address either.
    assert account(client)["on"] is False
    wrong = "000000" if code_in(mail) != "000000" else "111111"
    refused = client.post(f"{API}/account/email-check", json={"ticket": ticket, "code": wrong})
    assert refused.status_code == 422 and "isn’t the code" in refused.json()["detail"]
    right = {"ticket": ticket, "code": f" {code_in(mail)} "}
    made = client.post(f"{API}/account/email-check", json=right)
    assert made.json()["user"]["email"] == EMAIL
    assert [p["id"] for p in client.get(f"{API}/papers").json()] == [paper_id]
    assert client.post(f"{API}/account/email-check", json=right).status_code == 422
    assert run_sql(client, select(User.email_confirmed).where(User.email == EMAIL)) == [(True,)]


def test_a_code_can_not_be_guessed(client: TestClient, mail: Sent) -> None:
    ticket = ask_for_code(client)
    for _ in range(5):
        client.post(f"{API}/account/email-check", json={"ticket": ticket, "code": "x"})
    right = {"ticket": ticket, "code": code_in(mail)}
    refused = client.post(f"{API}/account/email-check", json=right)
    assert refused.status_code == 422 and "too often" in refused.json()["detail"]
    # Another browser can't use the code either.
    ask_for_code(client)
    other = client.post(f"{API}/account/email-check", json=right | {"code": code_in(mail)})
    assert other.status_code == 422


def test_an_old_code_does_not_work(client: TestClient, mail: Sent) -> None:
    ticket = ask_for_code(client)
    run_sql(client, update(EmailCheck).values(expires_at=datetime(2026, 1, 1, tzinfo=UTC)))
    late = {"ticket": ticket, "code": code_in(mail)}
    assert client.post(f"{API}/account/email-check", json=late).status_code == 422


def test_an_invitation_needs_no_code(client: TestClient, mail: Sent) -> None:
    client.app.state.settings.sign_ups = SignUps.INVITED  # type: ignore[attr-defined]
    sign_up(client, ADA | {"invitation": invite(client, EMAIL)})
    assert not mail


def test_a_new_address(client: TestClient, mail: Sent) -> None:
    client.app.state.settings.sign_ups = SignUps.OPEN  # type: ignore[attr-defined]
    sign_up(client, ADA | {"invitation": invite(client, EMAIL)})
    new = {"email": "ada@new.org", "password": ADA["password"]}
    wrong = client.post(f"{API}/account/email", json=new | {"password": "no"})
    assert wrong.status_code == 403
    asked = client.post(f"{API}/account/email", json=new).json()
    assert asked["user"]["email"] == EMAIL and mail[-1][0] == "ada@new.org"
    done = {"ticket": asked["email_check"], "code": code_in(mail)}
    # Only whoever asked can finish it.
    mine = client.cookies["intuitread_session"]
    client.cookies.clear()
    assert client.post(f"{API}/account/email-check", json=done).status_code == 422
    client.cookies.set("intuitread_session", mine)
    asked = client.post(f"{API}/account/email", json=new).json()
    done = {"ticket": asked["email_check"], "code": code_in(mail)}
    changed = client.post(f"{API}/account/email-check", json=done)
    assert changed.json()["user"]["email"] == "ada@new.org"
    # The old address hears of it.
    assert mail[-1][0] == EMAIL and "ada@new.org" in mail[-1][2]
    sign_in(client, ADA | {"email": "ada@new.org"})


def test_a_new_address_without_a_mail_server(client: TestClient) -> None:
    sign_up(client, BO)
    sign_up(client, ADA)
    new = {"email": BO["email"], "password": ADA["password"]}
    taken = client.post(f"{API}/account/email", json=new)
    assert taken.status_code == 422 and "already" in taken.json()["detail"]
    changed = client.post(f"{API}/account/email", json=new | {"email": "ada@new.org"}).json()
    assert changed["user"]["email"] == "ada@new.org" and changed["email_check"] is None


# Google -----------------------------------------------------------------------------------------


class FakeGoogle:
    """Answers as Google does, with whoever is said to sign in there."""

    def __init__(self) -> None:
        self.claims: dict[str, Any] = {}
        self.nonce = ""

    def __call__(self, request: httpx.Request) -> httpx.Response:
        asked = parse_qs(request.content.decode())
        assert asked["client_secret"] == ["s3cret"] and asked["code"] == ["good"]
        claims = {
            "iss": "https://accounts.google.com",
            "aud": "app-id",
            "exp": time.time() + 3600,
            "nonce": self.nonce,
            "sub": "1001",
            "email": "ada@gmail.com",
            "email_verified": True,
            "name": "Ada Lovelace",
        } | self.claims
        body = urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
        return httpx.Response(200, json={"id_token": f"e30.{body}.sig"})


@pytest.fixture
def google(client: TestClient) -> Iterator[FakeGoogle]:
    state = client.app.state  # type: ignore[attr-defined]
    state.settings.google_client_id = "app-id"
    state.settings.google_client_secret = SecretStr("s3cret")
    fake = FakeGoogle()
    state.google = GoogleSignIn(
        state.settings, httpx.AsyncClient(transport=httpx.MockTransport(fake))
    )
    yield fake


def with_google(
    client: TestClient,
    google: FakeGoogle,
    *,
    path: str = "start",
    body: dict[str, Any] | None = None,
    answer: str = "code=good",
) -> httpx.Response:
    """Go to Google and come back. Returns where the browser is sent then."""
    left = client.post(f"{API}/account/google/{path}", json=body or {})
    assert left.status_code == 200, left.text
    asked = parse_qs(urlsplit(left.json()["url"]).query)
    google.nonce = asked["nonce"][0]
    assert asked["redirect_uri"] == [f"http://testserver{API}/account/google/answer"]
    back = client.get(
        f"{API}/account/google/answer?{answer}&state={asked['state'][0]}", follow_redirects=False
    )
    assert back.status_code == 303
    return back


def test_an_account_with_google(client: TestClient, google: FakeGoogle, paper_id: str) -> None:
    assert account(client)["google"]
    back = with_google(client, google, body={"to": "/papers/1?page=2"})
    assert back.headers["location"] == "http://localhost:3000/papers/1?page=2"
    me = account(client)
    assert me["user"] | {"id": ""} == {
        "id": "",
        "name": "Ada Lovelace",
        "email": "ada@gmail.com",
        "has_password": False,
        "google": "ada@gmail.com",
    }
    # As with a password, the first account gets the library that is there.
    assert [p["id"] for p in client.get(f"{API}/papers").json()] == [paper_id]
    # The same account again, also after the address at Google has changed.
    client.cookies.clear()
    google.claims = {"email": "lovelace@gmail.com"}
    with_google(client, google)
    assert account(client)["user"]["id"] == me["user"]["id"]


def test_without_keys_there_is_no_google(client: TestClient) -> None:
    assert account(client)["google"] is False
    assert client.post(f"{API}/account/google/start", json={}).status_code == 404


@pytest.mark.parametrize(
    "claims",
    [
        {"iss": "https://elsewhere.org"},
        {"aud": "another-app"},
        {"exp": 1},
        {"nonce": "another"},
        {"email_verified": False},
    ],
)
def test_an_answer_that_is_not_for_us(
    client: TestClient, google: FakeGoogle, claims: dict[str, Any]
) -> None:
    google.claims = claims
    with_google(client, google)
    found = account(client)
    assert found["on"] is False and "didn’t work" in found["notice"]
    assert account(client)["notice"] is None  # Told once.


def test_only_the_browser_that_left_can_come_back(client: TestClient, google: FakeGoogle) -> None:
    client.post(f"{API}/account/google/start", json={})
    client.get(f"{API}/account/google/answer?code=good&state=forged", follow_redirects=False)
    assert "didn’t work" in account(client)["notice"]
    # Changing one's mind at Google is no error.
    with_google(client, google, answer="error=access_denied")
    found = account(client)
    assert found["notice"] is None and found["on"] is False


@pytest.mark.parametrize("to", ["https://evil.org", "//evil.org", "/\\evil.org"])
def test_it_comes_back_to_this_site(client: TestClient, google: FakeGoogle, to: str) -> None:
    back = with_google(client, google, body={"to": to})
    assert back.headers["location"] == "http://localhost:3000/"


def test_google_does_not_open_an_account_that_only_claims_the_address(
    client: TestClient, google: FakeGoogle
) -> None:
    sign_up(client, ADA | {"email": "ada@gmail.com"})
    client.cookies.clear()
    with_google(client, google)
    found = account(client)
    assert found["user"] is None and "Sign in with its password" in found["notice"]


@pytest.mark.parametrize(
    ("email", "extra", "opens"),
    [
        ("ada@gmail.com", {}, True),
        ("ada@uni.edu", {"hd": "uni.edu"}, True),
        # Google only knows that this was once theirs.
        ("ada@uni.edu", {}, False),
    ],
)
def test_google_opens_an_account_with_a_checked_address(
    client: TestClient, google: FakeGoogle, email: str, extra: dict[str, str], opens: bool
) -> None:
    sign_up(client, ADA | {"email": email})
    run_sql(client, update(User).values(email_confirmed=True))
    client.cookies.clear()
    google.claims = {"email": email} | extra
    with_google(client, google)
    assert bool(account(client)["user"]) is opens


def test_connecting_and_disconnecting(client: TestClient, google: FakeGoogle) -> None:
    sign_up(client, BO)
    assert client.post(f"{API}/account/google/connect", json={"password": "x"}).status_code == 403
    with_google(client, google, path="connect", body={"password": BO["password"]})
    found = account(client)
    assert found["user"]["google"] == "ada@gmail.com" and "ada@gmail.com" in found["notice"]
    bo = found["user"]["id"]
    client.cookies.clear()
    with_google(client, google)
    assert account(client)["user"]["id"] == bo

    # It is one account's at a time.
    sign_up(client, ADA)
    with_google(client, google, path="connect", body={"password": ADA["password"]})
    assert "another account" in account(client)["notice"]
    sign_in(client, BO)
    gone = client.post(f"{API}/account/google/disconnect").json()
    assert gone["user"]["google"] is None


def test_an_invitation_with_google(client: TestClient, google: FakeGoogle) -> None:
    client.app.state.settings.sign_ups = SignUps.INVITED  # type: ignore[attr-defined]
    with_google(client, google)
    assert "need an invitation" in account(client)["notice"]
    with_google(client, google, body={"invitation": invite(client, "bo@example.org")})
    assert "for bo@example.org" in account(client)["notice"]
    with_google(client, google, body={"invitation": invite(client, "ada@gmail.com")})
    assert account(client)["user"]["email"] == "ada@gmail.com"


def test_without_a_password_one_has_to_have_just_signed_in(
    client: TestClient, google: FakeGoogle
) -> None:
    with_google(client, google)
    refused = client.post(f"{API}/account/google/disconnect")
    assert refused.status_code == 422 and "Set a password first" in refused.json()["detail"]

    [(made,)] = run_sql(client, select(SignIn.created_at))
    run_sql(client, update(SignIn).values(created_at=made - timedelta(minutes=11)))
    new = {"new": "a new password"}
    late = client.post(f"{API}/account/password", json=new)
    assert late.status_code == 403 and "in again with Google" in late.json()["detail"]
    with_google(client, google)
    assert client.post(f"{API}/account/password", json=new).status_code == 204
    assert client.post(f"{API}/account/google/disconnect").status_code == 200
    sign_in(client, {"email": "ada@gmail.com", "password": "a new password"})

    # Giving the account up forgets the Google account as well.
    with_password = {"password": "a new password"}
    with_google(client, google, path="connect", body=with_password)
    assert client.post(f"{API}/account/turn-off", json=with_password).status_code == 204
    assert account(client)["on"] is False
    with_google(client, google)
    assert account(client)["user"]["google"] == "ada@gmail.com"


# Browsers ---------------------------------------------------------------------------------------

CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/143.0.0.0 Safari/537.36"
IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Version/19.0 Safari/604.1"


def test_signing_out_elsewhere(client: TestClient) -> None:
    client.headers["User-Agent"] = IPHONE
    sign_up(client, ADA)
    phone = client.cookies["intuitread_session"]
    client.headers["User-Agent"] = CHROME
    sign_in(client, ADA)
    listed = client.get(f"{API}/account/browsers").json()
    assert [(b["name"], b["this_one"]) for b in listed] == [
        ("Chrome on Mac", True),
        ("Safari on iPhone", False),
    ]
    assert client.post(f"{API}/account/sign-out-others").status_code == 204
    assert len(client.get(f"{API}/account/browsers").json()) == 1
    client.cookies.clear()
    client.cookies.set("intuitread_session", phone)
    assert client.get(f"{API}/papers").status_code == 401


@pytest.mark.parametrize(
    ("agent", "name"),
    [
        (CHROME, "Chrome on Mac"),
        (CHROME + " Edg/143.0", "Edge on Mac"),
        (
            CHROME.replace("Macintosh; Intel Mac OS X 10_15_7", "Windows NT 10.0"),
            "Chrome on Windows",
        ),
        ("python-httpx/1.0", None),
        (None, None),
    ],
)
def test_naming_a_browser(agent: str | None, name: str | None) -> None:
    assert browser_name(agent) == name
