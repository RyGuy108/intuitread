"""How much AI each plan includes in a month, and stopping where that is used up.

Only a hosted copy is limited: there IntuitRead pays for the AI, while on someone's own computer
they do. A plan counts papers, meaning papers the AI works on for the first time. Everything else
(more questions, reviews, maps) is not counted, but has to stay within what the plan can cost, so
that no one person can run up a bill.
"""

from dataclasses import dataclass
from datetime import UTC, datetime

from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.ai.base import AILimitError
from app.core.config import Settings
from app.core.viewer import viewer_id
from app.db.models import AICall, PaperStart, User


@dataclass(frozen=True)
class Plan:
    label: str
    papers: int
    # The most the AI may cost in a month.
    budget_usd: float


PLANS = {
    "free": Plan("Free", 5, 0.75),
    "plus": Plan("Plus", 30, 5.25),
    "pro": Plan("Pro", 66, 11.55),
    "max": Plan("Max", 175, 30.63),
    "enterprise": Plan("Enterprise", 100, 17.50),
}


class UsageOut(BaseModel):
    papers: int
    # Null where nothing is limited.
    plan: str | None = None
    papers_included: int | None = None
    # How much of what the plan's AI may cost is used, from 0 to 1.
    budget_used: float | None = None
    renews_at: datetime | None = None


def _month(now: datetime) -> tuple[datetime, datetime]:
    start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    after = start.replace(year=start.year + start.month // 12, month=start.month % 12 + 1)
    return start, after


async def _used(session: AsyncSession, user_id: str, since: datetime) -> tuple[int, float]:
    papers = await session.scalar(
        select(func.count()).where(PaperStart.user_id == user_id, PaperStart.created_at >= since)
    )
    spent = await session.scalar(
        select(func.coalesce(func.sum(AICall.cost_usd), 0.0)).where(
            AICall.user_id == user_id, AICall.created_at >= since
        )
    )
    return papers or 0, spent or 0.0


async def month_so_far(session: AsyncSession, settings: Settings, user: User) -> UsageOut:
    start, after = _month(datetime.now(UTC))
    papers, spent = await _used(session, user.id, start)
    if not settings.in_production:
        return UsageOut(papers=papers)
    plan = PLANS[user.plan]
    return UsageOut(
        papers=papers,
        plan=plan.label,
        papers_included=plan.papers,
        budget_used=min(spent / plan.budget_usd, 1.0),
        renews_at=after,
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
            plan = PLANS[user.plan]
            start, after = _month(datetime.now(UTC))
            papers, spent = await _used(session, user.id, start)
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
