"""How much AI each plan includes in a month, and stopping where that is used up.

Only a hosted copy is limited: there IntuitRead pays for the AI, while on someone's own computer
they do. A plan counts papers, meaning papers the AI works on for the first time. Everything else
(more questions, reviews, maps) uses credits, of which a plan has so many a month, so that no one
person can run up a bill. Extra credits (app.add_credits) are used once the plan's are gone, for
anything, and stay until they are used.
"""

from collections import defaultdict
from collections.abc import Collection, Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta

from pydantic import BaseModel
from sqlalchemy import Table, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import aliased

from app.ai.base import AILimitError, Allowance
from app.core.config import Settings
from app.core.viewer import viewer_id
from app.db.models import AICall, Paper, PaperStart, TeamMember, User

# What the AI is counted in: one credit is a cent of what the models charge.
CREDIT_USD = 0.01
# How far back the history goes, this month included.
MONTHS = 6


def in_credits(usd: float) -> float:
    return round(usd / CREDIT_USD, 2)


@dataclass(frozen=True)
class Plan:
    label: str
    papers: int
    # The most the AI may cost in a month.
    budget_usd: float
    # Whether an answer that has begun is finished when the credits run out during it.
    finishes: bool = True
    # Whether people can still get it. Those already on one that isn't offered keep it.
    offered: bool = True

    @property
    def credits(self) -> int:
        return round(self.budget_usd / CREDIT_USD)


PLANS = {
    "free": Plan("Free", 5, 2.00, finishes=False),
    "plus": Plan("Plus", 30, 5.25, offered=False),
    "pro": Plan("Pro", 35, 12.30),
    "max": Plan("Max", 175, 61.50),
    "enterprise": Plan("Enterprise", 100, 35.00),
}


class UsageOut(BaseModel):
    """What is used this month: by the viewer, or by their whole team where it shares a plan."""

    papers: int
    # How many people share the allowance: more than one in a team on Enterprise.
    people: int = 1
    used: float
    # Null where nothing is limited, and so are the rest.
    plan: str | None = None
    papers_included: int | None = None
    included: int | None = None
    # The viewer's own, on top of the plan's.
    extra: float = 0
    left: float | None = None
    renews_at: datetime | None = None
    # What a credit is worth in dollars, for someone who pays the AI's maker themselves.
    usd_per_credit: float | None = None


class TaskUse(BaseModel):
    task: str  # app.ai.base.Task
    credits: float


class PaperUse(BaseModel):
    paper_id: str
    title: str
    credits: float


class DayUse(BaseModel):
    day: date
    credits: float


class MonthUse(BaseModel):
    month: date  # its first day
    credits: float


class PlanOut(BaseModel):
    label: str
    papers: int
    credits: int


class HistoryOut(BaseModel):
    """Where the viewer's own credits went this month, most first, and the months before it."""

    tasks: list[TaskUse]
    papers: list[PaperUse]
    # Work on no single paper, such as reviews and maps, and on papers deleted since.
    elsewhere: float
    days: list[DayUse]
    months: list[MonthUse]
    # Calls whose model has no known price, so they are not in any of this.
    uncounted: int
    plans: list[PlanOut]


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


async def month_so_far(session: AsyncSession, settings: Settings) -> UsageOut:
    start, after = _month(datetime.now(UTC))
    if not settings.in_production:
        papers, spent = await _used(session, [viewer_id()], start)
        return UsageOut(papers=papers, used=in_credits(spent), usd_per_credit=CREDIT_USD)
    user = await session.get_one(User, viewer_id())
    plan, together = await _allowance(session, user)
    papers, spent = await _used(session, together, start)
    used = in_credits(spent)
    return UsageOut(
        people=len(together),
        papers=papers,
        used=used,
        plan=plan.label,
        papers_included=plan.papers,
        included=plan.credits,
        extra=round(user.extra_credits, 2),
        left=round(max(plan.credits - used, 0) + user.extra_credits, 2),
        renews_at=after,
    )


def _most_first[K](spent: Mapping[K, float]) -> list[tuple[K, float]]:
    return sorted(((k, usd) for k, usd in spent.items() if usd), key=lambda one: -one[1])


