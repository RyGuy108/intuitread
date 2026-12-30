"""How much AI each plan includes in a month, and stopping where that is used up.

Only a hosted copy is limited: there IntuitRead pays for the AI, while on someone's own computer
they do. A plan counts papers, meaning papers the AI works on for the first time. Everything else
(more questions, reviews, maps) uses credits, of which a plan has so many a month, so that no one
person can run up a bill. Extra credits (app.add_credits) are used once the plan's are gone, for
anything, and stay until they are used. Everyone on Free together has a limit too
(app.services.free_limits).

A paid plan's month starts on the day and at the time the plan did, as that is when it is paid for:
a month from the 1st would let someone use two months' credits on one payment. Free's starts on the
1st.
"""

import logging
from calendar import monthrange
from collections import defaultdict
from collections.abc import Collection, Mapping
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, timedelta

from pydantic import BaseModel
from sqlalchemy import Table, delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import aliased

from app.ai.base import AILimitError, Allowance
from app.core.config import Settings
from app.core.viewer import viewer_id
from app.db.models import AICall, Paper, PaperStart, TeamMember, UsedAllowance, User
from app.services.free_limits import FreeLeft, add_free_use, free_left

logger = logging.getLogger(__name__)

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
    # Whether nobody pays us for it, so that it counts towards what Free may cost altogether.
    on_us: bool = False
    # Whether people can still get it. Those already on one that isn't offered keep it.
    offered: bool = True

    @property
    def credits(self) -> int:
        return round(self.budget_usd / CREDIT_USD)


