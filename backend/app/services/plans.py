"""How much AI each plan includes in a month, and stopping where that is used up.

Only a hosted copy is limited: there IntuitRead pays for the AI, while on someone's own computer
they do. A plan counts papers, meaning papers the AI works on for the first time. Everything else
(more questions, reviews, maps) is not counted, but has to stay within what the plan can cost, so
that no one person can run up a bill.
"""

from collections.abc import Collection
from dataclasses import dataclass
from datetime import UTC, datetime

from pydantic import BaseModel
from sqlalchemy import Table, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import aliased

from app.ai.base import AILimitError
from app.core.config import Settings
from app.core.viewer import viewer_id
from app.db.models import AICall, PaperStart, TeamMember, User


@dataclass(frozen=True)
class Plan:
    label: str
    papers: int
    # The most the AI may cost in a month.
    budget_usd: float
    # One check of a whole draft can cost most of what Free may cost in a month.
    draft_checks: bool = True


PLANS = {
    "free": Plan("Free", 5, 0.75, draft_checks=False),
    "plus": Plan("Plus", 30, 5.25),
    "pro": Plan("Pro", 66, 11.55),
    "max": Plan("Max", 175, 30.63),
    "enterprise": Plan("Enterprise", 100, 17.50),
}


class UsageOut(BaseModel):
    papers: int
    # How many people share the allowance: more than one in a team on Enterprise.
    people: int = 1
    # Null where nothing is limited.
    plan: str | None = None
    papers_included: int | None = None
    # How much of what the plan's AI may cost is used, from 0 to 1.
    budget_used: float | None = None
    renews_at: datetime | None = None
    # Whether drafts can be checked against the library.
    draft_checks: bool = True


def _month(now: datetime) -> tuple[datetime, datetime]:
    start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    after = start.replace(year=start.year + start.month // 12, month=start.month % 12 + 1)
    return start, after


# The tables themselves, as a team's use is more than the viewer's own (app.db.access).
_STARTS: Table = PaperStart.__table__  # type: ignore[assignment]
_CALLS: Table = AICall.__table__  # type: ignore[assignment]


async def papers_used(
    session: AsyncSession, user_ids: Collection[str], since: datetime | None = None
) -> dict[str, int]:
    """How many papers the AI took on for each of these people, this month."""
    since = since or _month(datetime.now(UTC))[0]
    rows = await session.execute(
        select(_STARTS.c.user_id, func.count())
        .where(_STARTS.c.user_id.in_(user_ids), _STARTS.c.created_at >= since)
        .group_by(_STARTS.c.user_id)
    )
    return {user_id: count for user_id, count in rows}


async def _used(
    session: AsyncSession, user_ids: Collection[str], since: datetime
) -> tuple[int, float]:
    papers = await papers_used(session, user_ids, since)
    spent = await session.scalar(
        select(func.coalesce(func.sum(_CALLS.c.cost_usd), 0.0)).where(
            _CALLS.c.user_id.in_(user_ids), _CALLS.c.created_at >= since
        )
    )
    return sum(papers.values()), spent or 0.0


async def _allowance(session: AsyncSession, user: User) -> tuple[Plan, list[str]]:
    """What someone may use, and with whom they share it. A team whose owner is on Enterprise
    has one allowance together: so much for each member, whoever uses it."""
    owner, me = aliased(TeamMember), aliased(TeamMember)
    team_id = await session.scalar(
        select(me.team_id)
        .join(owner, owner.team_id == me.team_id)
        .join(User, User.id == owner.user_id)
        .where(me.user_id == user.id, owner.role == "owner", User.plan == "enterprise")
        .order_by(me.joined_at, me.team_id)
        .limit(1)
    )
    if team_id is None:
        return PLANS[user.plan], [user.id]
    members = list(
        (
            await session.scalars(select(TeamMember.user_id).where(TeamMember.team_id == team_id))
        ).all()
    )
    each = PLANS["enterprise"]
    return Plan(each.label, each.papers * len(members), each.budget_usd * len(members)), members


async def month_so_far(session: AsyncSession, settings: Settings, user: User) -> UsageOut:
    start, after = _month(datetime.now(UTC))
    plan, together = await _allowance(session, user)
    papers, spent = await _used(session, together, start)
    if not settings.in_production:
        return UsageOut(papers=papers)
    return UsageOut(
        people=len(together),
        papers=papers,
        plan=plan.label,
        papers_included=plan.papers,
        budget_used=min(spent / plan.budget_usd, 1.0),
        renews_at=after,
        draft_checks=plan.draft_checks,
    )


async def allow_draft_check(session: AsyncSession, settings: Settings) -> None:
    """Raises AILimitError when the viewer's plan has no draft checks."""
    if not settings.in_production:
        return
    plan, _ = await _allowance(session, await session.get_one(User, viewer_id()))
    if not plan.draft_checks:
        raise AILimitError(
            f"Checking a draft is part of the Plus plan and up, and you are on {plan.label}. "
            "Drafts you have checked before stay open to you."
        )


class PlanLimits:
    def __init__(self, settings: Settings, sessions: async_sessionmaker[AsyncSession]) -> None:
        self._settings = settings
        self._sessions = sessions

    async def allow(self, paper_id: str | None) -> None:
        """Called before each AI call. Raises AILimitError when the plan is used up."""
        if not self._settings.in_production:
            return
        async with self._sessions() as session:
            user = await session.get_one(User, viewer_id())
            plan, together = await _allowance(session, user)
            start, after = _month(datetime.now(UTC))
            papers, spent = await _used(session, together, start)
            renews = f"{after:%B} {after.day}"
            if spent >= plan.budget_usd:
                raise AILimitError(
                    f"You have used all the AI your {plan.label} plan includes this month. "
                    f"It starts again on {renews}. Your papers and notes stay open to you."
                )
            if paper_id is None or await session.scalar(
                select(PaperStart.id).where(PaperStart.paper_id == paper_id)
            ):
                return
            if papers >= plan.papers:
                raise AILimitError(
                    f"The AI has worked on {plan.papers} new papers this month, as many as your "
                    f"{plan.label} plan includes. It can take on new ones from {renews}, and "
                    "still answers about papers it has worked on."
                )
            session.add(PaperStart(paper_id=paper_id))
            try:
                await session.commit()
            except IntegrityError:  # another call on the same paper got there first
                await session.rollback()
