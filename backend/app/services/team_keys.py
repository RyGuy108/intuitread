"""API keys that a team adds, to go on when the credits of its Team plan are used up.

Only a hosted copy has them: on someone's own computer their keys are under AI model. The credits
that the team pays for go first. After that its own keys pay, one after another, and what they pay
counts towards no plan. They belong to the company whose AI answers on this copy.

A key is kept encrypted with TEAM_KEYS_SECRET, which is not in the database or its backups. Nobody
can read a key back, whoever added it.
"""

import base64
import hashlib
import logging
from collections import OrderedDict
from collections.abc import Callable
from typing import Any

from cryptography.fernet import Fernet, InvalidToken
from pydantic import SecretStr
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.ai.hosted_models import Provider
from app.ai.keys import Keys, Payer, Troubles
from app.core.viewer import viewer_id
from app.db.models import TeamKey
from app.services.plans import TEAM_KEY, plan_team

logger = logging.getLogger(__name__)

MAX_TEAM_KEYS = 10
# Connections to the AI's maker that are kept open, one for each key.
OPEN_CLIENTS = 200


class KeyLock:
    def __init__(self, secret: SecretStr) -> None:
        digest = hashlib.sha256(secret.get_secret_value().encode()).digest()
        self._fernet = Fernet(base64.urlsafe_b64encode(digest))

    def lock(self, key: str) -> str:
        return self._fernet.encrypt(key.encode()).decode()

    def open(self, locked: str) -> str | None:
        """None when it was locked with another secret."""
        try:
            return self._fernet.decrypt(locked.encode()).decode()
        except InvalidToken:
            return None


def paid_with(key_id: str) -> str:
    """How a team's key is named in what each call cost."""
    return f"{TEAM_KEY}{key_id}"


class TeamKeys:
    """Finds the keys that pay for the viewer once their team's plan is used up."""

    def __init__(
        self,
        sessions: async_sessionmaker[AsyncSession],
        lock: KeyLock,
        provider: Provider,
        connect: Callable[[Provider, str], Any],
    ) -> None:
        self.lock = lock
        self.provider = provider
        self.troubles = Troubles()
        self._sessions = sessions
        self._connect = connect
        self._clients: OrderedDict[str, Any] = OrderedDict()

    async def for_viewer(self) -> Keys | None:
        async with self._sessions() as session:
            team = await plan_team(session, viewer_id())
            if team is None:
                return None
            found = await keys_of(session, team[0], self.provider)
        payers = []
        for saved in found:
            client = self._client(saved)
            if client is None:
                logger.warning("team_keys.unreadable", extra={"key_id": saved.id})
                continue
            payers.append(Payer(paid_with(saved.id), saved.name, client))
        if not payers:
            return None
        return Keys(payers, use_others=True, troubles=self.troubles, of_team=True)

    def _client(self, saved: TeamKey) -> Any:
        if saved.id in self._clients:
            self._clients.move_to_end(saved.id)
            return self._clients[saved.id]
        key = self.lock.open(saved.locked)
        if key is None:
            return None
        self._clients[saved.id] = self._connect(self.provider, key)
        if len(self._clients) > OPEN_CLIENTS:
            self._clients.popitem(last=False)
        return self._clients[saved.id]

    def forget(self, key_id: str) -> None:
        self._clients.pop(key_id, None)
        self.troubles.clear(paid_with(key_id))


async def keys_of(session: AsyncSession, team_id: str, provider: Provider) -> list[TeamKey]:
    """In the order in which they pay."""
    rows = await session.scalars(
        select(TeamKey)
        .where(TeamKey.team_id == team_id, TeamKey.provider == provider)
        .order_by(TeamKey.created_at, TeamKey.id)
    )
    return list(rows)
