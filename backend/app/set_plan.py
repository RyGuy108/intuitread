"""Puts someone on another plan. There are no payments yet, so this is done by hand.

docker compose exec backend python -m app.set_plan you@example.com pro
"""

import asyncio
import sys
from datetime import UTC, datetime

from sqlalchemy import select

from app.core.config import get_settings
from app.db.models import User
from app.db.session import create_engine, create_session_factory
from app.services.plans import PLANS, change_plan, month_of


async def main(email: str, plan: str) -> int:
    engine = create_engine(get_settings().database_url)
    async with create_session_factory(engine)() as session:
        now = datetime.now(UTC)
        user = await session.scalar(
            select(User).where(User.email == email.strip().lower()).with_for_update()
        )
        if user is not None:
            change_plan(user, plan, now)
            renews = month_of(now, user.plan_since)[1]
            await session.commit()
    await engine.dispose()
    if user is None:
        print(f"There is no account with the email {email}.", file=sys.stderr)
        return 1
    chosen = PLANS[plan]
    print(
        f"{email} is on {chosen.label}: {chosen.papers} papers and {chosen.credits:,} credits "
        f"a month, which start again on {renews:%B} {renews.day}."
    )
    return 0


if __name__ == "__main__":
    offered = [name for name, plan in PLANS.items() if plan.offered]
    if len(sys.argv) != 3 or sys.argv[2] not in offered:
        sys.exit(f"Usage: python -m app.set_plan <email> <{'|'.join(offered)}>")
    sys.exit(asyncio.run(main(sys.argv[1], sys.argv[2])))
