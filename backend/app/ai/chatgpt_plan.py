"""Signs in with ChatGPT, so that a reader's Plus or Pro plan pays for their own requests.

This is OpenAI's "Sign in with ChatGPT" plan usage for apps that run on the user's own computer:
https://developers.openai.com/siwc/token-sharing-open-source. OpenAI's terms ask that the tokens
stay on that computer, that they serve only the person who signed in, and that nothing runs in the
background unless that person said it may. Nothing does: the plan is used only when they ask.
"""

import asyncio
import base64
import hashlib
import json
import logging
import secrets
import time
import uuid
from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

import httpx2
import jwt
from pydantic import BaseModel, ValidationError

from app.ai.base import AIProviderError
from app.ai.private_file import write_private

logger = logging.getLogger(__name__)

ISSUER = "https://auth.openai.com"
AUTHORIZE = f"{ISSUER}/api/accounts/authorize"
TOKEN = f"{ISSUER}/api/accounts/oauth/token"
REVOKE = f"{ISSUER}/api/accounts/oauth/revoke"
SIGNING_KEYS = f"{ISSUER}/.well-known/jwks.json"
API = "https://api.openai.com/v1"

# Stands for an app that OpenAI has not met yet. Signing in gives it an id of its own.
NEW_CLIENT = "dynamic_agent_client"
PLAN_SCOPES = {"resource.invoke", "chatgpt.tokens.use.direct"}
SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct"
# A refresh token that will never work again.
SPENT = {
    "invalid_grant",
    "invalid_refresh_token",
    "token_expired",
    "refresh_token_expired",
    "refresh_token_invalidated",
    "refresh_token_reused",
}
SIGN_IN_SECONDS = 900.0
RENEW_BEFORE_SECONDS = 300.0
SIGN_IN_AGAIN = "sign in with ChatGPT again, under AI model in the library"


class SignInError(Exception):
    """Why signing in did not work, in words for the reader."""


class PlanModel(BaseModel):
    slug: str
    name: str


class Tokens(BaseModel):
    access: str
    refresh: str
    expires_at: float


class Account(BaseModel):
    """What is kept in ``<storage>/settings/chatgpt.json``. All but the tokens and the models
    outlives signing out, so that OpenAI knows this copy of IntuitRead when the reader returns."""

    host_id: str
    client_id: str | None = None
    subject: str | None = None
    email: str | None = None
    tokens: Tokens | None = None
    models: list[PlanModel] = []


@dataclass(frozen=True)
class Attempt:
    """A sign-in that was started and has not come back from OpenAI's page yet."""

    state: str
    nonce: str
    verifier: str
    redirect_uri: str
    # The id this app already has for the account that is expected back.
    client_id: str | None
    started: float


