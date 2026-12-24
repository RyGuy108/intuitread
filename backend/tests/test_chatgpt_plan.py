"""Signing in with ChatGPT and answering on the reader's plan.

A stand-in plays OpenAI's sign-in and API, with a real signing key, so the checks on what it sends
back are really made.
"""

import asyncio
import base64
import hashlib
import json
import stat
import time
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, parse_qsl, urlsplit

import httpx2
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

from app.ai.base import AIProviderError, ChatRequest, Level
from app.ai.chatgpt_plan import PLAN_SCOPES, SCOPES, ChatGPTPlan
from app.ai.hosted_models import name_of
from app.ai.pricing import Tokens
from app.core.config import AppEnvironment, Settings
from app.main import create_app
from tests.test_chatgpt import ASTRA, LUNA, PAPER, SOL, FakeOpenAI

SIGNING_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
OTHER_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
URL = "/api/v1/ai/model"
PLAN = {"provider": "chatgpt", "reader_model": SOL, "strong_model": ASTRA, "effort": "medium"}


class FakeSignIn(FakeOpenAI):
    def __init__(self) -> None:
        super().__init__()
        self.subject, self.email = "user-1", "ada@example.org"
        self.scope = SCOPES
        self.claims: dict[str, Any] = {}
        self.signing_key = SIGNING_KEY
        self.asked: dict[str, str] = {}
        self.forms: list[tuple[str, dict[str, str]]] = []
        self.issued = 0
        self.live = ""  # the one refresh token that works
        self.lifetime = 3600
        self.token_failure: tuple[int, Any] | None = None
        self.revoke_status = 200
        self.slugs = [ASTRA, SOL, LUNA]

    def approve(self, url: str) -> dict[str, str]:
        """The reader says yes on OpenAI's page: what comes back in the address."""
        self.asked = dict(parse_qsl(urlsplit(url).query))
        found = {"code": "the-code", "state": self.asked["state"], "scope": self.scope}
        if self.asked["client_id"] == "dynamic_agent_client":
            found["client_id"] = f"oaiapp_{self.subject}"
        return found

    def _grant(self) -> dict[str, Any]:
        self.issued += 1
        self.live = f"refresh-{self.issued}"
        self.keys = {f"access-{self.issued}"}
        return {
            "access_token": f"access-{self.issued}",
            "refresh_token": self.live,
            "expires_in": self.lifetime,
            "token_type": "Bearer",
            "scope": self.scope,
        }

    def _token(self, form: dict[str, str]) -> httpx2.Response:
        if self.token_failure is not None:
            status, body = self.token_failure
            return httpx2.Response(status, json=body)
        if form["grant_type"] == "refresh_token":
            if form["refresh_token"] != self.live:
                return httpx2.Response(400, json={"error": "refresh_token_reused"})
            return httpx2.Response(200, json=self._grant())
        digest = hashlib.sha256(form["code_verifier"].encode()).digest()
        challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode()
        assert challenge == self.asked["code_challenge"]
        assert form["redirect_uri"] == self.asked["redirect_uri"]
        claims = {
            "iss": "https://auth.openai.com",
            "aud": form["client_id"],
            "sub": self.subject,
            "email": self.email,
            "nonce": self.asked["nonce"],
            "exp": int(time.time()) + 600,
            **self.claims,
        }
        token = jwt.encode(claims, self.signing_key, algorithm="RS256", headers={"kid": "k1"})
        return httpx2.Response(200, json={**self._grant(), "id_token": token})

    def __call__(self, request: httpx2.Request) -> httpx2.Response:
        path = request.url.path
        if path == "/.well-known/jwks.json":
            public = jwt.algorithms.RSAAlgorithm.to_jwk(SIGNING_KEY.public_key(), as_dict=True)
            return httpx2.Response(200, json={"keys": [{**public, "kid": "k1", "alg": "RS256"}]})
        if request.url.host == "auth.openai.com":
            form = {k: v[0] for k, v in parse_qs(request.content.decode()).items()}
            self.forms.append((path.rsplit("/", 1)[1], form))
            return httpx2.Response(self.revoke_status) if "revoke" in path else self._token(form)
        if path == "/v1/models" and self.failure is None:
            assert request.headers["authorization"][7:] in self.keys
            models = [
                {"slug": s, "display_name": name_of(s), "visibility": "list"} for s in self.slugs
            ]
            models.append({"slug": "hidden", "display_name": "x", "visibility": "hide"})
            return httpx2.Response(200, json={"models": models})
        return super().__call__(request)


