"""Reads each paper in the background as soon as it is added, so later answers are fast.

Without this, the reader's first Explain or question had to wait while Claude read the whole
paper from scratch. Now, right after an upload or import, IntuitRead:

1. sends the paper to Claude once to write a short map (overview, sections, notation). That call
   also puts the paper in Claude's prompt cache for an hour, so the first question skips the slow
   read even before the map is done;
2. then works through every equation, figure and step of the method in a second, deeper pass.

Each stage is saved as Markdown in ``<storage>/digest/<paper id>.<stage>.md``. Every explain and
chat call reads the notes written so far next to the paper, so answers can lean on work done
ahead of time instead of redoing it.
"""

import asyncio
import logging
import time
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.ai.base import DigestRequest, DigestStage, Explainer, PaperContext
from app.db.models import Paper, PaperPage
from app.services.chat_memory import valid_id
from app.services.pdf_text import clean_pages

logger = logging.getLogger(__name__)

STAGES: tuple[DigestStage, ...] = (DigestStage.MAP, DigestStage.DEEP)
RETRY_AFTER_SECONDS = 120.0


class PrepState(StrEnum):
    IDLE = "idle"  # not started (for example, the server restarted mid-read)
    READING = "reading"
    READY = "ready"
    FAILED = "failed"
    OFF = "off"  # background reading is turned off, or the paper has no text layer


@dataclass(frozen=True)
class PrepStatus:
    state: PrepState
    stages_done: int
    stages_total: int
    # The stage being worked on now, when reading.
    stage: DigestStage | None = None
    error: str | None = None


async def load_context(session: AsyncSession, paper_id: str, digest: str = "") -> PaperContext:
    paper = await session.get(Paper, paper_id)
    if paper is None:
        raise LookupError(paper_id)
    rows = await session.execute(
        select(PaperPage.page_number, PaperPage.text)
        .where(PaperPage.paper_id == paper_id)
        .order_by(PaperPage.page_number)
    )
    found = [(row.page_number, row.text) for row in rows]
    # Papers added before split words were mended on upload still have them in the database.
    texts = clean_pages([text for _, text in found])
    pages = [(number, text) for (number, _), text in zip(found, texts, strict=True)]
    return PaperContext(paper.id, paper.title, list(paper.authors), pages, digest)


class PaperPrep:
    def __init__(
        self,
        storage_dir: Path,
        explainer: Explainer,
        session_factory: async_sessionmaker[AsyncSession],
        *,
        enabled: bool = True,
        concurrency: int = 2,
    ) -> None:
        self._dir = storage_dir / "digest"
        self._explainer = explainer
        self._sessions = session_factory
        self._enabled = enabled
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._working: dict[str, DigestStage] = {}
        self._failed: dict[str, tuple[float, str]] = {}
        self._no_text: set[str] = set()
        # Bulk imports (Zotero) would otherwise fire every paper at Claude at once.
        self._slots = asyncio.Semaphore(concurrency)

    def _path(self, paper_id: str, stage: DigestStage) -> Path:
        if not valid_id(paper_id):
            raise ValueError("bad paper id")
        return self._dir / f"{paper_id}.{stage.value}.md"

    def _done(self, paper_id: str) -> list[DigestStage]:
        return [stage for stage in STAGES if self._path(paper_id, stage).is_file()]

    def digest(self, paper_id: str) -> str:
        """The reading notes written so far, in stage order ("" before the first is done)."""
        parts = [self._path(paper_id, s).read_text(encoding="utf-8") for s in self._done(paper_id)]
        return "\n\n".join(part.strip() for part in parts if part.strip())

    def status(self, paper_id: str) -> PrepStatus:
        done = len(self._done(paper_id))
        total = len(STAGES)
        if done == total:
            return PrepStatus(PrepState.READY, done, total)
        if paper_id in self._working or paper_id in self._tasks:
            return PrepStatus(PrepState.READING, done, total, stage=self._working.get(paper_id))
        if not self._enabled or paper_id in self._no_text:
            return PrepStatus(PrepState.OFF, done, total)
        if paper_id in self._failed:
            return PrepStatus(PrepState.FAILED, done, total, error=self._failed[paper_id][1])
        return PrepStatus(PrepState.IDLE, done, total)

    def start(self, paper_id: str) -> PrepStatus:
        """Start reading the paper unless it is read, being read, or failed a moment ago."""
        current = self.status(paper_id)
        if current.state in (PrepState.READY, PrepState.READING, PrepState.OFF):
            return current
        failed = self._failed.get(paper_id)
        if failed and time.monotonic() - failed[0] < RETRY_AFTER_SECONDS:
            return current
        self._failed.pop(paper_id, None)
        task = asyncio.get_running_loop().create_task(self._run(paper_id))
        self._tasks[paper_id] = task
        task.add_done_callback(lambda _: self._tasks.pop(paper_id, None))
        return self.status(paper_id)

    async def wait(self, paper_id: str) -> PrepStatus:
        task = self._tasks.get(paper_id)
        if task is not None:
            await asyncio.shield(task)
        return self.status(paper_id)

    def forget(self, paper_id: str) -> None:
        """Stop any reading in progress and delete the notes (the paper was deleted)."""
        task = self._tasks.pop(paper_id, None)
        if task is not None:
            task.cancel()
        for stage in STAGES:
            self._path(paper_id, stage).unlink(missing_ok=True)
        self._failed.pop(paper_id, None)
        self._no_text.discard(paper_id)

    async def aclose(self) -> None:
        tasks = list(self._tasks.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    async def _run(self, paper_id: str) -> None:
        async with self._slots:
            try:
                for stage in STAGES:
                    if self._path(paper_id, stage).is_file():
                        continue
                    self._working[paper_id] = stage
                    async with self._sessions() as session:
                        context = await load_context(session, paper_id, self.digest(paper_id))
                    if not any(text.strip() for _, text in context.pages):
                        self._no_text.add(paper_id)
                        return
                    started = time.monotonic()
                    notes = await self._explainer.digest(context, DigestRequest(stage))
                    self._write(paper_id, stage, notes)
                    logger.info(
                        "paper_prep.stage_done",
                        extra={
                            "paper_id": paper_id,
                            "stage": stage.value,
                            "seconds": round(time.monotonic() - started, 1),
                        },
                    )
            except LookupError:
                return  # deleted while waiting
            except asyncio.CancelledError:
                raise
            except Exception as error:  # noqa: BLE001 - a failed read must not crash the app
                logger.warning("paper_prep.failed", extra={"paper_id": paper_id}, exc_info=True)
                self._failed[paper_id] = (time.monotonic(), str(error) or type(error).__name__)
            finally:
                self._working.pop(paper_id, None)

    def _write(self, paper_id: str, stage: DigestStage, notes: str) -> None:
        self._dir.mkdir(parents=True, exist_ok=True)
        path = self._path(paper_id, stage)
        partial = path.with_suffix(".tmp")
        # Even an empty note marks the stage done, so it is not retried forever.
        partial.write_text(notes.strip() + "\n", encoding="utf-8")
        partial.replace(path)
