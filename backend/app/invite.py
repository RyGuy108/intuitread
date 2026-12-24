"""Invites someone to make an account, for a copy with SIGN_UPS=invited.

docker compose exec backend python -m app.invite you@example.com
"""

import asyncio
import sys

from app.core.config import get_settings
from app.db.session import create_engine, create_session_factory
from app.services.accounts import AccountError, Accounts
from app.services.mailer import Mailer, invite_mail, join_link


async def main(email: str) -> int:
    settings = get_settings()
    engine = create_engine(settings.database_url)
    sessions = create_session_factory(engine)
    try:
        async with sessions() as session:
            token = await Accounts(settings, sessions).make_invite(session, email)
    except AccountError as error:
        print(error, file=sys.stderr)
        return 1
    finally:
        await engine.dispose()
    if await Mailer(settings).send(*invite_mail(settings, email, token)):
        print(f"Sent an invitation to {email}.")
    else:
        print(f"Send this link to {email}. It works once, for 14 days:")
        print(join_link(settings, token))
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: python -m app.invite <email>")
    sys.exit(asyncio.run(main(sys.argv[1])))
