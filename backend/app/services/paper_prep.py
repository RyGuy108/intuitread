"""Reads each paper in the background as soon as it is added, so later answers are fast.

Without this, the reader's first Explain or question had to wait while Claude read the whole
paper from scratch. Now, right after an upload or import, IntuitRead:

1. writes a short map (overview, sections, notation) with a small, cheap model;
2. then works through every equation, figure and step of the method in a second pass.

Beside these, the paper's Guide and structured summary (see app.services.paper_extras) are written,
so their tabs are filled before anyone opens them. The first of them also puts the paper in the
prompt cache of the model that answers the reader, so the first question skips the slow read. (If
one model does everything, they wait until the notes have put it there.)

Papers wait their turn, but one the reader opens goes ahead of the rest.

Each stage is saved as Markdown in ``<storage>/digest/<paper id>.<stage>.md``. Every explain and
chat call reads the notes written so far next to the paper, so answers can lean on work done
ahead of time instead of redoing it.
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

from app.ai.base import DigestRequest, DigestStage, Explainer, Level, PaperContext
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


class Extra(Protocol):
    """Something written once per paper from its text, such as the Guide."""

    name: str

    def saved(self, paper_id: str) -> bool: ...

    async def write(self, context: PaperContext, level: Level) -> None: ...


class _Slots:
    """Lets a few papers through at a time, first come first served, except that one the reader
    opens stops waiting at once."""

    def __init__(self, size: int) -> None:
        self._free = size
        self._waiting: dict[str, asyncio.Event] = {}

    async def acquire(self, paper_id: str) -> None:
        if self._free > 0:
            self._free -= 1
            return
        turn = self._waiting[paper_id] = asyncio.Event()
        try:
            await turn.wait()
        except asyncio.CancelledError:
            if self._waiting.pop(paper_id, None) is None:
                self.release()  # the slot was handed over just before the cancel
            raise

    def release(self) -> None:
        self._free += 1
        while self._free > 0 and self._waiting:
            self._let_in(next(iter(self._waiting)))

    def hurry(self, paper_id: str) -> None:
        if paper_id in self._waiting:
            self._let_in(paper_id)

    def _let_in(self, paper_id: str) -> None:
        self._free -= 1  # below zero while a hurried paper runs beside a full set
        self._waiting.pop(paper_id).set()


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
        enabled: Callable[[], bool] = lambda: True,
        concurrency: int = 2,
        extras: Sequence[Extra] = (),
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
        self._slots = _Slots(concurrency)
        self._extras = {extra.name: extra for extra in extras}
        self._writing: dict[tuple[str, str], tuple[Level, asyncio.Task[None]]] = {}
        self._extra_failed: dict[tuple[str, str], float] = {}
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
        if not self._enabled() or paper_id in self._no_text:
            return PrepStatus(PrepState.OFF, done, total)
        if paper_id in self._failed:
            return PrepStatus(PrepState.FAILED, done, total, error=self._failed[paper_id][1])
        return PrepStatus(PrepState.IDLE, done, total)

    def start(
        self,
        paper_id: str,
        level: Level = Level.UNDERGRAD,
        *,
        extras: bool = True,
        opened: bool = False,
    ) -> PrepStatus:
        """Start reading the paper unless it is read, being read, or failed a moment ago, and
        write the extras it lacks. ``opened`` puts it ahead of papers nobody is looking at."""
        current = self.status(paper_id)
        if current.state is PrepState.OFF:
            return current
        if opened:
            self._slots.hurry(paper_id)
        if current.state not in (PrepState.READY, PrepState.READING):
            failed = self._failed.get(paper_id)
            if failed and time.monotonic() - failed[0] < RETRY_AFTER_SECONDS:
                return current
            self._failed.pop(paper_id, None)
            self._cached[paper_id] = asyncio.Event()
            task = asyncio.get_running_loop().create_task(self._run(paper_id))
            self._tasks[paper_id] = task
            task.add_done_callback(lambda _: self._tasks.pop(paper_id, None))
            if opened:
                # The task has not run yet, so it is not waiting for a slot yet either.
                asyncio.get_running_loop().call_soon(self._slots.hurry, paper_id)
        if extras:
            for name in self._extras:
                self._write_ahead(paper_id, name, level)
        return self.status(paper_id)

    # Extras ---------------------------------------------------------------------------------

    def writing(self, paper_id: str) -> list[str]:
        """The extras being written now."""
        return [name for name in self._extras if (paper_id, name) in self._writing]

    async def write_extra(self, paper_id: str, name: str, level: Level) -> None:
        """Write an extra because the reader asked, again if it is there already. Joins the
        background write when that is under way. Raises what the AI raises."""
        running = self._writing.get((paper_id, name))
        if running is not None and running[0] is level:
            self._slots.hurry(paper_id)
            await asyncio.shield(running[1])
            return
        if running is not None:
            running[1].cancel()  # another level: it must not overwrite this one later
        await asyncio.shield(self._spawn_extra(paper_id, name, level))

    async def await_extra(self, paper_id: str, name: str, level: Level) -> None:
        """Wait until the background write of an extra ends, starting it if need be. Returns
        with nothing saved when background reading is off or the write failed."""
        self.start(paper_id, level, opened=True)
        running = self._writing.get((paper_id, name))
        if running is not None:
            await asyncio.wait([running[1]])

    def _write_ahead(self, paper_id: str, name: str, level: Level) -> None:
        key = (paper_id, name)
        if key in self._writing or self._extras[name].saved(paper_id):
            return
        failed = self._extra_failed.get(key)
        if failed is not None and time.monotonic() - failed < RETRY_AFTER_SECONDS:
            return
        self._spawn_extra(paper_id, name, level, ahead=True)

    def _spawn_extra(
        self, paper_id: str, name: str, level: Level, *, ahead: bool = False
    ) -> asyncio.Task[None]:
        key = (paper_id, name)
        task = asyncio.get_running_loop().create_task(
            self._run_extra(paper_id, name, level, ahead=ahead)
        )
        self._writing[key] = (level, task)

        def finished(done: asyncio.Task[None]) -> None:
            if self._writing.get(key, (None, None))[1] is done:
                del self._writing[key]
            if done.cancelled():
                return
            error = done.exception()  # also marks it seen when nobody waited for the result
            if error is None:
                self._extra_failed.pop(key, None)
            elif not isinstance(error, LookupError):  # a LookupError: deleted meanwhile
                self._extra_failed[key] = time.monotonic()
                logger.warning(
                    "paper_prep.extra_failed",
                    extra={"paper_id": paper_id, "extra": name, "reason": str(error)},
                )

        task.add_done_callback(finished)
        return task

    async def _run_extra(self, paper_id: str, name: str, level: Level, *, ahead: bool) -> None:
        cached = self._cached.get(paper_id)
        if cached is not None:
            await cached.wait()
        if ahead and (paper_id in self._failed or paper_id in self._no_text):
            return  # it would fail the same way; the reader can still ask for it
        async with self._sessions() as session:
            context = await load_context(session, paper_id, self.digest(paper_id))
        if ahead and not self._enabled():
            return  # turned off since; the reader can still ask for it
        await self._extras[name].write(context, level)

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
            self._extra_failed.pop((paper_id, name), None)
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
            await self._slots.acquire(paper_id)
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
                    if not self._enabled():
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
