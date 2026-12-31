"""Several people's API keys: which pays, when the next takes over, and that none gets out."""

import asyncio
import json
import logging
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fastapi.testclient import TestClient

from app.ai.base import AIProviderError, ChatRequest, Level
from app.ai.keys import REST_SECONDS, KeyCannotPayError, Keys, Payer, Troubles
from app.core.config import Settings
from app.main import create_app
from tests.conftest import _create_schema
from tests.test_chatgpt import CHATGPT, PAPER, SOL, URL, FakeOpenAI, _key

RYAN, ATHARV = "sk-ryan-secret", "sk-atharv-secret"


class TwoAccounts(FakeOpenAI):
    """OpenAI with an account behind each key."""

    def __init__(self) -> None:
        super().__init__()
        self.keys = {RYAN, ATHARV, "sk-env-secret"}
        self.refuses: dict[str, tuple[int, str]] = {}
        self.paid: list[str] = []

    def __call__(self, request: httpx2.Request) -> httpx2.Response:
        key = _key(request)
        if request.url.path.endswith("/responses"):
            self.paid.append(key)
            if key in self.refuses:
                status, code = self.refuses[key]
                return httpx2.Response(status, json={"error": {"message": "no", "code": code}})
        return super().__call__(request)


@pytest.fixture
def server() -> TwoAccounts:
    return TwoAccounts()


def _app(settings: Settings, server: TwoAccounts) -> TestClient:
    if not Path(settings.database_url.split("///")[1]).exists():
        asyncio.run(_create_schema(settings.database_url))
    return TestClient(create_app(settings, hosted_http=server.http()))


@pytest.fixture
def app(settings: Settings, server: TwoAccounts) -> TestClient:
    return _app(settings, server)


def _put(app: TestClient, **change: Any) -> Any:
    return app.put(f"{URL}/hosted", json={**CHATGPT, "effort": "medium", **change})


def _keys(app: TestClient) -> dict[str, Any]:
    hosted = {h["provider"]: h for h in app.get(URL).json()["hosted"]}
    return {key["name"]: key for key in hosted["openai"]["keys"]}


def _both(app: TestClient, **change: Any) -> dict[str, Any]:
    assert _put(app, api_key=RYAN, key_name="Ryan").status_code == 200
    assert _put(app, api_key=ATHARV, key_name="Atharv", **change).status_code == 200
    return _keys(app)


def _ask(app: TestClient) -> str:
    explainer = app.app.state.explainer  # type: ignore[attr-defined]
    draft = asyncio.run(explainer.chat(PAPER, ChatRequest("q", Level.GRAD)))
    return str(draft.answer)


def test_two_keys_are_kept_and_the_chosen_one_pays(
    app: TestClient, server: TwoAccounts, settings: Settings
) -> None:
    keys = _both(app)
    assert [(name, key["pays"]) for name, key in keys.items()] == [
        ("Ryan", True),
        ("Atharv", False),
    ]
    _ask(app)
    assert _put(app, paying=keys["Atharv"]["id"]).status_code == 200
    _ask(app)
    assert server.paid == [RYAN, ATHARV]
    assert app.get("/api/v1/ai/status").json()["paid_by"] == "Atharv"
    # Still so after a restart, and each key's spending is its own.
    again = _app(settings, server)
    _ask(again)
    assert server.paid[-1] == ATHARV
    spent = again.get(f"{URL}/keys/spent").json()
    each = spent[keys["Ryan"]["id"]]
    assert each > 0 and spent[keys["Atharv"]["id"]] == pytest.approx(2 * each)


