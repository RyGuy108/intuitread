"""Signing in with Google, and connecting a Google account to one that is there."""

import json
import secrets
from base64 import urlsafe_b64decode, urlsafe_b64encode
from hmac import compare_digest
from typing import Annotated, Any
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Query, Request, Response, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field

from app.api.deps import SessionDep
from app.api.routes.accounts import AccountOut, ConfirmIn, account_state, failed, let_in, visitor
from app.api.security import (
    NOTICE_COOKIE,
    SESSION_COOKIE,
    AccountsDep,
    PersonDep,
    browser_user,
    check_origin,
)
from app.core.config import Settings
from app.services.accounts import AccountError
from app.services.google_sign_in import GoogleError, GoogleSignIn

router = APIRouter(prefix="/account/google", tags=["account"])

# What this browser asked Google for, while the person is there.
FLOW_COOKIE = "intuitread_google"
FLOW_SECONDS = 15 * 60
NOT_WITH_GOOGLE = "Signing in with Google didn’t work. Try again."


class GoogleIn(BaseModel):
    # The page to come back to.
    to: Annotated[str, Field(max_length=500)] = "/"
    invitation: Annotated[str | None, Field(max_length=200)] = None


class GoogleUrl(BaseModel):
    url: str


def _google(request: Request) -> GoogleSignIn:
    google: GoogleSignIn = request.app.state.google
    if not google.on:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "signing in with Google is not set up here")
    return google


def _redirect_uri(request: Request) -> str:
    """Has to be among those listed for the app at Google, letter by letter."""
    settings: Settings = request.app.state.settings
    path = str(request.app.url_path_for("google_answer"))
    if settings.in_production:
        return f"{settings.web_url}{path}"
    return str(request.base_url).rstrip("/") + path


def _leave(request: Request, response: Response, asked: dict[str, Any]) -> GoogleUrl:
    """Remember in the browser what was asked, and say where to send it."""
    google = _google(request)
    settings: Settings = request.app.state.settings
    state, nonce = secrets.token_urlsafe(24), secrets.token_urlsafe(24)
    # check_origin has made sure that it is one of the app's own.
    asked |= {
        "state": state,
        "nonce": nonce,
        "origin": request.headers.get("origin") or settings.web_url,
    }
    response.set_cookie(
        FLOW_COOKIE,
        urlsafe_b64encode(json.dumps(asked).encode()).decode(),
        max_age=FLOW_SECONDS,
        path=f"{settings.api_prefix}/account/google",
        httponly=True,
        samesite="lax",
        secure=settings.in_production,
    )
    return GoogleUrl(url=google.url(redirect_uri=_redirect_uri(request), state=state, nonce=nonce))


def _asked(request: Request) -> dict[str, Any] | None:
    try:
        found = json.loads(urlsafe_b64decode(request.cookies[FLOW_COOKIE]))
        return found if isinstance(found, dict) else None
    except (KeyError, ValueError):
        return None


@router.post("/start", response_model=GoogleUrl)
async def start(payload: GoogleIn, request: Request, response: Response) -> GoogleUrl:
    """Where to send the browser to sign in, or make an account, with Google."""
    check_origin(request)
    # A path on this site, never another one ("//elsewhere").
    to = payload.to if payload.to.startswith("/") and payload.to[1:2] not in ("/", "\\") else "/"
    return _leave(request, response, {"to": to, "invitation": payload.invitation})


@router.post("/connect", response_model=GoogleUrl)
async def connect(
    payload: ConfirmIn,
    request: Request,
    response: Response,
    session: SessionDep,
    accounts: AccountsDep,
    user: PersonDep,
) -> GoogleUrl:
    """Where to send the browser to let someone sign in with Google from now on."""
    try:
        await accounts.confirm(session, user, payload.password, request.cookies.get(SESSION_COOKIE))
    except AccountError as error:
        raise failed(error) from error
    return _leave(request, response, {"to": "/", "connect": user.id})


@router.get("/answer", name="google_answer", include_in_schema=False)
async def answer(
    request: Request,
    session: SessionDep,
    accounts: AccountsDep,
    code: Annotated[str | None, Query(max_length=2000)] = None,
    state: Annotated[str, Query(max_length=200)] = "",
) -> Response:
    """Google sends the browser back here, and it goes on to the app."""
    google = _google(request)
    settings: Settings = request.app.state.settings
    asked = _asked(request)
    if asked is None or not compare_digest(state.encode(), str(asked["state"]).encode()):
        back = RedirectResponse(settings.web_url, status.HTTP_303_SEE_OTHER)
        _tell(back, NOT_WITH_GOOGLE)
        return back
    back = RedirectResponse(f"{asked['origin']}{asked['to']}", status.HTTP_303_SEE_OTHER)
    back.delete_cookie(FLOW_COOKIE, path=f"{settings.api_prefix}/account/google")
    if code is None:  # They changed their mind.
        return back
    try:
        who = await google.identity(
            code=code, redirect_uri=_redirect_uri(request), nonce=asked["nonce"]
        )
        if connecting := asked.get("connect"):
            user = await browser_user(request, accounts, session)
            if user is None or user.id != connecting:
                raise AccountError("Sign in first, then connect Google again.")
            await accounts.connect_google(session, user, who)
            _tell(back, f"You can now sign in with Google as {who.email}.")
        else:
            user = await accounts.google_sign_in(
                session, who, visitor(request), asked.get("invitation")
            )
            await let_in(request, back, session, accounts, user)
    except GoogleError:
        _tell(back, NOT_WITH_GOOGLE)
    except AccountError as error:
        _tell(back, str(error))
    return back


def _tell(response: Response, notice: str) -> None:
    response.set_cookie(NOTICE_COOKIE, quote(notice), max_age=120, httponly=True, samesite="lax")


@router.post("/disconnect", response_model=AccountOut)
async def disconnect(
    request: Request, session: SessionDep, accounts: AccountsDep, user: PersonDep
) -> AccountOut:
    try:
        await accounts.disconnect_google(session, user)
    except AccountError as error:
        raise failed(error) from error
    return await account_state(request, session, accounts, user)
