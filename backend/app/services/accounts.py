"""Accounts: who has one, signing in and out, and keys for other programs.

On someone's own computer the app starts without accounts, and everything belongs to the person
there. Accounts are on from the moment the first one is made. That account takes over the library
that was there, by becoming the person it already belonged to (app.core.viewer.LOCAL_USER_ID), so
nothing has to be moved. A hosted copy has ACCOUNTS=on, and nobody takes anything over.

What a browser or program holds to be let in is random and kept here only as a hash, so that a
copy of the database lets nobody in.
"""

import asyncio
import re
import secrets
import time
import unicodedata
from collections import defaultdict, deque
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from hashlib import sha256

from argon2 import PasswordHasher
from argon2.exceptions import Argon2Error, InvalidHashError
from sqlalchemy import and_, delete, exists, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import AccountsMode, Settings, SignUps
from app.core.viewer import LOCAL_USER_ID
from app.db.models import (
    AccessKey,
    EmailCheck,
    GoogleAccount,
    Invite,
    PasswordReset,
    SignIn,
    Team,
    TeamMember,
    User,
)
from app.services.google_sign_in import GoogleIdentity
from app.services.mailboxes import is_throwaway, mailbox_of, plain_email
from app.services.teams import add_workspace

SIGNED_IN_FOR = timedelta(days=60)
RENEW_AFTER = timedelta(days=1)
RESET_WITHIN = timedelta(hours=2)
INVITED_FOR = timedelta(days=14)
CODE_WITHIN = timedelta(minutes=30)
CODE_TRIES = 5
# Someone without a password shows that it is them by having signed in just now.
JUST_NOW = timedelta(minutes=10)
KEY_PREFIX = "ir_"
MAX_KEYS = 20
MIN_PASSWORD = 10

SAME_MAILBOX = (
    "An account was made with this mailbox already. Sign in to that one, or use another address."
)
THROWAWAY = "Use an address you keep. This one is from a service for throwaway email."
MANY_FROM_HERE = (
    "Many accounts were made from your network today. Continue with Google if you can, or try "
    "again tomorrow."
)
HAS_ACCOUNT = "There is an account with this email already. Sign in."
# Without the marks that separate or wrap addresses in an email's header.
_EMAIL = re.compile(r"[^@\s,;:<>()\[\]\"\\]+@[^@\s,;:<>()\[\]\"\\]+\.[^@\s,;:<>()\[\]\"\\]+")
_DOMAIN = re.compile(r"[^\W_](?:[\w.\-]*[^\W_])?")
_hasher = PasswordHasher()
# Checked when there is no such account, so that the answer takes as long as when there is one.
_NOBODY = _hasher.hash(secrets.token_urlsafe(16))


class AccountError(Exception):
    """Something the person can put right. The message is shown to them."""


class WrongPasswordError(AccountError):
    pass


class TooManyTriesError(AccountError):
    pass


@dataclass(frozen=True)
class SentCode:
    """What proves that an address is someone's: the code that goes to it, and the ticket that
    stays in the browser."""

    email: str
    ticket: str
    code: str


@dataclass(frozen=True)
class OpenBrowser:
    name: str
    last_used: datetime
    this_one: bool


def tidy_email(email: str) -> str:
    found = plain_email(email)
    if (
        len(found) > 254
        or not _EMAIL.fullmatch(found)
        # Characters that are not seen, which make two addresses look like one.
        or any(unicodedata.category(char).startswith("C") for char in found)
        or not _DOMAIN.fullmatch(found.rpartition("@")[2])
    ):
        raise AccountError("That doesn’t look like an email address.")
    return found


def _hashed(token: str) -> str:
    return sha256(token.encode()).hexdigest()


def _google_account(google: GoogleIdentity, user: User) -> GoogleAccount:
    return GoogleAccount(subject=google.subject, user_id=user.id, email=google.email[:254])


def _aware(moment: datetime) -> datetime:
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)  # SQLite forgets the zone


async def _hash_password(password: str, email: str) -> str:
    if len(password.strip()) < MIN_PASSWORD:
        raise AccountError(f"Use a password of at least {MIN_PASSWORD} characters.")
    if password.strip().lower() == email:
        raise AccountError("Use a password that isn’t your email address.")
    return await asyncio.to_thread(_hasher.hash, password)