def test_no_key_is_sent_back_or_logged(
    app: TestClient, server: TwoAccounts, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    keys = _both(app, use_others=True)
    server.refuses = {RYAN: (429, "credit_balance_exhausted")}
    _ask(app)
    answers = [app.get(URL), app.get(f"{URL}/keys/spent"), app.get("/api/v1/ai/status")]
    answers += [_put(app, api_key=RYAN), _put(app, api_key="sk-wrong-secret", key_name="X")]
    assert [a.status_code for a in answers] == [200, 200, 200, 422, 502]
    assert "already saved, as Ryan" in answers[3].json()["detail"]
    said = caplog.text + "".join(a.text for a in answers)
    assert "-secret" not in said
    assert set(_keys(app)) == set(keys)  # what was refused was not saved


@pytest.mark.parametrize(
    ("status", "code"),
    [
        (429, "insufficient_quota"),
        (429, "credit_balance_exhausted"),
        (429, "api_key_spend_limit_exceeded"),
    ],
)
def test_the_next_key_takes_over_when_one_cannot_pay(
    app: TestClient, server: TwoAccounts, status: int, code: str
) -> None:
    _both(app, use_others=True)
    server.refuses = {RYAN: (status, code)}
    assert _ask(app) == "It cuts cost."
    _ask(app)
    # The one that failed is left alone for a while.
    assert server.paid == [RYAN, ATHARV, ATHARV] or (
        server.paid[-2:] == [ATHARV, ATHARV] and set(server.paid[:-2]) == {RYAN}
    )
    assert "API key" in _keys(app)["Ryan"]["problem"]
    assert app.get("/api/v1/ai/status").json()["paid_by"] == "Atharv"


@pytest.mark.parametrize(
    ("status", "code"),
    [
        (429, "rate_limit_exceeded"),
        (401, "invalid_api_key"),
        (403, "misalignment_policy_violation"),
        (503, "server_is_overloaded"),
    ],
)
def test_other_failures_never_move_to_another_account(
    app: TestClient, server: TwoAccounts, status: int, code: str
) -> None:
    _both(app, use_others=True)
    server.refuses = {RYAN: (status, code)}
    with pytest.raises(AIProviderError):
        _ask(app)
    assert set(server.paid) == {RYAN}


def test_nobody_elses_key_pays_unless_that_is_wanted(app: TestClient, server: TwoAccounts) -> None:
    _both(app)
    server.refuses = {RYAN: (429, "insufficient_quota")}
    with pytest.raises(AIProviderError, match=r"^Ryan: .*another key under AI model"):
        _ask(app)
    assert ATHARV not in server.paid


def test_when_none_can_pay_it_says_so(app: TestClient, server: TwoAccounts) -> None:
    _both(app, use_others=True)
    server.refuses = {key: (429, "insufficient_quota") for key in (RYAN, ATHARV)}
    for _ in range(2):  # the second time both are resting, and are tried all the same
        with pytest.raises(AIProviderError, match="none of the saved API keys can pay"):
            _ask(app)


def test_renaming_removing_and_the_key_in_env(settings: Settings, server: TwoAccounts) -> None:
    from pydantic import SecretStr

    settings.openai_api_key = SecretStr("sk-env-secret")
    app = _app(settings, server)
    keys = _both(app, paying="new")
    assert [name for name, key in keys.items() if key["env"]] == ["Key in .env"]
    assert keys["Atharv"]["pays"]
    same = _put(app, rename_keys={keys["Atharv"]["id"]: "ryan"})
    assert same.status_code == 422 and "same name" in same.json()["detail"]
    assert _put(app, rename_keys={keys["Atharv"]["id"]: "A."}).status_code == 200
    # Removing the one that pays leaves the next one.
    _put(app, remove_keys=[keys["Atharv"]["id"]])
    assert [(n, k["pays"]) for n, k in _keys(app).items()] == [
        ("Ryan", True),
        ("Key in .env", False),
    ]
    saved = (settings.storage_dir / "settings" / "assistant.json").read_text()
    assert ATHARV not in saved
    gone = _put(app, paying=keys["Atharv"]["id"])
    assert gone.status_code == 422 and "no longer saved" in gone.json()["detail"]
    assert _put(app, remove_keys=[keys["Ryan"]["id"]]).status_code == 200
    _ask(app)
    assert server.paid == ["sk-env-secret"]


def test_a_key_saved_by_an_earlier_version_still_pays(
    settings: Settings, server: TwoAccounts
) -> None:
    folder = settings.storage_dir / "settings"
    folder.mkdir(parents=True)
    tuning = {"reader_model": SOL, "strong_model": SOL, "effort": "medium"}
    old = {"provider": "openai", "tuning": {"openai": tuning}, "keys": {"openai": RYAN}}
    (folder / "assistant.json").write_text(json.dumps(old))
    app = _app(settings, server)
    _ask(app)
    assert server.paid == [RYAN] and list(_keys(app)) == ["Key 1"]
    assert _put(app, api_key=ATHARV).status_code == 200
    assert list(_keys(app)) == ["Key 1", "Key 2"]


def test_a_key_that_failed_is_tried_first_again_after_a_while() -> None:
    now = [0.0]
    troubles, asked = Troubles(lambda: now[0]), []  # type: ignore[var-annotated]
    keys = Keys([Payer("a", "A", None), Payer("b", "B", None)], use_others=True, troubles=troubles)

    async def request(payer: Payer) -> str:
        asked.append(payer.key_id)
        if payer.key_id == "a" and now[0] == 0:
            raise KeyCannotPayError("empty")
        return "ok"

    async def run() -> None:
        for at in (0.0, 1.0, REST_SECONDS + 1):
            now[0] = at
            await keys.pay(request)

    asyncio.run(run())
    assert asked == ["a", "b", "b", "a"]
    assert troubles.of("a") is None


def test_spending_limits_of_claude_are_told_from_rate_limits() -> None:
    import anthropic
    import httpx2 as http

    from app.ai.anthropic_explainer import _explained

    def error(kind: type[Any], status: int, message: str, **details: Any) -> Any:
        body = {"type": "error", "error": {"message": message, "details": details}}
        request = http.Request("POST", "https://api.anthropic.com/v1/messages")
        response = http.Response(status, request=request, json=body)
        return kind(message, response=response, body=body)

    cannot = [
        error(anthropic.BadRequestError, 400, "You have reached your specified API usage limits."),
        error(anthropic.BadRequestError, 400, "Your credit balance is too low"),
        error(anthropic.APIStatusError, 402, "billing"),
        error(anthropic.RateLimitError, 429, "x", error_code="enforced_spend_limit_reached"),
    ]
    assert all(isinstance(_explained(e), KeyCannotPayError) for e in cannot)
    can = [
        error(anthropic.RateLimitError, 429, "slow down"),
        error(anthropic.AuthenticationError, 401, "invalid x-api-key"),
        error(anthropic.PermissionDeniedError, 403, "no"),
        error(anthropic.BadRequestError, 400, "bad schema"),
    ]
    assert not any(isinstance(_explained(e), KeyCannotPayError) for e in can)


def test_a_paper_is_loaded_again_on_another_account(app: TestClient, server: TwoAccounts) -> None:
    keys = _both(app)
    explainer = app.app.state.explainer.current  # type: ignore[attr-defined]
    _ask(app)
    [(paper, first)] = explainer._used_at.items()

    async def keep() -> None:
        async def load() -> Any:
            return PAPER

        # As if it was last read some minutes ago, and is about to be forgotten.
        explainer._used_at[paper] = first - explainer._everyday_term * 0.8
        await explainer.keep_ready(PAPER.paper_id, load)

    asyncio.run(keep())
    assert server.paid == [RYAN, RYAN]
    explainer.keys._payers.reverse()
    asyncio.run(keep())
    assert server.paid == [RYAN, RYAN] and not explainer._used_at
    assert set(keys) == {"Ryan", "Atharv"}
