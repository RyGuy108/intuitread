"""Making an account, signing in and out, and keys for other programs."""

from datetime import datetime, timedelta
from typing import Annotated

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    HTTPException,
    Query,
    Request,
    Response,
    status,
)
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import select

from app.api.deps import SessionDep
from app.api.discard import discard_account
from app.api.schemas import ORM, Name
from app.api.security import (
    SESSION_COOKIE,
    AccountsDep,
    PersonDep,
    browser_user,
    check_origin,
    require_viewer,
)
from app.core.config import AccountsMode, Settings, SignUps
from app.core.viewer import LOCAL_USER_ID
from app.db.models import AccessKey, Team, TeamMember, User
from app.services.accounts import (
    SIGNED_IN_FOR,
    AccountError,
    Accounts,
    TooManyTriesError,
    WrongPasswordError,
)
from app.services.mailer import Mailer, reset_mail
from app.services.plans import HistoryOut, UsageOut, history, month_so_far
from app.services.teams import is_last_owner

router = APIRouter(prefix="/account", tags=["account"])

Password = Annotated[str, Field(max_length=200)]
Email = Annotated[str, Field(max_length=300)]
KeyName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]


class PersonOut(ORM):
    id: str
    name: str
    email: str | None


class AccountOut(BaseModel):
    # Whether people have to sign in here.
    on: bool
    user: PersonOut | None = None
    # False when this copy never has accounts.
    available: bool = True
    # The next account made gets the papers and notes that are here already.
    takes_over: bool = False
    # The signed-in person can go back to having no account, and keep the library.
    can_turn_off: bool = False
    # Whether this is the person whose computer the app runs on, who chooses its AI model.
    owner: bool = False
    # Nobody can make an account without an invitation.
    invited_only: bool = False
    # A link for a forgotten password can be emailed.
    sends_mail: bool = False


class SignUpIn(BaseModel):
    name: Name
    email: Email
    password: Password
    # What an invitation's link carries.
    invitation: Annotated[str | None, Field(max_length=200)] = None


class SignInIn(BaseModel):
    email: Email
    password: Password


class NameIn(BaseModel):
    name: Name


class PasswordIn(BaseModel):
    current: Password
    new: Password


class ConfirmIn(BaseModel):
    password: Password


class ResetIn(BaseModel):
    token: Annotated[str, Field(max_length=200)]
    password: Password


class ForgotIn(BaseModel):
    email: Email


class InvitationIn(BaseModel):
    token: Annotated[str, Field(max_length=200)]


class InvitationOut(BaseModel):
    email: str
    # The team it is for, if any.
    team: str | None = None
    has_account: bool = False


class KeyIn(BaseModel):
    name: KeyName


class KeyOut(ORM):
    id: str
    name: str
    ending: str
    created_at: datetime
    last_used_at: datetime | None


class NewKeyOut(KeyOut):
    # Shown this once.
    secret: str


def _failed(error: AccountError) -> HTTPException:
    code = status.HTTP_422_UNPROCESSABLE_CONTENT
    if isinstance(error, TooManyTriesError):
        code = status.HTTP_429_TOO_MANY_REQUESTS
    elif isinstance(error, WrongPasswordError):
        code = status.HTTP_403_FORBIDDEN
    return HTTPException(code, str(error))


def _address(request: Request) -> str:
    return request.client.host if request.client else ""


def _remember(request: Request, response: Response, token: str) -> None:
    settings: Settings = request.app.state.settings
    response.set_cookie(
        SESSION_COOKIE,
        token,
        max_age=int(SIGNED_IN_FOR.total_seconds()),
        httponly=True,
        samesite="lax",
        secure=settings.in_production,
    )


async def _state(
    request: Request, session: SessionDep, accounts: Accounts, user: User | None
) -> AccountOut:
    settings: Settings = request.app.state.settings
    on = await accounts.on()
    return AccountOut(
        on=on,
        owner=not on or (user is not None and user.id == LOCAL_USER_ID),
        user=PersonOut.model_validate(user) if user else None,
        available=settings.accounts is not AccountsMode.OFF,
        takes_over=user is None and await accounts.takes_over(session),
        invited_only=settings.sign_ups is SignUps.INVITED,
        sends_mail=request.app.state.mailer.on,
        can_turn_off=user is not None and await accounts.can_turn_off(session, user),
    )