async def _matches(password_hash: str | None, password: str) -> bool:
    def check() -> bool:
        try:
            return _hasher.verify(password_hash or _NOBODY, password)
        except (Argon2Error, InvalidHashError):
            return False

    return await asyncio.to_thread(check) and password_hash is not None


class Tries:
    """Slows down guessing: so many tries for one name in a while. Kept in memory."""

    def __init__(
        self,
        limit: int,
        within_seconds: float,
        message: str = "Too many tries. Wait a few minutes and try again.",
    ) -> None:
        self._message = message
        self._limit = limit
        self._within = within_seconds
        self._made: defaultdict[str, deque[float]] = defaultdict(deque)

    def count(self, name: str) -> None:
        self.check(name)
        self._made[name].append(time.monotonic())

    def check(self, name: str) -> None:
        """Whether one more would be too many, without counting one."""
        now = time.monotonic()
        if len(self._made) > 10_000:
            self._made = defaultdict(
                deque, {n: m for n, m in self._made.items() if m and m[-1] > now - self._within}
            )
        made = self._made[name]
        while made and made[0] < now - self._within:
            made.popleft()
        if len(made) >= self._limit:
            raise TooManyTriesError(self._message)

    def forget(self, name: str) -> None:
        self._made.pop(name, None)


class Accounts:
    def __init__(self, settings: Settings, sessions: async_sessionmaker[AsyncSession]) -> None:
        self._settings = settings
        self._sessions = sessions
        # Whether anyone has an account; None until it has been looked up.
        self._any: bool | None = None
        self._by_email = Tries(10, 15 * 60)
        self._by_address = Tries(60, 15 * 60)
        self._resets = Tries(3, 60 * 60)
        self._codes = Tries(5, 60 * 60)
        self._invites = Tries(60, 60 * 60)
        self._invited = Tries(10, 60 * 60)
        self._made_from = Tries(settings.sign_ups_per_network, 24 * 60 * 60, MANY_FROM_HERE)

    async def on(self) -> bool:
        """Whether people have to sign in."""
        if self._settings.accounts is not AccountsMode.AUTO:
            return self._settings.accounts is AccountsMode.ON
        if self._any is None:
            async with self._sessions() as session:
                self._any = bool(
                    await session.scalar(select(exists().where(User.email.is_not(None))))
                )
        return self._any

    async def takes_over(self, session: AsyncSession) -> bool:
        """Whether the next account made gets the library that is here."""
        if self._settings.in_production:
            return False
        return bool(
            await session.scalar(
                select(exists().where(User.id == LOCAL_USER_ID, User.email.is_(None)))
            )
        )

    # Signing up and in

    async def sign_up(
        self,
        session: AsyncSession,
        name: str,
        email: str,
        password: str,
        address: str,
        invitation: str | None = None,
        *,
        check_email: bool = False,
    ) -> User | SentCode:
        """Make an account, or with ``check_email`` first a code for finish_email_check. An
        invitation went to the address already, but someone who makes one for a team is shown its
        link too, so on a hosted copy that alone doesn't show whose address it is."""
        self._by_address.count(address)
        email = tidy_email(email)
        invite = await self._may_sign_up(session, email, invitation)
        mailbox = await self._new_mailbox(session, email, invite, address)
        password_hash = await _hash_password(password, email)
        if check_email and (invite is None or mailbox):
            await self._must_be_free(session, email)
            return await self._send_code(
                session, email, name=name, password_hash=password_hash, invite=invite
            )
        return await self._add_user(
            session,
            invite,
            address,
            name=name,
            email=email,
            password_hash=password_hash,
            mailbox=mailbox,
        )

    async def _new_mailbox(
        self, session: AsyncSession, email: str, invite: Invite | None, address: str
    ) -> str | None:
        """Keeps one person from making many accounts on a hosted copy, where each new one costs
        money. The mailbox to make this one with, or None where that doesn't matter: on someone's
        own computer, and for those whom whoever runs the copy invited (app.invite)."""
        if not self._settings.in_production or (invite and invite.team_id is None):
            return None
        if is_throwaway(email):
            raise AccountError(THROWAWAY)
        mailbox = mailbox_of(email)
        await self._must_be_free(session, email)
        if await session.scalar(select(exists().where(User.mailbox == mailbox))):
            raise AccountError(SAME_MAILBOX)
        self._made_from.check(address)
        return mailbox

    async def _may_sign_up(
        self, session: AsyncSession, email: str, invitation: str | None
    ) -> Invite | None:
        if self._settings.accounts is AccountsMode.OFF:
            raise AccountError("Accounts are turned off on this server.")
        invite = await self.invite(session, invitation) if invitation else None
        if invitation and invite is None:
            raise AccountError("This invitation is too old or was used. Ask for a new one.")
        if invite and invite.email != email:
            raise AccountError(f"This invitation is for {invite.email}. Use that address.")
        if invite is None and self._settings.sign_ups is SignUps.INVITED:
            raise AccountError("You need an invitation to make an account here.")
        return invite

    async def _must_be_free(self, session: AsyncSession, email: str) -> None:
        if await session.scalar(select(exists().where(User.email == email))):
            raise AccountError(HAS_ACCOUNT)

    async def _add_user(
        self,
        session: AsyncSession,
        invite: Invite | None,
        address: str,
        google: GoogleIdentity | None = None,
        *,
        mailbox: str | None,
        **details: object,
    ) -> User:
        if mailbox:
            self._made_from.count(address)
        try:
            user: User | None = None
            if await self.takes_over(session):
                user = await session.scalar(
                    update(User)
                    .where(User.id == LOCAL_USER_ID, User.email.is_(None))
                    .values(**details)
                    .returning(User)
                )
            if user is None:
                user = User(mailbox=mailbox, **details)
                session.add(user)
            if invite is not None:
                await session.flush()
                await self.use_invite(session, invite, user)
            if google is not None:
                await session.flush()
                session.add(_google_account(google, user))
            await session.commit()
        except IntegrityError as error:
            raise AccountError(HAS_ACCOUNT) from error
        self._any = True
        return user

    # Codes that show an address is someone's

    async def _send_code(
        self,
        session: AsyncSession,
        email: str,
        *,
        user_id: str | None = None,
        name: str = "",
        password_hash: str | None = None,
        invite: Invite | None = None,
    ) -> SentCode:
        # By mailbox, or ada+1, ada+2 and so on would each get as many.
        self._codes.count(mailbox_of(email))
        ticket, code = secrets.token_urlsafe(32), f"{secrets.randbelow(1_000_000):06}"
        now = datetime.now(UTC)
        await session.execute(delete(EmailCheck).where(EmailCheck.expires_at < now))
        session.add(
            EmailCheck(
                ticket_hash=_hashed(ticket),
                code_hash=_hashed(ticket + code),
                tries_left=CODE_TRIES,
                email=email,
                user_id=user_id,
                name=name,
                password_hash=password_hash,
                invite_id=invite.id if invite else None,
                expires_at=now + CODE_WITHIN,
            )
        )
        await session.commit()
        return SentCode(email, ticket, code)

    async def finish_email_check(
        self, session: AsyncSession, ticket: str, code: str, address: str, viewer: User | None
    ) -> User:
        """Make the account, or change the address, that the code was for."""
        self._by_address.count(address)
        # Counted before the code is looked at, so that many at once get no more tries.
        found = await session.scalar(
            update(EmailCheck)
            .where(EmailCheck.ticket_hash == _hashed(ticket), EmailCheck.tries_left > 0)
            .values(tries_left=EmailCheck.tries_left - 1)
            .returning(EmailCheck)
        )
        await session.commit()
        if found is None or _aware(found.expires_at) < datetime.now(UTC):
            raise AccountError("This code is too old or was tried too often. Ask for a new one.")
        if not secrets.compare_digest(found.code_hash, _hashed(ticket + code.strip())):
            raise AccountError("That isn’t the code in the email.")
        if found.user_id is None:
            invite = await session.get(Invite, found.invite_id) if found.invite_id else None
            mailbox = await self._new_mailbox(session, found.email, invite, address)
            await session.delete(found)
            return await self._add_user(
                session,
                invite,
                address,
                mailbox=mailbox,
                name=found.name,
                email=found.email,
                password_hash=found.password_hash,
                email_confirmed=True,
            )
        if viewer is None or viewer.id != found.user_id:
            raise AccountError("Sign in first, then change your email again.")
        await session.delete(found)
        await self._set_email(session, viewer, found.email, confirmed=True)
        return viewer

    async def change_email(
        self, session: AsyncSession, user: User, email: str, *, check_email: bool
    ) -> SentCode | None:
        """Change someone's address, or with ``check_email`` first a code for
        finish_email_check."""
        email = tidy_email(email)
        if email == user.email:
            raise AccountError("That is your email address already.")
        await self._must_be_free(session, email)
        if check_email:
            return await self._send_code(session, email, user_id=user.id)
        await self._set_email(session, user, email, confirmed=False)
        return None

    async def _set_email(
        self, session: AsyncSession, user: User, email: str, *, confirmed: bool
    ) -> None:
        user.email, user.email_confirmed = email, confirmed
        # A link for a forgotten password went to the old address.
        await session.execute(delete(PasswordReset).where(PasswordReset.user_id == user.id))
        try:
            await session.commit()
        except IntegrityError as error:
            await session.rollback()
            raise AccountError(HAS_ACCOUNT) from error

    # Google

    async def google_account(self, session: AsyncSession, user: User) -> GoogleAccount | None:
        found: GoogleAccount | None = await session.scalar(
            select(GoogleAccount).where(GoogleAccount.user_id == user.id)
        )
        return found

    async def google_sign_in(
        self, session: AsyncSession, google: GoogleIdentity, address: str, invitation: str | None
    ) -> User:
        """The account of whoever Google says this is, made now if they had none."""
        self._by_address.count(address)
        known = await session.get(GoogleAccount, google.subject)
        if known and (user := await session.get(User, known.user_id)):
            return await self._joined(session, user, invitation)
        email = tidy_email(google.email)
        user = await session.scalar(select(User).where(User.email == email))
        if user is None:
            invite = await self._may_sign_up(session, email, invitation)
            mailbox = await self._new_mailbox(session, email, invite, address)
            return await self._add_user(
                session,
                invite,
                address,
                google,
                mailbox=mailbox,
                name=google.name[:120] or email.split("@")[0],
                email=email,
                email_confirmed=True,
            )
        # Whoever made the account may only have claimed the address, and Google may have checked
        # it long ago. Letting either in could open one person's library to another.
        if not (user.email_confirmed and google.runs_the_address):
            raise AccountError(
                f"There is an account with {email} already. Sign in with its password, then "
                "connect Google in Account settings."
            )
        await self.connect_google(session, user, google)
        return await self._joined(session, user, invitation)

    async def _joined(self, session: AsyncSession, user: User, invitation: str | None) -> User:
        invite = await self.invite(session, invitation) if invitation else None
        if invite:
            if invite.email != user.email:
                raise AccountError(f"This invitation is for {invite.email}. Use that address.")
            await self.use_invite(session, invite, user)
            await session.commit()
        return user

    async def connect_google(
        self, session: AsyncSession, user: User, google: GoogleIdentity
    ) -> None:
        known = await session.get(GoogleAccount, google.subject)
        if known and known.user_id != user.id:
            raise AccountError(f"{google.email} is connected to another account here.")
        if known is None:
            if await self.google_account(session, user):
                raise AccountError("Another Google account is connected. Disconnect it first.")
            session.add(_google_account(google, user))
            await session.commit()

    async def disconnect_google(self, session: AsyncSession, user: User) -> None:
        if user.password_hash is None:
            raise AccountError("Set a password first, or you could not sign in any more.")
        await session.execute(delete(GoogleAccount).where(GoogleAccount.user_id == user.id))
        await session.commit()

    async def check_password(
        self, session: AsyncSession, email: str, password: str, address: str
    ) -> User:
        email = plain_email(email)
        self._by_address.count(address)
        self._by_email.count(email)
        user = await session.scalar(select(User).where(User.email == email))
        if not await _matches(user.password_hash if user else None, password) or user is None:
            raise WrongPasswordError("That email and password don’t match an account.")
        self._by_email.forget(email)
        if user.password_hash and _hasher.check_needs_rehash(user.password_hash):
            user.password_hash = await asyncio.to_thread(_hasher.hash, password)
        return user

    async def start(self, session: AsyncSession, user: User, browser: str | None = None) -> str:
        """Sign a browser in. Returns what it has to hold. Commits."""
        token = secrets.token_urlsafe(32)
        now = datetime.now(UTC)
        await session.execute(delete(SignIn).where(SignIn.expires_at < now))
        session.add(
            SignIn(
                token_hash=_hashed(token),
                user_id=user.id,
                browser=browser,
                expires_at=now + SIGNED_IN_FOR,
            )
        )
        await session.commit()
        return token

    async def signed_in(self, session: AsyncSession, token: str) -> User | None:
        found = (
            await session.execute(
                select(User, SignIn.expires_at)
                .join(SignIn, SignIn.user_id == User.id)
                .where(SignIn.token_hash == _hashed(token))
            )
        ).first()
        if found is None or _aware(found[1]) < datetime.now(UTC):
            return None
        user: User = found[0]
        return user

    async def renew(self, session: AsyncSession, token: str) -> bool:
        """Keep someone who comes back signed in. Whether the browser has to be told."""
        row = await session.get(SignIn, _hashed(token))
        now = datetime.now(UTC)
        if row is None or _aware(row.expires_at) - now > SIGNED_IN_FOR - RENEW_AFTER:
            return False
        row.expires_at = now + SIGNED_IN_FOR
        await session.commit()
        return True

    async def browsers(self, session: AsyncSession, user: User, token: str) -> list[OpenBrowser]:
        """Where someone is signed in: here, then the latest first."""
        rows = await session.scalars(
            select(SignIn)
            .where(SignIn.user_id == user.id, SignIn.expires_at > datetime.now(UTC))
            .order_by(SignIn.expires_at.desc())
        )
        found = [
            OpenBrowser(
                name=row.browser or "A browser",
                # It is renewed when used, at most once a day.
                last_used=_aware(row.expires_at) - SIGNED_IN_FOR,
                this_one=row.token_hash == _hashed(token),
            )
            for row in rows
        ]
        return sorted(found, key=lambda browser: not browser.this_one)

    async def sign_out_others(self, session: AsyncSession, user: User, token: str) -> None:
        await session.execute(
            delete(SignIn).where(SignIn.user_id == user.id, SignIn.token_hash != _hashed(token))
        )
        await session.commit()

    async def sign_out(self, session: AsyncSession, token: str) -> None:
        await session.execute(delete(SignIn).where(SignIn.token_hash == _hashed(token)))
        await session.commit()

    # Invitations

    async def make_invite(
        self, session: AsyncSession, email: str, team_id: str | None = None
    ) -> str:
        """What goes in a link with which someone can make an account, and join a team."""
        email = tidy_email(email)
        if team_id is None and await session.scalar(select(exists().where(User.email == email))):
            raise AccountError(f"{email} has an account already.")
        token = secrets.token_urlsafe(32)
        now = datetime.now(UTC)
        await session.execute(
            delete(Invite).where(
                or_(
                    Invite.expires_at < now,
                    and_(Invite.email == email, Invite.team_id == team_id),
                )
            )
        )
        session.add(
            Invite(
                token_hash=_hashed(token),
                email=email,
                team_id=team_id,
                expires_at=now + INVITED_FOR,
            )
        )
        await session.commit()
        return token

    async def invite(self, session: AsyncSession, token: str) -> Invite | None:
        found = await session.scalar(select(Invite).where(Invite.token_hash == _hashed(token)))
        return found if found and _aware(found.expires_at) > datetime.now(UTC) else None

    async def use_invite(self, session: AsyncSession, invite: Invite, user: User) -> None:
        """Does not commit."""
        if invite.team_id and await session.get(TeamMember, (invite.team_id, user.id)) is None:
            session.add(TeamMember(team_id=invite.team_id, user_id=user.id))
            await add_workspace(session, await session.get_one(Team, invite.team_id), user.id)
        await session.delete(invite)

    # Passwords

    async def confirm(
        self, session: AsyncSession, user: User, password: str, token: str | None
    ) -> None:
        """Ask for the password again before something that matters. Someone who has none has to
        have signed in just now."""
        if user.password_hash is None:
            row = await session.get(SignIn, _hashed(token or ""))
            if row is None or datetime.now(UTC) - _aware(row.created_at) > JUST_NOW:
                raise WrongPasswordError(
                    "To show that it’s you, sign out and in again with Google, then do this "
                    "within ten minutes."
                )
            return
        self._by_email.count(user.email or user.id)
        if not await _matches(user.password_hash, password):
            raise WrongPasswordError("That isn’t your password.")
        self._by_email.forget(user.email or user.id)

    async def set_password(
        self, session: AsyncSession, user: User, password: str, *, keep: str | None = None
    ) -> None:
        """Also signs out every other browser: whoever knew the old password is out."""
        user.password_hash = await _hash_password(password, user.email or "")
        others = delete(SignIn).where(SignIn.user_id == user.id)
        if keep:
            others = others.where(SignIn.token_hash != _hashed(keep))
        await session.execute(others)
        await session.execute(delete(PasswordReset).where(PasswordReset.user_id == user.id))
        await session.commit()

    async def start_reset(self, session: AsyncSession, email: str) -> tuple[User, str] | None:
        """What goes in a link that sets a new password, or None without such an account."""
        user = await session.scalar(select(User).where(User.email == plain_email(email)))
        if user is None:
            return None
        token = secrets.token_urlsafe(32)
        await session.execute(delete(PasswordReset).where(PasswordReset.user_id == user.id))
        session.add(
            PasswordReset(
                token_hash=_hashed(token),
                user_id=user.id,
                expires_at=datetime.now(UTC) + RESET_WITHIN,
            )
        )
        await session.commit()
        return user, token

    def count_invite(self, inviter: str, email: str) -> None:
        """An invitation is an email to anyone, in the inviter's words."""
        self._invites.count(inviter)
        self._invited.count(email)

    def count_reset(self, email: str, address: str) -> None:
        """Keeps someone from having many emails sent."""
        self._by_address.count(address)
        self._resets.count(plain_email(email))

    async def finish_reset(self, session: AsyncSession, token: str, password: str) -> User:
        found = await session.get(PasswordReset, _hashed(token))
        user = await session.get(User, found.user_id) if found else None
        if found is None or user is None or _aware(found.expires_at) < datetime.now(UTC):
            raise AccountError("This link has been used or is too old. Ask for a new one.")
        await self.set_password(session, user, password)
        self._by_email.forget(user.email or user.id)
        return user

    # Keys for other programs

    async def make_key(self, session: AsyncSession, user: User, name: str) -> tuple[AccessKey, str]:
        count = await session.scalar(select(func.count()).where(AccessKey.user_id == user.id))
        if (count or 0) >= MAX_KEYS:
            raise AccountError("You have as many keys as you can have. Remove one first.")
        secret = KEY_PREFIX + secrets.token_urlsafe(32)
        key = AccessKey(user_id=user.id, name=name, key_hash=_hashed(secret), ending=secret[-4:])
        session.add(key)
        await session.commit()
        return key, secret

    async def key_owner(self, session: AsyncSession, secret: str) -> User | None:
        found = (
            await session.execute(
                select(User, AccessKey)
                .join(AccessKey, AccessKey.user_id == User.id)
                .where(AccessKey.key_hash == _hashed(secret))
            )
        ).first()
        if found is None:
            return None
        user, key = found
        now = datetime.now(UTC)
        if key.last_used_at is None or now - _aware(key.last_used_at) > timedelta(minutes=10):
            key.last_used_at = now
            await session.commit()
        owner: User = user
        return owner

    # Leaving

    async def can_turn_off(self, session: AsyncSession, user: User) -> bool:
        """The only account on someone's own computer can be given up, and the library kept."""
        if self._settings.accounts is not AccountsMode.AUTO or user.id != LOCAL_USER_ID:
            return False
        return not await session.scalar(
            select(exists().where(User.email.is_not(None), User.id != user.id))
        )

    async def turn_off(self, session: AsyncSession, user: User) -> None:
        user.email = user.password_hash = None
        user.email_confirmed = False
        for kept in (SignIn, AccessKey, PasswordReset, EmailCheck, GoogleAccount):
            await session.execute(delete(kept).where(kept.user_id == user.id))
        await session.commit()
        self._any = False

    async def start_over(self, session: AsyncSession) -> None:
        """Once the only account on someone's own computer is deleted: whoever is at the computer
        next has an empty library there, without an account."""
        session.add(User(id=LOCAL_USER_ID))
        await session.commit()
        self._any = False
