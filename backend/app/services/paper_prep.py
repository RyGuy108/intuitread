"""What the AI writes about a paper once and keeps: reading notes, the Guide and the summary.

Nothing here runs until the reader asks for something. Adding or opening a paper costs nothing.

- The Guide and structured summary (see app.services.paper_extras) are each written when their
  button is pressed. The writing goes on if the reader leaves the page, and is found on return.
- The first question about a paper also starts its reading notes, with a small, cheap model: a
  short map (overview, sections, notation), then every equation, figure and step of the method.
  The question does not wait for them; later answers draw on them.

Each stage of the notes is saved as Markdown in ``<storage>/digest/<paper id>.<stage>.md``.
"""

import asyncio
import logging
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
from typing import Protocol

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.ai.base import (
    DigestRequest,
    DigestStage,
    Explainer,
    Level,
    PaperContext,
    ResearchTopic,
)
from app.db.models import Paper, PaperPage
from app.services.chat_memory import valid_id
from app.services.pdf_text import clean_pages
from app.services.research_topic import load_topic

logger = logging.getLogger(__name__)

STAGES: tuple[DigestStage, ...] = (DigestStage.MAP, DigestStage.DEEP)
RETRY_AFTER_SECONDS = 120.0


class PrepState(StrEnum):
    IDLE = "idle"  # nothing asked about the paper yet, or the server restarted mid-read
    READING = "reading"
    READY = "ready"
    FAILED = "failed"
    OFF = "off"  # the AI in use gets no notes, or the paper has no text layer


@dataclass(frozen=True)
class PrepStatus:
    state: PrepState
    stages_done: int
    stages_total: int
    # The stage being worked on now, when reading.
    stage: DigestStage | None = None
    error: str | None = None


class WriteStep(StrEnum):
    """How far the Guide or summary being written has got."""

    READING = "reading"  # the model is reading the paper
    WRITING = "writing"
    CHECKING = "checking"  # its quotes, or the papers it recommends, are looked up


StepWatcher = Callable[[WriteStep], None]


