"""Gives someone extra credits, used once their plan's are gone. A negative number takes some
back. Those in ADMIN_EMAILS can do this in Settings too, under Accounts.

docker compose exec backend python -m app.add_credits you@example.com 100
"""

import asyncio
import sys

from sqlalchemy import select

from app.core.config import get_settings
from app.db.models import User
from app.db.session import create_engine, create_session_factory
from app.services.credit_grants import give_credits
from app.services.mailboxes import plain_email


async def main(email: str, credits: int) -> int:
    engine = create_engine(get_settings().database_url)
    async with create_session_factory(engine)() as session:
        user_id = await session.scalar(select(User.id).where(User.email == plain_email(email)))
        user = await give_credits(session, user_id, credits) if user_id else None
        now = user.extra_credits if user else None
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