def _client(tmp_path: Path, server: FakeOpenAI, host: str = "localhost:8000", **env: Any) -> Any:
    settings = Settings(
        _env_file=None,  # type: ignore[call-arg]
        app_env=AppEnvironment.TEST,
        database_url=f"sqlite+aiosqlite:///{tmp_path / 'x.db'}",
        storage_dir=tmp_path / "storage",
        **{"anthropic_api_key": None, "openai_api_key": None, **env},
    )
    return TestClient(create_app(settings, hosted_http=server.http()), base_url=f"http://{host}")


def _sign_in(client: TestClient, server: FakeSignIn, **changes: Any) -> Any:
    started = client.post(f"{URL}/chatgpt/sign-in", json={"new_account": False})
    assert started.status_code == 200
    returned = {**server.approve(started.json()["url"]), **changes}
    return client.get("/auth/callback", params={k: v for k, v in returned.items() if v})


def _saved(tmp_path: Path) -> Any:
    path = tmp_path / "storage" / "settings" / "chatgpt.json"
    return json.loads(path.read_text()) if path.exists() else {}


def test_signing_in_and_answering_on_the_plan(tmp_path: Path) -> None:
    server = FakeSignIn()
    client = _client(tmp_path, server)
    assert client.put(f"{URL}/hosted", json=PLAN).status_code == 422  # not signed in yet

    page = _sign_in(client, server)
    assert page.status_code == 200 and "You are signed in" in page.text
    assert server.asked["client_id"] == "dynamic_agent_client"
    assert server.asked["redirect_uri"] == "http://127.0.0.1:8000/auth/callback"
    assert server.asked["code_challenge_method"] == "S256"
    assert set(server.asked["scope"].split()) >= PLAN_SCOPES
    assert server.asked["ext_agent_host_id"].startswith("urn:uuid:")

    settings = client.get(URL).json()
    assert settings["default_provider"] == "demo"  # signing in chooses nothing by itself
    assert settings["plan"]["signed_in"] and settings["plan"]["email"] == "ada@example.org"
    listed = {h["provider"]: h for h in settings["hosted"]}["chatgpt"]
    assert [m["id"] for m in listed["models"]] == [ASTRA, SOL, LUNA]
    assert listed["models"][0]["input_price"] is None  # not billed by the token
    assert "access-1" not in json.dumps(settings) and "refresh-1" not in json.dumps(settings)
    path = tmp_path / "storage" / "settings" / "chatgpt.json"
    assert stat.S_IMODE(path.stat().st_mode) == 0o600

    chosen = client.put(f"{URL}/hosted", json=PLAN)
    assert chosen.status_code == 200 and chosen.json()["default_provider"] == "chatgpt"
    status = client.get("/api/v1/ai/status").json()
    assert (status["provider"], status["model"]) == ("chatgpt", SOL)
    uses: list[Any] = []

    async def record(use: Any) -> None:
        uses.append(use)

    explainer = client.app.state.explainer.default
    explainer._record = record
    draft = asyncio.run(explainer.chat(PAPER, ChatRequest("Why?", Level.GRAD)))
    assert draft.answer == "It cuts cost."
    body = server.bodies[0]
    assert body["store"] is False and body["stream"] is True
    assert body["text"]["format"]["strict"] is True
    # OpenAI turns plan requests with these away.
    assert "max_output_tokens" not in body and "cache" not in json.dumps(body)
    assert uses[0].on_plan and uses[0].tokens == Tokens(100, 300, 0, 600, 50)


@pytest.mark.parametrize(
    "wrong",
    [
        {"nonce": "another"},
        {"aud": "another-app"},
        {"iss": "https://example.org"},
        {"exp": 1},
        "key",
    ],
)
def test_an_identity_that_is_not_right_is_turned_away(tmp_path: Path, wrong: Any) -> None:
    server = FakeSignIn()
    client = _client(tmp_path, server)
    if wrong == "key":
        server.signing_key = OTHER_KEY
    else:
        server.claims = wrong
    page = _sign_in(client, server)
    assert page.status_code == 400 and "could not be completed" in page.text
    assert _saved(tmp_path)["tokens"] is None


