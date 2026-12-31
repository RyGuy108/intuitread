"""Gives someone extra credits, used once their plan's are gone. There are no payments yet, so this
is done by hand. A negative number takes some back.

docker compose exec backend python -m app.add_credits you@example.com 100
"""

import asyncio
import sys

from sqlalchemy import case, update

from app.core.config import get_settings
from app.db.models import User
from app.db.session import create_engine, create_session_factory
from app.services.mailboxes import plain_email


async def main(email: str, credits: int) -> int:
    engine = create_engine(get_settings().database_url)
    total = User.extra_credits + credits
    async with create_session_factory(engine)() as session:
        now = await session.scalar(
            update(User)
            .where(User.email == plain_email(email))
            .values(extra_credits=case((total > 0, total), else_=0.0))
            .returning(User.extra_credits)
        )
        await session.commit()
    await engine.dispose()
    if now is None:
        print(f"There is no account with the email {email}.", file=sys.stderr)
        return 1
    print(f"{email} has {now:,.0f} extra credits.")
    return 0


if __name__ == "__main__":
    try:
        who, amount = sys.argv[1], int(sys.argv[2])
    except (IndexError, ValueError):
        sys.exit("Usage: python -m app.add_credits <email> <credits>")
    sys.exit(asyncio.run(main(who, amount)))
