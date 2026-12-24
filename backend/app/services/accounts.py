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
from collections import defaultdict, deque
from datetime import UTC, datetime, timedelta
from hashlib import sha256

from argon2 import PasswordHasher
from argon2.exceptions import Argon2Error, InvalidHashError
from sqlalchemy import and_, delete, exists, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import AccountsMode, Settings, SignUps
from app.core.viewer import LOCAL_USER_ID
from app.db.models import AccessKey, Invite, PasswordReset, SignIn, TeamMember, User

SIGNED_IN_FOR = timedelta(days=60)
RENEW_AFTER = timedelta(days=1)
RESET_WITHIN = timedelta(hours=2)
INVITED_FOR = timedelta(days=14)
KEY_PREFIX = "ir_"
MAX_KEYS = 20
MIN_PASSWORD = 10

_EMAIL = re.compile(r"[^@\s]+@[^@\s]+\.[^@\s]+")
_hasher = PasswordHasher()
# Checked when there is no such account, so that the answer takes as long as when there is one.
_NOBODY = _hasher.hash(secrets.token_urlsafe(16))


class AccountError(Exception):
    """Something the person can put right. The message is shown to them."""


class WrongPasswordError(AccountError):
    pass


class TooManyTriesError(AccountError):
    pass


def tidy_email(email: str) -> str:
    found = email.strip().lower()
    if len(found) > 254 or not _EMAIL.fullmatch(found):
        raise AccountError("That doesn’t look like an email address.")
    return found


def _hashed(token: str) -> str:
    return sha256(token.encode()).hexdigest()


def _aware(moment: datetime) -> datetime:
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)  # SQLite forgets the zone


async def _hash_password(password: str, email: str) -> str:
    if len(password) < MIN_PASSWORD:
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

    def __init__(self, limit: int, within_seconds: float) -> None:
        self._limit = limit
        self._within = within_seconds
        self._made: defaultdict[str, deque[float]] = defaultdict(deque)

    def count(self, name: str) -> None:
        now = time.monotonic()
        if len(self._made) > 10_000:
            self._made = defaultdict(
                deque, {n: m for n, m in self._made.items() if m and m[-1] > now - self._within}
            )
        made = self._made[name]
        while made and made[0] < now - self._within:
            made.popleft()
        if len(made) >= self._limit:
            raise TooManyTriesError("Too many tries. Wait a few minutes and try again.")
        made.append(now)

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
    ) -> User:
        if self._settings.accounts is AccountsMode.OFF:
            raise AccountError("Accounts are turned off on this server.")
        self._by_address.count(address)
        email = tidy_email(email)
        invite = await self.invite(session, invitation) if invitation else None
        if invitation and invite is None:
            raise AccountError("This invitation is too old or was used. Ask for a new one.")
        if invite and invite.email != email:
            raise AccountError(f"This invitation is for {invite.email}. Use that address.")
        if invite is None and self._settings.sign_ups is SignUps.INVITED:
            raise AccountError("You need an invitation to make an account here.")
        password_hash = await _hash_password(password, email)
        details = {"name": name, "email": email, "password_hash": password_hash}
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
                user = User(**details)
                session.add(user)
            if invite is not None:
                await session.flush()
                await self.use_invite(session, invite, user)
            await session.commit()
        except IntegrityError as error:
            raise AccountError("There is an account with this email already. Sign in.") from error
        self._any = True
        return user

    async def check_password(
        self, session: AsyncSession, email: str, password: str, address: str
    ) -> User:
        email = email.strip().lower()
        self._by_address.count(address)
        self._by_email.count(email)
        user = await session.scalar(select(User).where(User.email == email))
        if not await _matches(user.password_hash if user else None, password) or user is None:
            raise WrongPasswordError("That email and password don’t match an account.")
        self._by_email.forget(email)
        if user.password_hash and _hasher.check_needs_rehash(user.password_hash):
            user.password_hash = await asyncio.to_thread(_hasher.hash, password)
        return user

    async def start(self, session: AsyncSession, user: User) -> str:
        """Sign a browser in. Returns what it has to hold. Commits."""
        token = secrets.token_urlsafe(32)
        now = datetime.now(UTC)
        await session.execute(delete(SignIn).where(SignIn.expires_at < now))
        session.add(
            SignIn(token_hash=_hashed(token), user_id=user.id, expires_at=now + SIGNED_IN_FOR)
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
        await session.delete(invite)

    # Passwords

    async def confirm(self, user: User, password: str) -> None:
        """Ask for the password again before something that matters."""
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
        user = await session.scalar(select(User).where(User.email == email.strip().lower()))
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

    def count_reset(self, email: str, address: str) -> None:
        """Keeps someone from having many emails sent."""
        self._by_address.count(address)
        self._resets.count(email.strip().lower())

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
        for kept in (SignIn, AccessKey, PasswordReset):
            await session.execute(delete(kept).where(kept.user_id == user.id))
        await session.commit()
        self._any = False