def test_only_the_page_this_app_opened_can_finish_a_sign_in(tmp_path: Path) -> None:
    server = FakeSignIn()
    client = _client(tmp_path, server)
    assert client.get("/auth/callback", params={"code": "c", "state": ""}).status_code == 400
    assert _sign_in(client, server, state="guess").status_code == 400
    assert server.forms == []  # the code was not even tried
    # The right one still works after that, and works once.
    started = client.post(f"{URL}/chatgpt/sign-in", json={}).json()["url"]
    returned = server.approve(started)
    assert client.get("/auth/callback", params=returned).status_code == 200
    assert client.get("/auth/callback", params=returned).status_code == 400


def test_saying_no_changes_nothing(tmp_path: Path) -> None:
    server = FakeSignIn()
    client = _client(tmp_path, server)
    page = _sign_in(client, server, code="", error="access_denied")
    # The apostrophe is escaped in the page.
    assert page.status_code == 400 and "allow the sign-in" in page.text
    assert "allow the sign-in" in client.get(URL).json()["plan"]["notice"]

    server.scope = "openid profile email offline_access"
    page = _sign_in(client, server)
    assert "did not let IntuitRead use your ChatGPT plan" in page.text
    assert server.forms[-1][0] == "revoke"
    assert _saved(tmp_path)["tokens"] is None


def test_not_offered_away_from_the_readers_own_computer(tmp_path: Path) -> None:
    client = _client(tmp_path, FakeSignIn(), host="intuitread.example.org")
    assert client.get(URL).json()["plan"]["available"] is False
    refused = client.post(f"{URL}/chatgpt/sign-in", json={})
    assert refused.status_code == 403 and "computer IntuitRead runs on" in refused.json()["detail"]
    off = _client(tmp_path, FakeSignIn(), own_model_enabled=False)
    assert off.post(f"{URL}/chatgpt/sign-in", json={}).status_code == 403
    assert off.get("/auth/callback").status_code == 403


def test_with_a_write_key_only_the_way_back_from_openai_is_open(tmp_path: Path) -> None:
    server = FakeSignIn()
    client = _client(tmp_path, server, write_api_key="secret")
    assert client.post(f"{URL}/chatgpt/sign-in", json={}).status_code == 401
    client.headers["X-API-Key"] = "secret"
    url = client.post(f"{URL}/chatgpt/sign-in", json={}).json()["url"]
    del client.headers["X-API-Key"]
    assert client.get("/auth/callback", params=server.approve(url)).status_code == 200


def test_signing_out_and_back_in(tmp_path: Path) -> None:
    server = FakeSignIn()
    client = _client(tmp_path, server, openai_api_key="sk-good")
    _sign_in(client, server)
    host = server.asked["ext_agent_host_id"]
    client.put(f"{URL}/hosted", json=PLAN)

    out = client.post(f"{URL}/chatgpt/sign-out").json()
    assert not out["plan"]["signed_in"] and out["plan"]["known"] and out["plan"]["notice"] is None
    kind, form = server.forms[-1]
    assert kind == "revoke" and form["token"] == "refresh-1"
    # Never moves on to the API key, which would cost money.
    assert out["default_provider"] == "chatgpt"
    with pytest.raises(AIProviderError, match="signed out of ChatGPT"):
        asyncio.run(client.app.state.explainer.chat(PAPER, ChatRequest("q", Level.GRAD)))

    assert _sign_in(client, server).status_code == 200
    assert server.asked["client_id"] == "oaiapp_user-1"
    assert server.asked["login_hint"] == "ada@example.org"
    assert server.asked["ext_agent_host_id"] == host

    # Someone else's account is taken only when that was asked for.
    server.subject, server.email = "user-2", "bob@example.org"
    assert "another ChatGPT account" in _sign_in(client, server).text
    assert client.get(URL).json()["plan"]["email"] == "ada@example.org"
    url = client.post(f"{URL}/chatgpt/sign-in", json={"new_account": True}).json()["url"]
    client.get("/auth/callback", params=server.approve(url))
    assert client.get(URL).json()["plan"]["email"] == "bob@example.org"

    server.revoke_status = 400
    notice = client.post(f"{URL}/chatgpt/sign-out").json()["plan"]["notice"]
    assert "did not confirm" in notice


