"""Making an account, signing in and out, and keys for other programs."""

from datetime import datetime, timedelta
from ipaddress import ip_network
from typing import Annotated
from urllib.parse import unquote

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
    NOTICE_COOKIE,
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
    OpenBrowser,
    SentCode,
    TooManyTriesError,
    WrongPasswordError,
)
from app.services.bot_check import NOT_PASSED, BotCheck
from app.services.browser_name import browser_name
from app.services.credit_grants import (
    STARTER_CREDITS,
    Starter,
    StarterError,
    claim_starter,
    is_admin,
    starters,
)
from app.services.mailer import Mailer, code_mail, email_changed_mail, reset_mail
from app.services.plans import HistoryOut, UsageOut, history, month_so_far
from app.services.team_keys import TeamKeys
from app.services.teams import is_last_owner, remove_member

router = APIRouter(prefix="/account", tags=["account"])

Password = Annotated[str, Field(max_length=200)]
Email = Annotated[str, Field(max_length=300)]
KeyName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]


class PersonOut(ORM):
    id: str
    name: str
    email: str | None
    # False for someone who only signs in with Google.
    has_password: bool = True
    # The address of the Google account they can sign in with.
    google: str | None = None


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
    # Whether this person can give others credits.
    admin: bool = False
    # Nobody can make an account without an invitation.
    invited_only: bool = False
    # A link for a forgotten password can be emailed.
    sends_mail: bool = False
    # People can sign in with Google.
    google: bool = False
    # The key of the check for bots that comes with making an account (app.services.bot_check).
    bot_check: str | None = None
    # A code was sent to the address given. Goes back with it to /account/email-check.
    email_check: str | None = None
    # How it went with Google, told once to the page that opens after.
    notice: str | None = None


class SignUpIn(BaseModel):
    name: Name
    email: Email
    password: Password
    # What an invitation's link carries.
    invitation: Annotated[str | None, Field(max_length=200)] = None
    # What the check for bots gave the browser.
    bot_check: Annotated[str | None, Field(max_length=2048)] = None


class SignInIn(BaseModel):
    email: Email
    password: Password


class NameIn(BaseModel):
    name: Name


class PasswordIn(BaseModel):
    current: Password = ""
    new: Password


class ConfirmIn(BaseModel):
    # Empty from someone who has none.
    password: Password = ""


class EmailIn(ConfirmIn):
    email: Email


class CodeIn(BaseModel):
    ticket: Annotated[str, Field(max_length=200)]
    code: Annotated[str, Field(max_length=20)]


class BrowserOut(ORM):
    name: str
    last_used: datetime
    this_one: bool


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


def failed(error: AccountError) -> HTTPException:
    code = status.HTTP_422_UNPROCESSABLE_CONTENT
    if isinstance(error, TooManyTriesError):
        code = status.HTTP_429_TOO_MANY_REQUESTS
    elif isinstance(error, WrongPasswordError):
        code = status.HTTP_403_FORBIDDEN
    return HTTPException(code, str(error))


def visitor(request: Request) -> str:
    address = request.client.host if request.client else ""
    # One visitor has a whole /64 of IPv6 addresses to choose from.
    return str(ip_network(f"{address}/64", strict=False)) if ":" in address else address


async def let_in(
    request: Request, response: Response, session: SessionDep, accounts: Accounts, user: User
) -> None:
    """Sign this browser in."""
    token = await accounts.start(session, user, browser_name(request.headers.get("user-agent")))
    _remember(request, response, token)


async def _send_code(request: Request, sent: SentCode) -> None:
    mailer: Mailer = request.app.state.mailer
    if not await mailer.send(*code_mail(sent.email, sent.code)):
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "The email with your code could not be sent. Try again in a while.",
        )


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