PLANS = {
    "free": Plan("Free", 5, 2.00, finishes=False, on_us=True),
    "plus": Plan("Plus", 30, 5.25, offered=False),
    "pro": Plan("Pro", 35, 10.35),
    "max": Plan("Max", 175, 44.40),
    "enterprise": Plan("Enterprise", 100, 38.10),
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
    month: date  # its first day, which is not the 1st on every plan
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


def _months_on(since: datetime, months: int) -> datetime:
    """So many months after this moment (or before it), on the same day, or on the last one of a
    month that is too short for it."""
    years, month = divmod(since.month - 1 + months, 12)
    year = since.year + years
    day = min(since.day, monthrange(year, month + 1)[1])
    return since.replace(year=year, month=month + 1, day=day)


def month_of(now: datetime, since: datetime | None = None) -> tuple[datetime, datetime]:
    """When the month that now is in began and ends, for a plan that began at ``since``. Each is
    counted from there, so that a plan from the 31st is back on the 31st after a short month."""
    since = since or now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    months = (now.year - since.year) * 12 + now.month - since.month
    if _months_on(since, months) > now:
        months -= 1
    return _months_on(since, months), _months_on(since, months + 1)


def change_plan(user: User, plan: str, now: datetime) -> None:
    """Puts someone on another plan. Going from Free to a paid one starts a month, with all of its
    credits. Between paid ones the month goes on and what was used in it still counts, so that
    nobody gets a second set for one payment."""
    if plan == "free":
        user.plan_since = None
    elif user.plan == "free":
        user.plan_since = now
    user.plan = plan


# The tables themselves, as a team's use is more than the viewer's own (app.db.access).
_STARTS: Table = PaperStart.__table__  # type: ignore[assignment]
_CALLS: Table = AICall.__table__  # type: ignore[assignment]


async def papers_used(
    session: AsyncSession, user_ids: Collection[str], since: datetime
) -> dict[str, int]:
    """How many papers the AI took on for each of these people since then."""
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


@dataclass(frozen=True)
class _Share:
    """What someone may use this month, and with whom they share it."""

    plan: Plan
    people: list[str]
    start: datetime
    after: datetime
    # When the plan began, which its months are counted from. None for those from the 1st.
    since: datetime | None
    # Used by an account that was deleted this month and made again with the same mailbox.
    papers_before: int = 0
    usd_before: float = 0.0

    @property
    def free(self) -> bool:
        return self.plan is PLANS["free"]


async def _share(session: AsyncSession, user: User) -> _Share:
    """A team whose owner is on Enterprise has one allowance together: so much for each member,
    whoever uses it, in the months of the owner's plan."""
    now = datetime.now(UTC)
    owner, me = aliased(TeamMember), aliased(TeamMember)
    found = await session.execute(
        select(me.team_id, User.plan_since)
        .join(owner, owner.team_id == me.team_id)
        .join(User, User.id == owner.user_id)
        .where(me.user_id == user.id, owner.role == "owner", User.plan == "enterprise")
        .order_by(me.joined_at, me.team_id, owner.joined_at, owner.user_id)
        .limit(1)
    )
    team = found.first()
    if team is None:
        share = _Share(
            PLANS[user.plan], [user.id], *month_of(now, user.plan_since), user.plan_since
        )
        if share.free and user.mailbox:
            before = await session.scalar(
                select(UsedAllowance).where(
                    UsedAllowance.mailbox == user.mailbox, UsedAllowance.until > now
                )
            )
            if before is not None:
                return replace(share, papers_before=before.papers, usd_before=before.usd)
        return share
    team_id, since = team
    members = list(
        (
            await session.scalars(select(TeamMember.user_id).where(TeamMember.team_id == team_id))
        ).all()
    )
    each = PLANS["enterprise"]
    plan = Plan(each.label, each.papers * len(members), each.budget_usd * len(members))
    return _Share(plan, members, *month_of(now, since), since)


async def _used_of(session: AsyncSession, share: _Share) -> tuple[int, float]:
    papers, spent = await _used(session, share.people, share.start)
    return papers + share.papers_before, spent + share.usd_before


async def remember_use(session: AsyncSession, user: User) -> None:
    """Before an account is deleted: keep what it used of Free this month. Does not commit."""
    await session.execute(
        delete(UsedAllowance).where(UsedAllowance.until <= datetime.now(UTC)),
    )
    if user.mailbox is None:
        return
    share = await _share(session, user)
    papers, spent = await _used_of(session, share)
    if share.free and (papers or spent):
        await session.merge(
            UsedAllowance(mailbox=user.mailbox, papers=papers, usd=spent, until=share.after)
        )


async def this_month(session: AsyncSession) -> tuple[datetime, datetime | None]:
    """When the viewer's month began, and the plan that it is counted from."""
    user = await session.get(User, viewer_id())
    if user is None:
        return month_of(datetime.now(UTC))[0], None
    share = await _share(session, user)
    return share.start, share.since


async def month_so_far(session: AsyncSession, settings: Settings) -> UsageOut:
    if not settings.in_production:
        papers, spent = await _used(session, [viewer_id()], (await this_month(session))[0])
        return UsageOut(papers=papers, used=in_credits(spent), usd_per_credit=CREDIT_USD)
    user = await session.get_one(User, viewer_id())
    share = await _share(session, user)
    plan = share.plan
    papers, spent = await _used_of(session, share)
    used = in_credits(spent)
    return UsageOut(
        people=len(share.people),
        papers=papers,
        used=used,
        plan=plan.label,
        papers_included=plan.papers,
        included=plan.credits,
        extra=round(user.extra_credits, 2),
        left=round(max(plan.credits - used, 0) + user.extra_credits, 2),
        renews_at=share.after,
    )


def _most_first[K](spent: Mapping[K, float]) -> list[tuple[K, float]]:
    return sorted(((k, usd) for k, usd in spent.items() if usd), key=lambda one: -one[1])


async def history(session: AsyncSession, offset: timedelta) -> HistoryOut:
    """``offset`` is how far the viewer's clock is from UTC, so that a day is a day of theirs."""
    start, since = await this_month(session)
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
        until, before = before, month_of(before - timedelta(microseconds=1), since)[0]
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


async def settle(session: AsyncSession, cost: float) -> None:
    """Takes from the viewer's extra credits what a call, already added to this session, cost
    beyond the plan, and counts the rest towards what Free may cost where nobody pays for it. Two
    calls that end together wait for each other here, so that each counts only its own part."""
    user = await session.scalar(
        select(User)
        .where(User.id == viewer_id())
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if user is None:
        return
    share = await _share(session, user)
    drawn = 0.0
    if user.extra_credits > 0:
        _, spent = await _used_of(session, share)
        beyond = min(cost, spent - share.plan.budget_usd)
        if beyond > 0:
            drawn = min(beyond, user.extra_credits * CREDIT_USD)
            user.extra_credits = max(user.extra_credits - beyond / CREDIT_USD, 0.0)
    if share.plan.on_us and cost > drawn:
        await add_free_use(session, cost - drawn)


class PlanLimits:
    def __init__(self, settings: Settings, sessions: async_sessionmaker[AsyncSession]) -> None:
        self._settings = settings
        self._sessions = sessions
        # Dollars set aside for calls still running, by person: a review makes several at once.
        self._held: defaultdict[str, float] = defaultdict(float)
        self._paused_on: date | None = None

    async def allow(self, paper_id: str | None) -> Allowance | None:
        """Called before each AI call. Raises AILimitError when the plan is used up."""
        if not self._settings.in_production:
            return None
        async with self._sessions() as session:
            user = await session.get_one(User, viewer_id())
            share = await _share(session, user)
            plan = share.plan
            papers, spent = await _used_of(session, share)
            renews = f"{share.after:%B} {share.after.day}"
            extra = user.extra_credits > 0
            if spent >= plan.budget_usd and not extra:
                whose = "Your team has" if len(share.people) > 1 else "You have"
                raise AILimitError(
                    f"{whose} used all {plan.credits:,} credits of the {plan.label} plan this "
                    f"month. They start again on {renews}. Your papers and notes stay open to you."
                )
            pool = None
            # Extra credits were given to this person, so they don't wait for the others.
            if plan.on_us and not extra:
                pool = await free_left(session, self._settings)
                if pool.usd <= sum(self._held.values()):
                    if self._paused_on != (today := datetime.now(UTC).date()):
                        self._paused_on = today  # said once, not for everyone who asks
                        logger.warning("free_plan.paused until %s", pool.again)
                    raise AILimitError(pool.paused)
            allowance = None if plan.finishes else self._allowance(user, plan, spent, renews, pool)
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

    def _allowance(
        self, user: User, plan: Plan, spent: float, renews: str, pool: FreeLeft | None
    ) -> Allowance:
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

        def left_now() -> float:
            own = left - self._held.get(user_id, 0.0)
            # Only calls on Free are held.
            return own if pool is None else min(own, pool.usd - sum(self._held.values()))

        if pool is not None and pool.usd < left:
            return Allowance(left_now, hold, stopped=pool.paused, too_few=pool.paused)
        return Allowance(
            left=left_now,
            hold=hold,
            stopped=f"You ran out of credits partway, so the AI stopped here. {again}",
            too_few=f"You have too few credits left for this. {again}",
        )