class Extra(Protocol):
    """Something written once per paper from its text, such as the Guide."""

    name: str

    async def write(
        self,
        context: PaperContext,
        level: Level,
        deeper: bool,
        on_step: StepWatcher,
        topic: ResearchTopic | None = None,
    ) -> None: ...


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
        notes_wanted: Callable[[], bool] = lambda: True,
        concurrency: int = 2,
        extras: Sequence[Extra] = (),
    ) -> None:
        self._dir = storage_dir / "digest"
        self._explainer = explainer
        self._sessions = session_factory
        self._notes_wanted = notes_wanted
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._working: dict[str, DigestStage] = {}
        self._failed: dict[str, tuple[float, str]] = {}
        self._no_text: set[str] = set()
        self._slots = asyncio.Semaphore(concurrency)
        self._extras = {extra.name: extra for extra in extras}
        # By paper and extra: the level and depth asked for, and the write.
        self._writing: dict[tuple[str, str], tuple[tuple[Level, bool], asyncio.Task[None]]] = {}
        self._steps: dict[tuple[str, str], WriteStep] = {}
        # Set once the extras need not wait for the notes (see DigestRequest.on_start).
        self._cached: dict[str, asyncio.Event] = {}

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
        if not self._notes_wanted() or paper_id in self._no_text:
            return PrepStatus(PrepState.OFF, done, total)
        if paper_id in self._failed:
            return PrepStatus(PrepState.FAILED, done, total, error=self._failed[paper_id][1])
        return PrepStatus(PrepState.IDLE, done, total)

    def start_notes(self, paper_id: str) -> None:
        """Write the reading notes, unless they are written, being written, or failed a moment
        ago. Called when the reader asks something about the paper."""
        if self.status(paper_id).state in (PrepState.OFF, PrepState.READY, PrepState.READING):
            return
        failed = self._failed.get(paper_id)
        if failed and time.monotonic() - failed[0] < RETRY_AFTER_SECONDS:
            return
        self._failed.pop(paper_id, None)
        self._cached[paper_id] = asyncio.Event()
        task = asyncio.get_running_loop().create_task(self._run(paper_id))
        self._tasks[paper_id] = task
        task.add_done_callback(lambda _: self._tasks.pop(paper_id, None))

    # Extras ---------------------------------------------------------------------------------

    def writing(self, paper_id: str) -> dict[str, WriteStep]:
        """The extras being written now, and how far each has got."""
        return {
            name: self._steps.get((paper_id, name), WriteStep.READING)
            for name in self._extras
            if (paper_id, name) in self._writing
        }

    async def write_extra(
        self, paper_id: str, name: str, level: Level, deeper: bool = False
    ) -> None:
        """Write an extra because the reader asked, again if it is there already. Joins a
        write that is under way. Raises what the AI raises."""
        running = self._writing.get((paper_id, name))
        if running is not None and running[0] == (level, deeper):
            await asyncio.shield(running[1])
            return
        if running is not None:
            running[1].cancel()  # another level or depth: it must not overwrite this one later
        await asyncio.shield(self._spawn_extra(paper_id, name, level, deeper))

    async def await_extra(self, paper_id: str, name: str) -> None:
        """Wait until a write of an extra that is under way ends. Never starts one."""
        running = self._writing.get((paper_id, name))
        if running is not None:
            await asyncio.wait([running[1]])

    def _spawn_extra(
        self, paper_id: str, name: str, level: Level, deeper: bool
    ) -> asyncio.Task[None]:
        key = (paper_id, name)
        task = asyncio.get_running_loop().create_task(
            self._run_extra(paper_id, name, level, deeper)
        )
        self._writing[key] = ((level, deeper), task)
        self._steps[key] = WriteStep.READING

        def finished(done: asyncio.Task[None]) -> None:
            if self._writing.get(key, (None, None))[1] is done:
                del self._writing[key]
                self._steps.pop(key, None)
            if done.cancelled():
                return
            error = done.exception()  # also marks it seen when nobody waited for the result
            if error is not None and not isinstance(error, LookupError):  # LookupError: deleted
                logger.warning(
                    "paper_prep.extra_failed",
                    extra={"paper_id": paper_id, "extra": name, "reason": str(error)},
                )

        task.add_done_callback(finished)
        return task

    async def _run_extra(self, paper_id: str, name: str, level: Level, deeper: bool) -> None:
        # Notes that are waiting for those of other papers are not waited for.
        cached = self._cached.get(paper_id) if paper_id in self._working else None
        if cached is not None:
            await cached.wait()
        async with self._sessions() as session:
            context = await load_context(session, paper_id, self.digest(paper_id))
            paper = await session.get(Paper, paper_id)
            topic = await load_topic(session, paper) if paper else None

        def on_step(step: WriteStep) -> None:
            self._steps[(paper_id, name)] = step

        await self._extras[name].write(context, level, deeper, on_step, topic)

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
        for name in self._extras:
            writing = self._writing.pop((paper_id, name), None)
            if writing is not None:
                writing[1].cancel()
        for stage in STAGES:
            self._path(paper_id, stage).unlink(missing_ok=True)
        self._failed.pop(paper_id, None)
        self._no_text.discard(paper_id)

    async def aclose(self) -> None:
        tasks = [*self._tasks.values(), *(task for _, task in self._writing.values())]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    async def _run(self, paper_id: str) -> None:
        cached = self._cached[paper_id]
        try:
            await self._slots.acquire()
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
                    if not self._notes_wanted():
                        return  # turned off since, by a switch to a model that is slow at this
                    started = time.monotonic()
                    notes = await self._explainer.digest(
                        context, DigestRequest(stage, on_start=cached.set)
                    )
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
                self._slots.release()
        finally:
            cached.set()
            if self._cached.get(paper_id) is cached:
                del self._cached[paper_id]

    def _write(self, paper_id: str, stage: DigestStage, notes: str) -> None:
        self._dir.mkdir(parents=True, exist_ok=True)
        path = self._path(paper_id, stage)
        partial = path.with_suffix(".tmp")
        # Even an empty note marks the stage done, so it is not retried forever.
        partial.write_text(notes.strip() + "\n", encoding="utf-8")
        partial.replace(path)
