"""Finds an uploaded paper's authors, year and venue after it is in the library.

The lookup asks arXiv and Crossref and takes several seconds. The reader does not wait for it: the
paper is added with the title printed on it, and the record's details replace that when they come.
"""

import asyncio
import logging
from collections.abc import Awaitable, Callable

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.models import Paper
from app.domain.paper import PaperMetadata
from app.services import teams
from app.services.pdf_text import ExtractedPdf
from app.services.storage import PdfStorage

logger = logging.getLogger(__name__)


class DetailsLookup:
    def __init__(
        self,
        identify: Callable[[ExtractedPdf | bytes], Awaitable[PaperMetadata | None]],
        storage: PdfStorage,
        sessions: async_sessionmaker[AsyncSession],
    ) -> None:
        self._identify = identify
        self._storage = storage
        self._sessions = sessions
        self._tasks: dict[str, asyncio.Task[None]] = {}

    def start(self, paper_id: str, extracted: ExtractedPdf | None = None) -> None:
        """``extracted`` is the PDF's text when it has just been read, as reading it takes time."""
        if paper_id in self._tasks:
            return
        task = asyncio.get_running_loop().create_task(self._run(paper_id, extracted))
        self._tasks[paper_id] = task
        task.add_done_callback(lambda _: self._tasks.pop(paper_id, None))

    def running(self, paper_id: str) -> bool:
        return paper_id in self._tasks

    def forget(self, paper_id: str) -> None:
        task = self._tasks.pop(paper_id, None)
        if task is not None:
            task.cancel()

    async def aclose(self) -> None:
        tasks = list(self._tasks.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    async def _run(self, paper_id: str, extracted: ExtractedPdf | None) -> None:
        try:
            async with self._sessions() as session:
                paper = await session.get(Paper, paper_id)
                if paper is None:
                    return
                printed, key = paper.title, paper.pdf_key
            found = await self._identify(extracted or self._storage.path(key).read_bytes())
            if found is None:
                return
            async with self._sessions() as session:
                paper = await session.get(Paper, paper_id)
                # Details the reader typed in meanwhile stay.
                if paper is None or paper.details_source != "pdf" or paper.title != printed:
                    return
                before = teams.reference(paper)
                paper.set_details(found)
                await teams.details_found(session, paper, before)
                await session.commit()
        except Exception:  # noqa: BLE001 - the paper is usable without its details
            logger.warning("details_lookup.failed", extra={"paper_id": paper_id}, exc_info=True)
