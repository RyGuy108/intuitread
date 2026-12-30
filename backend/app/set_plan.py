"""Puts someone on another plan. There are no payments yet, so this is done by hand.

docker compose exec backend python -m app.set_plan you@example.com pro
"""

import asyncio
import sys

from sqlalchemy import update

from app.core.config import get_settings
from app.db.models import User
from app.db.session import create_engine, create_session_factory
from app.services.plans import PLANS


async def main(email: str, plan: str) -> int:
    engine = create_engine(get_settings().database_url)
    async with create_session_factory(engine)() as session:
        found = await session.scalar(
            update(User)
            .where(User.email == email.strip().lower())
            .values(plan=plan)
            .returning(User.id)
        )
        await session.commit()
    await engine.dispose()
    if found is None:
        print(f"There is no account with the email {email}.", file=sys.stderr)
        return 1
    chosen = PLANS[plan]
    print(
        f"{email} is on {chosen.label}: {chosen.papers} papers and {chosen.credits:,} credits "
        "a month."
    )
    return 0


if __name__ == "__main__":
    offered = [name for name, plan in PLANS.items() if plan.offered]
    if len(sys.argv) != 3 or sys.argv[2] not in offered:
        sys.exit(f"Usage: python -m app.set_plan <email> <{'|'.join(offered)}>")
    sys.exit(asyncio.run(main(sys.argv[1], sys.argv[2])))