async def account_state(
    request: Request, session: SessionDep, accounts: Accounts, user: User | None
) -> AccountOut:
    settings: Settings = request.app.state.settings
    on = await accounts.on()
    person = None
    if user:
        google = await accounts.google_account(session, user)
        person = PersonOut(
            id=user.id,
            name=user.name,
            email=user.email,
            has_password=user.password_hash is not None,
            google=google.email if google else None,
        )
    return AccountOut(
        on=on,
        owner=not on or (user is not None and user.id == LOCAL_USER_ID),
        admin=user is not None and is_admin(settings, user),
        user=person,
        available=settings.accounts is not AccountsMode.OFF,
        takes_over=user is None and await accounts.takes_over(session),
        invited_only=settings.sign_ups is SignUps.INVITED,
        sends_mail=request.app.state.mailer.on,
        google=request.app.state.google.on,
        bot_check=settings.turnstile_site_key,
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
    state = await account_state(request, session, accounts, user)
    if notice := request.cookies.get(NOTICE_COOKIE):
        state.notice = unquote(notice)
        response.delete_cookie(NOTICE_COOKIE)
    return state


@router.post("/sign-up", response_model=AccountOut, status_code=status.HTTP_201_CREATED)
async def sign_up(
    payload: SignUpIn,
    request: Request,
    response: Response,
    session: SessionDep,
    accounts: AccountsDep,
) -> AccountOut:
    """Make an account and sign in with it. On someone's own computer, the first account made
    gets the library that is there, and from then on people have to sign in. Where email can be
    sent, a code goes to the address first (/email-check)."""
    check_origin(request)
    bots: BotCheck = request.app.state.bot_check
    if not await bots.passed(payload.bot_check, visitor(request)):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, NOT_PASSED)
    try:
        made = await accounts.sign_up(
            session,
            payload.name,
            payload.email,
            payload.password,
            visitor(request),
            payload.invitation,
            check_email=request.app.state.mailer.on,
        )
    except AccountError as error:
        raise failed(error) from error
    if isinstance(made, SentCode):
        await _send_code(request, made)
        response.status_code = status.HTTP_202_ACCEPTED
        state = await account_state(request, session, accounts, None)
        return state.model_copy(update={"email_check": made.ticket})
    await let_in(request, response, session, accounts, made)
    return await account_state(request, session, accounts, made)


@router.post("/email-check", response_model=AccountOut)
async def check_email(
    payload: CodeIn,
    request: Request,
    response: Response,
    later: BackgroundTasks,
    session: SessionDep,
    accounts: AccountsDep,
) -> AccountOut:
    """Make the account, or change the address, that a code was sent for."""
    check_origin(request)
    viewer = await browser_user(request, accounts, session)
    old = viewer.email if viewer else None
    try:
        user = await accounts.finish_email_check(
            session, payload.ticket, payload.code, visitor(request), viewer
        )
    except AccountError as error:
        raise failed(error) from error
    if viewer is None or user.id != viewer.id:
        await let_in(request, response, session, accounts, user)
    elif old and user.email:
        later.add_task(request.app.state.mailer.send, *email_changed_mail(old, user.email))
    return await account_state(request, session, accounts, user)


@router.post("/email", response_model=AccountOut)
async def change_email(
    payload: EmailIn,
    request: Request,
    session: SessionDep,
    accounts: AccountsDep,
    user: PersonDep,
) -> AccountOut:
    """Change the address someone signs in with. Where email can be sent, a code goes to the new
    one first (/email-check)."""
    try:
        await accounts.confirm(session, user, payload.password, request.cookies.get(SESSION_COOKIE))
        sent = await accounts.change_email(
            session, user, payload.email, check_email=request.app.state.mailer.on
        )
    except AccountError as error:
        raise failed(error) from error
    if sent:
        await _send_code(request, sent)
    state = await account_state(request, session, accounts, user)
    return state.model_copy(update={"email_check": sent.ticket if sent else None})


@router.get("/browsers", response_model=list[BrowserOut])
async def browsers(
    request: Request, session: SessionDep, accounts: AccountsDep, user: PersonDep
) -> list[OpenBrowser]:
    """Where someone is signed in."""
    return await accounts.browsers(session, user, request.cookies[SESSION_COOKIE])


@router.post("/sign-out-others", status_code=status.HTTP_204_NO_CONTENT)
async def sign_out_others(
    request: Request, session: SessionDep, accounts: AccountsDep, user: PersonDep
) -> Response:
    await accounts.sign_out_others(session, user, request.cookies[SESSION_COOKIE])
    return Response(status_code=status.HTTP_204_NO_CONTENT)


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
            session, payload.email, payload.password, visitor(request)
        )
    except AccountError as error:
        raise failed(error) from error
    await let_in(request, response, session, accounts, user)
    return await account_state(request, session, accounts, user)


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
        accounts.count_reset(payload.email, visitor(request))
    except AccountError as error:
        raise failed(error) from error
    made = await accounts.start_reset(session, payload.email)
    if made and made[0].email:
        settings: Settings = request.app.state.settings
        later.add_task(mailer.send, *reset_mail(settings, made[0].email, made[1]))
    return Response(status_code=status.HTTP_204_NO_CONTENT, background=later)