@router.get("", response_model=AccountOut)
async def account(
    request: Request, response: Response, session: SessionDep, accounts: AccountsDep
) -> AccountOut:
    """Who is signed in, if anyone, and whether that is needed."""
    response.headers["Cache-Control"] = "no-store"
    user = await browser_user(request, accounts, session) if await accounts.on() else None
    token = request.cookies.get(SESSION_COOKIE)
    if user and token and await accounts.renew(session, token):
        _remember(request, response, token)
    return await _state(request, session, accounts, user)


@router.post("/sign-up", response_model=AccountOut, status_code=status.HTTP_201_CREATED)
async def sign_up(
    payload: SignUpIn,
    request: Request,
    response: Response,
    session: SessionDep,
    accounts: AccountsDep,
) -> AccountOut:
    """Make an account and sign in with it. On someone's own computer, the first account made
    gets the library that is there, and from then on people have to sign in."""
    check_origin(request)
    try:
        user = await accounts.sign_up(
            session,
            payload.name,
            payload.email,
            payload.password,
            _address(request),
            payload.invitation,
        )
    except AccountError as error:
        raise _failed(error) from error
    _remember(request, response, await accounts.start(session, user))
    return await _state(request, session, accounts, user)


@router.post("/sign-in", response_model=AccountOut)
async def sign_in(
    payload: SignInIn,
    request: Request,
    response: Response,
    session: SessionDep,
    accounts: AccountsDep,
) -> AccountOut:
    check_origin(request)
    try:
        user = await accounts.check_password(
            session, payload.email, payload.password, _address(request)
        )
    except AccountError as error:
        raise _failed(error) from error
    _remember(request, response, await accounts.start(session, user))
    return await _state(request, session, accounts, user)


@router.post("/sign-out", status_code=status.HTTP_204_NO_CONTENT)
async def sign_out(request: Request, session: SessionDep, accounts: AccountsDep) -> Response:
    check_origin(request)
    if token := request.cookies.get(SESSION_COOKIE):
        await accounts.sign_out(session, token)
    response = Response(status_code=status.HTTP_204_NO_CONTENT)
    response.delete_cookie(SESSION_COOKIE)
    return response


@router.post("/invitation", response_model=InvitationOut)
async def invitation(
    payload: InvitationIn, session: SessionDep, accounts: AccountsDep
) -> InvitationOut:
    """Whom an invitation is for."""
    found = await accounts.invite(session, payload.token)
    if found is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, "This invitation is too old or was used. Ask for a new one."
        )
    team = await session.get(Team, found.team_id) if found.team_id else None
    return InvitationOut(
        email=found.email,
        team=team.name if team else None,
        has_account=bool(await session.scalar(select(User.id).where(User.email == found.email))),
    )


@router.post("/forgot", status_code=status.HTTP_204_NO_CONTENT)
async def forgot_password(
    payload: ForgotIn,
    request: Request,
    later: BackgroundTasks,
    session: SessionDep,
    accounts: AccountsDep,
) -> Response:
    """Email a link that sets a new password. Says the same whether or not there is an account."""
    check_origin(request)
    mailer: Mailer = request.app.state.mailer
    if not mailer.on:
        raise HTTPException(status.HTTP_409_CONFLICT, "this server sends no email")
    try:
        accounts.count_reset(payload.email, _address(request))
    except AccountError as error:
        raise _failed(error) from error
    made = await accounts.start_reset(session, payload.email)
    if made and made[0].email:
        settings: Settings = request.app.state.settings
        later.add_task(mailer.send, *reset_mail(settings, made[0].email, made[1]))
    return Response(status_code=status.HTTP_204_NO_CONTENT, background=later)


# Also there without an account, and for a key: both can use the AI.
@router.get("/usage", response_model=UsageOut, dependencies=[Depends(require_viewer)])
async def usage(request: Request, session: SessionDep) -> UsageOut:
    """The credits used and left this month."""
    return await month_so_far(session, request.app.state.settings)


@router.get("/usage/history", response_model=HistoryOut, dependencies=[Depends(require_viewer)])
async def usage_history(
    session: SessionDep, offset: Annotated[int, Query(ge=-840, le=840)] = 0
) -> HistoryOut:
    """Where the credits went. ``offset`` is the viewer's clock less UTC, in minutes."""
    return await history(session, timedelta(minutes=offset))


