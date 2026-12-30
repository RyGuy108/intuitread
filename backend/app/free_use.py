"""Says what the Free plan has cost, against the most it may cost for everyone together.

docker compose -f docker-compose.production.yml exec backend python -m app.free_use
"""

import asyncio
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select

from app.core.config import get_settings
from app.db.models import User
from app.db.session import create_engine, create_session_factory
from app.services.free_limits import free_used


async def main() -> None:
    settings = get_settings()
    engine = create_engine(settings.database_url)
    now = datetime.now(UTC)
    async with create_session_factory(engine)() as session:
        month, day = await free_used(session, now.date())
        new = await session.scalar(
            select(func.count()).where(User.created_at >= now - timedelta(days=1))
        )
    await engine.dispose()
    print(f"Free this month: ${month:.2f} of ${settings.free_monthly_budget_usd:.2f}")
    print(f"Free today (UTC): ${day:.2f} of ${settings.free_daily_budget_usd:.2f}")
    print(f"New accounts in the last 24 hours: {new}")


if __name__ == "__main__":
    asyncio.run(main())