# Also there without an account, and for a key: both can use the AI.
@router.get("/usage", response_model=UsageOut, dependencies=[Depends(require_viewer)])
async def usage(request: Request, session: SessionDep) -> UsageOut:
    """The credits used and left this month."""
    used = await month_so_far(session, request.app.state.settings)
    team_keys: TeamKeys | None = request.app.state.team_keys
    if team_keys is not None and await team_keys.for_viewer() is not None:
        used.team_keys = True
    return used


@router.get("/usage/history", response_model=HistoryOut, dependencies=[Depends(require_viewer)])
async def usage_history(
    session: SessionDep, offset: Annotated[int, Query(ge=-840, le=840)] = 0
) -> HistoryOut:
    """Where the credits went. ``offset`` is the viewer's clock less UTC, in minutes."""
    return await history(session, timedelta(minutes=offset))


class StarterOut(BaseModel):
    """A first step that gives credits."""

    name: Starter
    credits: int = STARTER_CREDITS
    done: bool
    claimed: bool


@router.get("/starters", response_model=list[StarterOut])
async def first_steps(request: Request, session: SessionDep, user: PersonDep) -> list[StarterOut]:
    """The first steps and how far this person is. None where nothing is limited."""
    settings: Settings = request.app.state.settings
    if not settings.in_production:
        return []
    return [
        StarterOut(name=name, done=done, claimed=claimed)
        for name, done, claimed in await starters(session, user)
    ]


@router.post("/starters/{name}", status_code=status.HTTP_204_NO_CONTENT)
async def claim_first_step(
    name: Starter, request: Request, session: SessionDep, user: PersonDep
) -> None:
    """Add the credits for a first step that was done."""
    settings: Settings = request.app.state.settings
    if not settings.in_production:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "nothing is limited here")
    try:
        await claim_starter(session, settings, user.id, name)
    except StarterError as error:
        raise HTTPException(status.HTTP_409_CONFLICT, str(error)) from error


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
        raise failed(error) from error
    await let_in(request, response, session, accounts, user)
    return await account_state(request, session, accounts, user)


@router.patch("", response_model=AccountOut)
async def rename(
    payload: NameIn, request: Request, session: SessionDep, accounts: AccountsDep, user: PersonDep
) -> AccountOut:
    user.name = payload.name
    await session.commit()
    return await account_state(request, session, accounts, user)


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
        await accounts.confirm(session, user, payload.current, request.cookies.get(SESSION_COOKIE))
        await accounts.set_password(
            session, user, payload.new, keep=request.cookies.get(SESSION_COOKIE)
        )
    except AccountError as error:
        raise failed(error) from error
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/turn-off", status_code=status.HTTP_204_NO_CONTENT)
async def turn_off(
    payload: ConfirmIn,
    request: Request,
    session: SessionDep,
    accounts: AccountsDep,
    user: PersonDep,
) -> Response:
    """Go back to using the app on one's own computer without an account. The library stays."""
    if not await accounts.can_turn_off(session, user):
        raise HTTPException(status.HTTP_409_CONFLICT, "other people have accounts here")
    try:
        await accounts.confirm(session, user, payload.password, request.cookies.get(SESSION_COOKIE))
    except AccountError as error:
        raise failed(error) from error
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
    """Delete the account with its papers, notes and everything else. This can't be undone.
    Without the only account on someone's own computer, the app opens there as if it were new."""
    only_one = await accounts.can_turn_off(session, user)
    if user.id == LOCAL_USER_ID and not only_one:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "You set up this IntuitRead and other people have accounts on it, so yours can’t be "
            "deleted while they do.",
        )
    for member in await session.scalars(select(TeamMember).where(TeamMember.user_id == user.id)):
        if await is_last_owner(session, member):
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "You are the only owner of a team. Make someone else an owner, or delete the team.",
            )
    try:
        await accounts.confirm(session, user, payload.password, request.cookies.get(SESSION_COOKIE))
    except AccountError as error:
        raise failed(error) from error
    # Teams that they chose to leave their shared notes with keep a copy, without their name.
    theirs = select(TeamMember).where(TeamMember.user_id == user.id)
    for member in (await session.scalars(theirs)).all():
        await remove_member(session, member)
    await discard_account(request.app.state, session, user)
    if only_one:
        await accounts.start_over(session)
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
        raise failed(error) from error
    return NewKeyOut(**KeyOut.model_validate(key).model_dump(), secret=secret)


@router.delete("/keys/{key_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_key(key_id: str, session: SessionDep, user: PersonDep) -> Response:
    key = await session.get(AccessKey, key_id)
    if key is None or key.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "key not found")
    await session.delete(key)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