@router.post("/reset", response_model=AccountOut)
async def reset_password(
    payload: ResetIn,
    request: Request,
    response: Response,
    session: SessionDep,
    accounts: AccountsDep,
) -> AccountOut:
    """Set a new password with a link made by ``python -m app.reset_password``, and sign in."""
    check_origin(request)
    try:
        user = await accounts.finish_reset(session, payload.token, payload.password)
    except AccountError as error:
        raise _failed(error) from error
    _remember(request, response, await accounts.start(session, user))
    return await _state(request, session, accounts, user)


@router.patch("", response_model=AccountOut)
async def rename(
    payload: NameIn, request: Request, session: SessionDep, accounts: AccountsDep, user: PersonDep
) -> AccountOut:
    user.name = payload.name
    await session.commit()
    return await _state(request, session, accounts, user)


@router.post("/password", status_code=status.HTTP_204_NO_CONTENT)
async def change_password(
    payload: PasswordIn,
    request: Request,
    session: SessionDep,
    accounts: AccountsDep,
    user: PersonDep,
) -> Response:
    """Set a new password. Signs out every other browser."""
    try:
        await accounts.confirm(user, payload.current)
        await accounts.set_password(
            session, user, payload.new, keep=request.cookies.get(SESSION_COOKIE)
        )
    except AccountError as error:
        raise _failed(error) from error
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/turn-off", status_code=status.HTTP_204_NO_CONTENT)
async def turn_off(
    payload: ConfirmIn, session: SessionDep, accounts: AccountsDep, user: PersonDep
) -> Response:
    """Go back to using the app on one's own computer without an account. The library stays."""
    if not await accounts.can_turn_off(session, user):
        raise HTTPException(status.HTTP_409_CONFLICT, "other people have accounts here")
    try:
        await accounts.confirm(user, payload.password)
    except AccountError as error:
        raise _failed(error) from error
    await accounts.turn_off(session, user)
    response = Response(status_code=status.HTTP_204_NO_CONTENT)
    response.delete_cookie(SESSION_COOKIE)
    return response


@router.post("/delete", status_code=status.HTTP_204_NO_CONTENT)
async def delete_account(
    payload: ConfirmIn,
    request: Request,
    session: SessionDep,
    accounts: AccountsDep,
    user: PersonDep,
) -> Response:
    """Delete the account with its papers, notes and everything else. This can't be undone."""
    if user.id == LOCAL_USER_ID:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "the account of the person who set up this IntuitRead can't be deleted",
        )
    for member in await session.scalars(select(TeamMember).where(TeamMember.user_id == user.id)):
        if await is_last_owner(session, member):
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "You are the only owner of a team. Make someone else an owner, or delete the team.",
            )
    try:
        await accounts.confirm(user, payload.password)
    except AccountError as error:
        raise _failed(error) from error
    await discard_account(request.app.state, session, user)
    response = Response(status_code=status.HTTP_204_NO_CONTENT)
    response.delete_cookie(SESSION_COOKIE)
    return response


@router.get("/keys", response_model=list[KeyOut])
async def list_keys(session: SessionDep, user: PersonDep) -> list[AccessKey]:
    query = (
        select(AccessKey).where(AccessKey.user_id == user.id).order_by(AccessKey.created_at.desc())
    )
    return list((await session.scalars(query)).all())


@router.post("/keys", response_model=NewKeyOut, status_code=status.HTTP_201_CREATED)
async def make_key(
    payload: KeyIn, session: SessionDep, accounts: AccountsDep, user: PersonDep
) -> NewKeyOut:
    """Make a key for another program, such as the MCP server. It is shown only now."""
    try:
        key, secret = await accounts.make_key(session, user, payload.name)
    except AccountError as error:
        raise _failed(error) from error
    return NewKeyOut(**KeyOut.model_validate(key).model_dump(), secret=secret)


@router.delete("/keys/{key_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_key(key_id: str, session: SessionDep, user: PersonDep) -> Response:
    key = await session.get(AccessKey, key_id)
    if key is None or key.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "key not found")
    await session.delete(key)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
