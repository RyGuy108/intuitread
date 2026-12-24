"""Makes a link that sets a new password, for someone who has forgotten theirs.

docker compose exec backend python -m app.reset_password you@example.com
"""

import asyncio
import sys

from app.core.config import get_settings
from app.db.session import create_engine, create_session_factory
from app.services.accounts import Accounts


async def main(email: str) -> int:
    settings = get_settings()
    engine = create_engine(settings.database_url)
    sessions = create_session_factory(engine)
    async with sessions() as session:
        made = await Accounts(settings, sessions).start_reset(session, email)
    await engine.dispose()
    if made is None:
        print(f"There is no account with the email {email}.", file=sys.stderr)
        return 1
    print("Open this link within two hours to set a new password:")
    print(f"{settings.cors_origins[0]}/reset#{made[1]}")
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: python -m app.reset_password <email>")
    sys.exit(asyncio.run(main(sys.argv[1])))