class ChatGPTPlan:
    def __init__(self, path: Path, http: httpx2.AsyncClient | None = None) -> None:
        self._path = path
        self._http = http
        self._attempt: Attempt | None = None
        self._renewal: asyncio.Task[Tokens] | None = None
        # What the reader should hear about the last sign-in or sign-out.
        self.notice: str | None = None

    # The account ----------------------------------------------------------------------------

    @property
    def account(self) -> Account:
        """Read anew each time: a check run from the command line can renew the tokens too."""
        try:
            return Account.model_validate_json(self._path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            pass
        except (OSError, ValidationError):
            logger.warning("chatgpt_plan.unreadable")
        return Account(host_id=f"urn:uuid:{uuid.uuid4()}")

    def _save(self, account: Account) -> None:
        write_private(self._path, account.model_dump_json(indent=2))

    # Signing in ------------------------------------------------------------------------------

    def begin(self, redirect_uri: str, *, new_account: bool = False) -> str:
        """The address of OpenAI's sign-in page, which sends the reader back to ``redirect_uri``."""
        account = self.account
        # OpenAI must see the same host each time, so it is kept before it is first used.
        self._save(account)
        client_id = None if new_account else account.client_id
        self._attempt = attempt = Attempt(
            state=secrets.token_urlsafe(32),
            nonce=secrets.token_urlsafe(32),
            verifier=secrets.token_urlsafe(64),
            redirect_uri=redirect_uri,
            client_id=client_id,
            started=time.monotonic(),
        )
        self.notice = None
        digest = hashlib.sha256(attempt.verifier.encode()).digest()
        query = {
            "client_id": client_id or NEW_CLIENT,
            "ext_agent_host_id": account.host_id,
            "response_type": "code",
            "redirect_uri": redirect_uri,
            "scope": SCOPES,
            "resource": API,
            "state": attempt.state,
            "nonce": attempt.nonce,
            "code_challenge_method": "S256",
            "code_challenge": base64.urlsafe_b64encode(digest).rstrip(b"=").decode(),
        }
        if client_id is None:
            query["agent_name_hint"] = "IntuitRead"
        elif account.email:
            query["login_hint"] = account.email
        return f"{AUTHORIZE}?{urlencode(query)}"

    async def finish(self, returned: Mapping[str, str]) -> None:
        """The reader came back from OpenAI's page. Raises SignInError."""
        attempt = self._attempt
        state = returned.get("state", "").encode()
        # Only the page that this app opened knows the state, so nobody else can sign it in.
        if (
            attempt is None
            or not secrets.compare_digest(attempt.state.encode(), state)
            or time.monotonic() - attempt.started > SIGN_IN_SECONDS
        ):
            raise SignInError("This sign-in has expired. Start again from IntuitRead.")
        self._attempt = None  # each works once
        try:
            await self._finish(attempt, returned)
        except SignInError as error:
            self.notice = str(error)
            raise

    async def _finish(self, attempt: Attempt, returned: Mapping[str, str]) -> None:
        if problem := returned.get("error"):
            if problem == "access_denied":
                raise SignInError("You didn't allow the sign-in, so nothing was changed.")
            raise SignInError("ChatGPT could not sign you in. Try again.")
        client_id = returned.get("client_id") or attempt.client_id
        code = returned.get("code")
        if not client_id or not code:
            raise SignInError("ChatGPT sent back an incomplete sign-in. Try again.")
        if attempt.client_id and client_id != attempt.client_id:
            raise SignInError("ChatGPT answered for another app. Try again.")
        try:
            found = await self._post(
                TOKEN,
                {
                    "grant_type": "authorization_code",
                    "client_id": client_id,
                    "code": code,
                    "code_verifier": attempt.verifier,
                    "redirect_uri": attempt.redirect_uri,
                    "resource": API,
                },
            )
            tokens = _tokens(found)
            claims = await self._identity(str(found.get("id_token", "")), client_id, attempt.nonce)
        except (httpx2.HTTPError, jwt.PyJWTError, ValueError, KeyError) as error:
            # Only the kind of error: its text could hold a token.
            logger.warning("chatgpt_plan.sign_in_failed", extra={"reason": type(error).__name__})
            raise SignInError("The sign-in could not be completed. Try again.") from error
        granted = str(found.get("scope") or returned.get("scope", "")).split()
        if not PLAN_SCOPES.issubset(granted):
            await self._revoke(client_id, tokens.refresh)
            raise SignInError(
                "You signed in, but did not let IntuitRead use your ChatGPT plan. Sign in again "
                "and allow that, or use an OpenAI API key."
            )
        before = self.account
        if attempt.client_id and before.subject != claims["sub"]:
            await self._revoke(client_id, tokens.refresh)
            raise SignInError(
                "That is another ChatGPT account. To switch to it, choose Use a different account."
            )
        await self._settled()
        email = claims.get("email")
        account = Account(
            host_id=before.host_id,
            client_id=client_id,
            subject=claims["sub"],
            email=email if isinstance(email, str) else None,
            tokens=tokens,
        )
        self._save(account)
        try:
            await self.refresh_models()
        except AIProviderError as error:
            self.notice = str(error)  # signed in all the same; saving the choice asks again

    async def _identity(self, id_token: str, client_id: str, nonce: str) -> dict[str, Any]:
        """Who signed in, once the token is known to be OpenAI's, new, and meant for this app."""
        async with self._client() as http:
            keys = (await http.get(SIGNING_KEYS)).raise_for_status().json()
        key = jwt.PyJWKSet.from_dict(keys)[jwt.get_unverified_header(id_token)["kid"]]
        claims: dict[str, Any] = jwt.decode(
            id_token,
            key.key,
            algorithms=["RS256"],
            audience=client_id,
            issuer=ISSUER,
            leeway=60,
            options={"require": ["exp", "iss", "aud", "sub", "nonce"]},
        )
        if not secrets.compare_digest(str(claims["nonce"]).encode(), nonce.encode()):
            raise ValueError("wrong nonce")
        return claims

    async def sign_out(self) -> None:
        """Forget the tokens, here and at OpenAI."""
        await self._settled()
        self._attempt, self.notice = None, None
        account = self.account
        if account.tokens is None or account.client_id is None:
            return
        revoked = await self._revoke(account.client_id, account.tokens.refresh)
        self._save(account.model_copy(update={"tokens": None, "models": []}))
        if not revoked:
            self.notice = (
                "Signed out here, but OpenAI did not confirm it. To be sure, disconnect IntuitRead "
                "in ChatGPT's settings."
            )

    async def _revoke(self, client_id: str, refresh_token: str) -> bool:
        form = {
            "token": refresh_token,
            "token_type_hint": "refresh_token",
            "client_id": client_id,
        }
        for wait in (0.0, 0.5, 1.5):
            await asyncio.sleep(wait)
            try:
                async with self._client() as http:
                    status = (await http.post(REVOKE, data=form)).status_code
            except httpx2.HTTPError:
                continue
            if status < 500:
                return status == 200
        return False

    # Using the plan --------------------------------------------------------------------------

    async def token(self) -> str:
        """An access token that works now. Raises AIProviderError."""
        tokens = self.account.tokens
        if tokens is None:
            raise AIProviderError(f"you are signed out of ChatGPT; {SIGN_IN_AGAIN}")
        if tokens.expires_at - time.time() > RENEW_BEFORE_SECONDS:
            return tokens.access
        # Each refresh token works once, so all who need a new one wait for the same renewal. It
        # runs on when they leave: a token that was renewed and not saved would sign them out.
        if self._renewal is None or self._renewal.done():
            self._renewal = asyncio.create_task(self._renew())
        try:
            return (await asyncio.shield(self._renewal)).access
        except (httpx2.HTTPError, ValueError, KeyError) as error:
            if tokens.expires_at > time.time():
                return tokens.access
            raise AIProviderError("could not reach ChatGPT to renew the sign-in") from error

    async def _renew(self) -> Tokens:
        account = self.account
        old = account.tokens
        if old is None or account.client_id is None:
            raise AIProviderError(f"you are signed out of ChatGPT; {SIGN_IN_AGAIN}")
        form = {
            "grant_type": "refresh_token",
            "client_id": account.client_id,
            "refresh_token": old.refresh,
            "resource": API,
        }
        try:
            new = _tokens(await self._post(TOKEN, form), old.refresh)
        except httpx2.HTTPStatusError as error:
            if _error_code(error.response) not in SPENT:
                raise
            now = self.account
            if now.tokens is not None and now.tokens.refresh != old.refresh:
                return now.tokens  # another process renewed it first
            self._save(account.model_copy(update={"tokens": None}))
            raise AIProviderError(f"your ChatGPT sign-in has ended; {SIGN_IN_AGAIN}") from error
        self._save(account.model_copy(update={"tokens": new}))
        return new

    async def _settled(self) -> None:
        """Wait for a renewal that is under way, so that it cannot save over what comes next."""
        if self._renewal is not None and not self._renewal.done():
            await asyncio.wait([self._renewal])

    async def refresh_models(self) -> list[PlanModel]:
        """The models this plan can use now. Raises AIProviderError."""
        headers = {"Authorization": f"Bearer {await self.token()}"}
        try:
            async with self._client() as http:
                reply = await http.get(f"{API}/models", headers=headers)
            if reply.is_error:
                raise AIProviderError(plan_problem(_error_code(reply), reply.status_code))
            models = [
                PlanModel(slug=found["slug"], name=found.get("display_name") or found["slug"])
                for found in reply.json()["models"]
                if found.get("visibility") == "list"
            ]
        except (httpx2.HTTPError, ValueError, KeyError, TypeError) as error:
            raise AIProviderError("could not ask ChatGPT which models your plan has") from error
        account = self.account
        if account.tokens is not None:
            self._save(account.model_copy(update={"models": models}))
        return models

    # Requests --------------------------------------------------------------------------------

    @asynccontextmanager
    async def _client(self) -> AsyncIterator[httpx2.AsyncClient]:
        if self._http is not None:
            yield self._http
            return
        async with httpx2.AsyncClient(timeout=30.0) as http:
            yield http

    async def _post(self, url: str, form: dict[str, str]) -> dict[str, Any]:
        async with self._client() as http:
            reply = await http.post(url, data=form)
        found: dict[str, Any] = reply.raise_for_status().json()
        return found


def plan_problem(code: str | None, status: int | None = None) -> str:
    """What OpenAI's errors about plan use mean for the reader."""
    if code == "subscription_sharing_usage_limit_exceeded":
        return (
            "you have reached a usage limit of your ChatGPT plan, or the one set for IntuitRead; "
            "see chatgpt.com/settings/usage, or choose another AI under AI model"
        )
    if code == "subscription_sharing_user_not_eligible":
        return "your ChatGPT plan or workspace does not allow use in other apps"
    if code in ("subscription_sharing_usage_unavailable", "subscription_sharing_user_unavailable"):
        return "ChatGPT could not check your plan just now; try again in a moment"
    if code == "subscription_sharing_unsupported_capability":
        return "your ChatGPT plan does not take this request; try another model under AI model"
    if status == 401:
        return f"ChatGPT did not accept your sign-in; if it happens again, {SIGN_IN_AGAIN}"
    if status == 403:
        return "ChatGPT does not allow IntuitRead to use your plan"
    if status == 429:
        return "ChatGPT is rate limited; try again in a moment"
    if status == 503:
        return "using a ChatGPT plan is not available just now; try again later"
    return f"ChatGPT request failed ({code or status or 'no reason given'})"


def _tokens(found: dict[str, Any], refresh: str | None = None) -> Tokens:
    return Tokens(
        access=found["access_token"],
        refresh=found.get("refresh_token") or refresh or "",
        expires_at=time.time() + float(found.get("expires_in", 3600)),
    )


def _error_code(reply: httpx2.Response) -> str | None:
    """OAuth puts the code in ``error``; the API puts it in ``error.code``."""
    try:
        found = reply.json()
    except json.JSONDecodeError:
        return None
    error = found.get("error") if isinstance(found, dict) else None
    code = error.get("code") if isinstance(error, dict) else error
    return code if isinstance(code, str) else None
