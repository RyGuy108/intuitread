"""What everyone on Free together may cost, in a month and in a day.

The limits for one person (app.services.plans) don't help against someone with a thousand accounts.
This one does, however they were made. When it is reached, the AI stops for Free until the next day
or month, and paid plans go on. The daily part keeps one bad night from using up the whole month.

An answer that is being written when the limit is reached can go a little over it.
"""

from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta

from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.db.models import FreeUse


@dataclass(frozen=True)
class FreeLeft:
    month_usd: float
    day_usd: float
    # The first day of the next month.
    next_month: date

    @property
    def usd(self) -> float:
        return min(self.month_usd, self.day_usd)

    @property
    def again(self) -> str:
        if self.month_usd <= self.day_usd:
            return f"on {self.next_month:%B} {self.next_month.day}"
        return "tomorrow"

    @property
    def paused(self) -> str:
        return (
            "The AI is taking a break on the Free plan, as people on it have used all there is for "
            f"now. It is back {self.again}. Your papers and notes stay open to you, and paid plans "
            "go on as usual."
        )


async def free_used(session: AsyncSession, today: date) -> tuple[float, float]:
    """What Free cost this month and today, in dollars."""
    month = await session.scalar(
        select(func.sum(FreeUse.usd)).where(
            FreeUse.day >= today.replace(day=1), FreeUse.day <= today
        )
    )
    day = await session.scalar(select(FreeUse.usd).where(FreeUse.day == today))
    return month or 0.0, day or 0.0


async def free_left(session: AsyncSession, settings: Settings) -> FreeLeft:
    today = datetime.now(UTC).date()
    month, day = await free_used(session, today)
    return FreeLeft(
        settings.free_monthly_budget_usd - month,
        settings.free_daily_budget_usd - day,
        (today.replace(day=1) + timedelta(days=32)).replace(day=1),
    )


async def add_free_use(session: AsyncSession, usd: float) -> None:
    """Does not commit."""
    today = datetime.now(UTC).date()
    add = (
        update(FreeUse)
        .where(FreeUse.day == today)
        .values(usd=FreeUse.usd + usd)
        .returning(FreeUse.day)
    )
    if await session.scalar(add) is not None:
        return
    try:
        async with session.begin_nested():
            session.add(FreeUse(day=today, usd=usd))
    except IntegrityError:  # another call was the first of the day
        await session.execute(add)