async def history(session: AsyncSession, offset: timedelta) -> HistoryOut:
    """``offset`` is how far the viewer's clock is from UTC, so that a day is a day of theirs."""
    now = datetime.now(UTC)
    start, _ = _month(now)
    calls = await session.execute(
        select(AICall.task, AICall.paper_id, AICall.created_at, AICall.cost_usd).where(
            AICall.created_at >= start
        )
    )
    tasks: defaultdict[str, float] = defaultdict(float)
    papers: defaultdict[str, float] = defaultdict(float)
    elsewhere = 0.0
    days: defaultdict[date, float] = defaultdict(float)
    uncounted = 0
    for task, paper_id, at, cost in calls:
        if cost is None:
            uncounted += 1
            continue
        tasks[task] += cost
        if paper_id is None:
            elsewhere += cost
        else:
            papers[paper_id] += cost
        # The month is counted in UTC, so its first hours can be the day before for the viewer.
        days[max((at + offset).date(), start.date())] += cost
    own_plan = await session.scalar(select(User.plan).where(User.id == viewer_id()))
    titles = {
        paper_id: title
        for paper_id, title in await session.execute(
            select(Paper.id, Paper.title).where(Paper.id.in_(papers))
        )
    }
    months = [MonthUse(month=start.date(), credits=in_credits(sum(tasks.values())))]
    before = start
    for _ in range(MONTHS - 1):
        until, before = before, _month(before - timedelta(days=1))[0]
        spent = await session.scalar(
            select(func.sum(AICall.cost_usd)).where(
                AICall.created_at >= before, AICall.created_at < until
            )
        )
        months.append(MonthUse(month=before.date(), credits=in_credits(spent or 0.0)))
    return HistoryOut(
        tasks=[TaskUse(task=task, credits=in_credits(cost)) for task, cost in _most_first(tasks)],
        papers=[
            PaperUse(paper_id=paper_id, title=titles[paper_id], credits=in_credits(cost))
            for paper_id, cost in _most_first(papers)
        ],
        elsewhere=in_credits(elsewhere),
        days=[DayUse(day=day, credits=in_credits(cost)) for day, cost in sorted(days.items())],
        months=months,
        uncounted=uncounted,
        plans=[
            PlanOut(
                label=plan.label,
                papers=plan.papers,
                credits=plan.credits,
            )
            for name, plan in PLANS.items()
            if plan.offered or name == own_plan
        ],
    )


async def draw_extra(session: AsyncSession, cost: float) -> None:
    """Takes from the viewer's extra credits what a call, already added to this session, cost
    beyond the plan. Two calls that end together wait for each other here, so that each counts
    only its own part."""
    user = await session.scalar(
        select(User)
        .where(User.id == viewer_id())
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if user is None or user.extra_credits <= 0:
        return
    plan, together = await _allowance(session, user)
    _, spent = await _used(session, together, _month(datetime.now(UTC))[0])
    beyond = min(cost, spent - plan.budget_usd)
    if beyond > 0:
        user.extra_credits = max(user.extra_credits - beyond / CREDIT_USD, 0.0)


class PlanLimits:
    def __init__(self, settings: Settings, sessions: async_sessionmaker[AsyncSession]) -> None:
        self._settings = settings
        self._sessions = sessions
        # Dollars set aside for calls still running, by person: a review makes several at once.
        self._held: defaultdict[str, float] = defaultdict(float)

    async def allow(self, paper_id: str | None) -> Allowance | None:
        """Called before each AI call. Raises AILimitError when the plan is used up."""
        if not self._settings.in_production:
            return None
        async with self._sessions() as session:
            user = await session.get_one(User, viewer_id())
            plan, together = await _allowance(session, user)
            start, after = _month(datetime.now(UTC))
            papers, spent = await _used(session, together, start)
            renews = f"{after:%B} {after.day}"
            extra = user.extra_credits > 0
            if spent >= plan.budget_usd and not extra:
                whose = "Your team has" if len(together) > 1 else "You have"
                raise AILimitError(
                    f"{whose} used all {plan.credits:,} credits of the {plan.label} plan this "
                    f"month. They start again on {renews}. Your papers and notes stay open to you."
                )
            allowance = None if plan.finishes else self._allowance(user, plan, spent, renews)
            if paper_id is None or await session.scalar(
                select(PaperStart.id).where(PaperStart.paper_id == paper_id)
            ):
                return allowance
            if papers >= plan.papers and not extra:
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
        return allowance

    def _allowance(self, user: User, plan: Plan, spent: float, renews: str) -> Allowance:
        left = max(plan.budget_usd - spent, 0.0) + user.extra_credits * CREDIT_USD
        user_id = user.id
        again = (
            f"The {plan.label} plan's {plan.credits:,} credits start again on {renews}. Your "
            "papers and notes stay open to you."
        )

        def hold(usd: float) -> None:
            self._held[user_id] += usd
            if self._held[user_id] < 1e-9:
                del self._held[user_id]

        return Allowance(
            left=lambda: left - self._held.get(user_id, 0.0),
            hold=hold,
            stopped=f"You ran out of credits partway, so the AI stopped here. {again}",
            too_few=f"You have too few credits left for this. {again}",
        )
