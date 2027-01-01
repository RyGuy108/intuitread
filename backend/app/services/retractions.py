"""Whether the works that someone has or cites were retracted, as OpenAlex records it. No AI.

OpenAlex says that a work was retracted, not why. What it doesn't answer for is never taken to be
fine: there is then no check to show, and the app says "not checked".
"""

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable, Collection, Sequence
from contextlib import suppress
from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.models import OutsideSource, Paper, RetractionCheck
from app.domain.paper import PaperMetadata
from app.providers.base import PaperNotFoundError, ProviderResponseError
from app.providers.openalex import MAX_IDS, normalize_doi

logger = logging.getLogger(__name__)

# Papers are retracted years after they come out: once a week is often enough.
CHECKED_FOR = timedelta(days=7)
DAY = 24 * 3600.0
# After a failure, opening notebooks doesn't ask again for this long.
REST = 600.0
# In one go, those that were never checked first. The rest follow the next day.
AT_ONCE = 5_000

Lookup = Callable[[Sequence[str]], Awaitable[list[PaperMetadata]]]


def doi_to_check(doi: str | None, arxiv_id: str | None) -> str | None:
    """What a work is looked up by: its DOI, or the one arXiv gives each of its papers."""
    return normalize_doi(doi) or (f"10.48550/arxiv.{arxiv_id.lower()}" if arxiv_id else None)


class Retractions:
    """Checks every work in the background, a hundred to a request: new ones soon after they are
    first shown, and all of them again once a week."""

    def __init__(self, sessions: async_sessionmaker[AsyncSession], lookup: Lookup) -> None:
        self._sessions = sessions
        self._lookup = lookup
        self._wake = asyncio.Event()
        self._closing = asyncio.Event()
        self._running = False
        # When each was last asked for. Those that OpenAlex doesn't know are not in the database.
        self._asked: dict[str, float] = {}
        self._failed = -REST

    def check_soon(self, dois: Collection[str]) -> bool:
        """These have no answer yet. Whether one may be there in a moment."""
        now = time.monotonic()
        if now - self._failed < REST:
            return False
        if any(now - self._asked.get(doi, -DAY) >= DAY for doi in dois):
            self._wake.set()
            return True
        return self._running

    def close(self) -> None:
        self._closing.set()
        self._wake.set()

    async def run(self) -> None:
        """Until ``close``. It is not cancelled: SQLite's driver can hang when it is cut off."""
        while not self._closing.is_set():
            self._wake.clear()
            self._running = True
            try:
                await self.check()
            except (ProviderResponseError, SQLAlchemyError, OSError):
                self._failed = time.monotonic()
                logger.warning("retractions.not_checked", exc_info=True)
            self._running = False
            with suppress(TimeoutError):
                await asyncio.wait_for(self._wake.wait(), DAY)

    async def check(self) -> None:
        waiting = await self._waiting()
        for start in range(0, len(waiting), MAX_IDS):
            some = waiting[start : start + MAX_IDS]
            found = await self._ask(some)
            if found is None:
                return
            now = time.monotonic()
            self._asked = {doi: at for doi, at in self._asked.items() if now - at < DAY}
            self._asked.update(dict.fromkeys(some, now))
            await self._keep({r.doi: r.retracted for r in found if r.doi in some})

    async def _ask(self, dois: list[str]) -> list[PaperMetadata] | None:
        """None when the app closes meanwhile."""
        asking = asyncio.ensure_future(self._lookup(dois))
        closing = asyncio.ensure_future(self._closing.wait())
        await asyncio.wait({asking, closing}, return_when=asyncio.FIRST_COMPLETED)
        closing.cancel()
        if not asking.done():
            asking.cancel()
            return None
        try:
            return asking.result()
        except PaperNotFoundError:
            return []

    async def _waiting(self) -> list[str]:
        """What everyone has or cites that was not checked lately, never checked ones first."""
        # On the tables themselves: nobody is signed in here (app.db.access).
        dois: set[str] = set()
        async with self._sessions() as session:
            for table in (Paper.__table__, OutsideSource.__table__):
                rows = await session.execute(select(table.c.doi, table.c.arxiv_id).distinct())
                dois |= {doi for row in rows if (doi := doi_to_check(row.doi, row.arxiv_id))}
            checks = await session.execute(select(RetractionCheck.doi, RetractionCheck.checked_at))
            checked = {row.doi: row.checked_at.replace(tzinfo=UTC) for row in checks}
        recent = datetime.now(UTC) - CHECKED_FOR
        never = datetime.min.replace(tzinfo=UTC)
        now = time.monotonic()
        waiting = [
            doi
            for doi in dois
            if checked.get(doi, never) < recent and now - self._asked.get(doi, -DAY) >= DAY
        ]
        return sorted(waiting, key=lambda doi: (checked.get(doi, never), doi))[:AT_ONCE]

    async def _keep(self, found: dict[str, bool]) -> None:
        async with self._sessions() as session:
            for doi, retracted in found.items():
                check = RetractionCheck(doi=doi, retracted=retracted, checked_at=datetime.now(UTC))
                await session.merge(check)
            await session.commit()
