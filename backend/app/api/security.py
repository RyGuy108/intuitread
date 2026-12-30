"""Works out whose request it is, and turns away those that are nobody's."""

from hmac import compare_digest
from ipaddress import ip_address
from typing import Annotated
from urllib.parse import urlsplit

from fastapi import Depends, Header, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.viewer import LOCAL_USER_ID, current_viewer, set_viewer
from app.db.models import User
from app.db.session import get_session
from app.services.accounts import KEY_PREFIX, Accounts

READ_METHODS = {"GET", "HEAD", "OPTIONS"}
SESSION_COOKIE = "intuitread_session"
# How it went with Google, for the page that opens after.
NOTICE_COOKIE = "intuitread_notice"
SIGN_IN_FIRST = "Sign in to use IntuitRead."


def get_accounts(request: Request) -> Accounts:
    accounts: Accounts = request.app.state.accounts
    return accounts


AccountsDep = Annotated[Accounts, Depends(get_accounts)]
ApiKey = Annotated[str | None, Header(alias="X-API-Key")]


def check_host(request: Request) -> None:
    """Any website can point a name of its own at this computer. The browser then takes the app for
    part of that website, which could read the whole library. The name still gives it away: the app
    is reached by its own address, by a number, or by a name without a dot, which nobody can own."""
    host = request.url.hostname or ""
    settings: Settings = request.app.state.settings
    if "." not in host or host in {urlsplit(origin).hostname for origin in settings.cors_origins}:
        return
    try:
        ip_address(host)
    except ValueError:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "IntuitRead does not know this address. Add it to CORS_ORIGINS if it is yours.",
        ) from None


def check_origin(request: Request) -> None:
    """A browser sends requests, and the cookie along, for whichever site asks it to, and says
    which site that was. Only IntuitRead's own pages may make changes."""
    origin = request.headers.get("origin")
    if request.method in READ_METHODS or origin is None:
        return
    settings: Settings = request.app.state.settings
    if origin not in settings.cors_origins and urlsplit(origin).netloc != request.url.netloc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "this request came from another website")


async def browser_user(request: Request, accounts: Accounts, session: AsyncSession) -> User | None:
    token = request.cookies.get(SESSION_COOKIE)
    return await accounts.signed_in(session, token) if token else None


async def require_viewer(
    request: Request,
    accounts: AccountsDep,
    api_key: ApiKey = None,
) -> None:
    """Everything after this sees the library of whoever is asking (app.db.access)."""
    if not await accounts.on():
        check_origin(request)
        _check_write_key(request, api_key)
        set_viewer(LOCAL_USER_ID)
        return
    async with request.app.state.session_factory() as session:
        if api_key and api_key.startswith(KEY_PREFIX):
            user = await accounts.key_owner(session, api_key)
        else:
            check_origin(request)
            user = await browser_user(request, accounts, session)
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, SIGN_IN_FIRST)
    set_viewer(user.id)


def _check_write_key(request: Request, api_key: str | None) -> None:
    """While there are no accounts, WRITE_API_KEY can be asked for with every change."""
    settings: Settings = request.app.state.settings
    if request.method in READ_METHODS or settings.write_api_key is None:
        return
    expected = settings.write_api_key.get_secret_value()
    if api_key is None or not compare_digest(api_key.encode(), expected.encode()):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="a valid X-API-Key is required",
        )


async def require_person(
    request: Request,
    accounts: AccountsDep,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> User:
    """Someone signed in with a browser. A key can't change the account it belongs to."""
    check_origin(request)
    user = await browser_user(request, accounts, session) if await accounts.on() else None
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, SIGN_IN_FIRST)
    set_viewer(user.id)
    return user


PersonDep = Annotated[User, Depends(require_person)]


def runs_this_app() -> bool:
    """Whether the viewer is the person whose computer the app runs on."""
    return current_viewer() == LOCAL_USER_ID


async def only_for_its_owner(request: Request) -> None:
    """For settings that change the app for everyone, such as the AI model and its key."""
    if request.method not in READ_METHODS and not runs_this_app():
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "only the person who set up this IntuitRead can change this"
        )
