"""Giving people extra credits: by hand, and for the first steps on a new account.

Extra credits are used once the plan's are gone, and what they pay for is not counted towards what
Free may cost altogether (app.services.plans). Anyone can get those for the first steps, so they
are counted towards it when they are given: that limit holds whatever people do.
"""

from enum import StrEnum

from sqlalchemy import exists, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.db.models import CreditGrant, Highlight, MarginNote, Notebook, Paper, UsedStarter, User
from app.services.free_limits import add_free_use, free_left
from app.services.mailboxes import plain_email
from app.services.plans import CREDIT_USD

# For each first step. All of them together cost at most $0.60 for each new account.
STARTER_CREDITS = 20
STARTER_WORDS = 50


class Starter(StrEnum):
    PAPER = "paper"
    NOTE = "note"
    WRITE = "write"


class StarterError(Exception):
    """Why the credits can't be given, in words for the reader."""


def is_admin(settings: Settings, user: User) -> bool:
    """Whether this person may give others credits. The address has to be shown to be theirs, or
    anyone could make an account with it."""
    if not settings.in_production or not user.email or not user.email_confirmed:
        return False
    admins = {plain_email(each) for each in settings.admin_emails.split(",") if each.strip()}
    return plain_email(user.email) in admins


async def _locked(session: AsyncSession, user_id: str) -> User | None:
    found: User | None = await session.scalar(
        select(User)
        .where(User.id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return found


async def give_credits(
    session: AsyncSession, user_id: str, credits: int, given_by: str | None = None
) -> User | None:
    """Adds to someone's extra credits. A negative number takes some back, down to none. Commits."""
    user = await _locked(session, user_id)
    if user is None:
        return None
    before = user.extra_credits
    user.extra_credits = max(before + credits, 0.0)
    if changed := user.extra_credits - before:
        session.add(CreditGrant(user_id=user.id, given_by=given_by, credits=changed))
    await session.commit()
    return user


async def _done(session: AsyncSession) -> dict[Starter, bool]:
    """Which first steps the viewer did. Notes brought in from Zotero are not one."""
    found = (
        await session.execute(
            select(
                exists().where(Paper.id.is_not(None)),
                or_(
                    exists().where(Highlight.zotero_key.is_(None)),
                    exists().where(MarginNote.zotero_key.is_(None)),
                ),
                exists().where(Notebook.words >= STARTER_WORDS),
            )
        )
    ).one()
    return dict(zip(Starter, map(bool, found), strict=True))


async def _claimed(session: AsyncSession, user: User) -> set[str | None]:
    had = set(
        await session.scalars(select(CreditGrant.starter).where(CreditGrant.user_id == user.id))
    )
    if user.mailbox:
        had |= set(
            await session.scalars(
                select(UsedStarter.starter).where(UsedStarter.mailbox == user.mailbox)
            )
        )
    return had


async def starters(session: AsyncSession, user: User) -> list[tuple[Starter, bool, bool]]:
    """Each first step, whether the viewer did it, and whether they have its credits."""
    done, claimed = await _done(session), await _claimed(session, user)
    return [(each, done[each], each in claimed) for each in Starter]


async def claim_starter(
    session: AsyncSession, settings: Settings, user_id: str, starter: Starter
) -> None:
    """Gives the viewer the credits for a first step, once. Commits."""
    user = await _locked(session, user_id)
    if user is None or starter in await _claimed(session, user):
        raise StarterError("You already have the credits for this one.")
    if not (await _done(session))[starter]:
        raise StarterError("This step isn’t done yet.")
    usd = STARTER_CREDITS * CREDIT_USD
    left = await free_left(session, settings)
    if left.usd < usd:
        raise StarterError(
            f"New free credits are used up for now. Come back {left.again}: this step stays done."
        )
    user.extra_credits += STARTER_CREDITS
    session.add(CreditGrant(user_id=user.id, starter=starter, credits=STARTER_CREDITS))
    await add_free_use(session, usd)
    try:
        await session.commit()
    except IntegrityError as error:  # asked for twice at once
        await session.rollback()
        raise StarterError("You already have the credits for this one.") from error