def _signed_in_plan(tmp_path: Path, server: FakeSignIn) -> ChatGPTPlan:
    plan = ChatGPTPlan(tmp_path / "chatgpt.json", server.http())
    asyncio.run(plan.finish(server.approve(plan.begin("http://127.0.0.1:8000/auth/callback"))))
    return plan


def test_a_token_about_to_end_is_renewed_once_for_everyone(tmp_path: Path) -> None:
    server = FakeSignIn()
    server.lifetime = 10
    plan = _signed_in_plan(tmp_path, server)
    server.forms.clear()
    server.lifetime = 3600
    before = plan.account.tokens
    assert before is not None

    async def ask() -> list[str]:
        impatient = asyncio.create_task(plan.token())
        await asyncio.sleep(0)
        impatient.cancel()  # the renewal goes on, or its token would be lost
        return await asyncio.gather(*(plan.token() for _ in range(5)))

    found = asyncio.run(ask())
    assert len(set(found)) == 1 and found[0] != before.access
    assert [form["grant_type"] for _, form in server.forms] == ["refresh_token"]
    assert plan.account.tokens is not None and plan.account.tokens.refresh == server.live


def test_a_renewal_that_fails(tmp_path: Path) -> None:
    server = FakeSignIn()
    server.lifetime = 10
    plan = _signed_in_plan(tmp_path, server)
    tokens = plan.account.tokens
    assert tokens is not None
    # OpenAI is down: the old token is good for a few seconds more, and nothing is forgotten.
    server.token_failure = (503, {})
    assert asyncio.run(plan.token()) == tokens.access
    # The sign-in was ended at OpenAI.
    server.token_failure = (400, {"error": "invalid_grant"})
    with pytest.raises(AIProviderError, match="sign in with ChatGPT again"):
        asyncio.run(plan.token())
    assert plan.account.tokens is None and plan.account.client_id == "oaiapp_user-1"


@pytest.mark.parametrize(
    ("status", "code", "message"),
    [
        (429, "subscription_sharing_usage_limit_exceeded", "usage limit"),
        (403, "subscription_sharing_user_not_eligible", "does not allow use in other apps"),
        (503, "subscription_sharing_usage_unavailable", "could not check your plan"),
        (401, "subscription_sharing_invalid_user", "did not accept your sign-in"),
        (404, "model_not_found", "can't use the chosen model"),
        (200, "subscription_sharing_usage_limit_exceeded", "usage limit"),
    ],
)
def test_problems_with_the_plan_are_explained(
    tmp_path: Path, status: int, code: str, message: str
) -> None:
    server = FakeSignIn()
    client = _client(tmp_path, server)
    _sign_in(client, server)
    client.put(f"{URL}/hosted", json=PLAN)
    error = {"code": code, "message": "x"}
    if status == 200:  # after the answer began
        server.ending = {"status": "failed", "error": error}
    else:
        server.failure = (status, error)
    sent = len(server.requests)
    with pytest.raises(AIProviderError, match=message):
        asyncio.run(client.app.state.explainer.chat(PAPER, ChatRequest("q", Level.GRAD)))
    assert len(server.requests) == sent + 1  # not tried again by itself


def test_papers_are_prepared_in_the_background_only_with_the_readers_yes(tmp_path: Path) -> None:
    server = FakeSignIn()
    client = _client(tmp_path, server)
    ahead = client.app.state.prep._enabled
    assert ahead()
    _sign_in(client, server)
    client.put(f"{URL}/hosted", json=PLAN)
    assert not ahead()
    settings = client.put(f"{URL}/hosted", json={**PLAN, "background": True}).json()
    assert settings["plan"]["background"] and ahead()
    # Still so after a restart.
    assert _client(tmp_path, server).app.state.prep._enabled()


def test_a_plan_without_the_usual_models(tmp_path: Path) -> None:
    server = FakeSignIn()
    server.slugs = ["gpt-7-nova", SOL]
    client = _client(tmp_path, server)
    _sign_in(client, server)
    listed = {h["provider"]: h for h in client.get(URL).json()["hosted"]}["chatgpt"]
    assert listed["recommended"]["strong_model"] == "gpt-7-nova"
    assert listed["small_model"] == SOL
    refused = client.put(f"{URL}/hosted", json=PLAN)
    assert refused.status_code == 502 and "can't use GPT-6.3 Astra" in refused.json()["detail"]
