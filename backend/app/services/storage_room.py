"""How much of a hosted copy's disk one person can fill with papers, pictures and files.

Counted from the files themselves, so nothing has to be kept in step with them."""

import asyncio
import shutil
from collections.abc import Iterable
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.viewer import viewer_id
from app.db.models import NotebookImage, Paper, TeamPaper
from app.services.deleted_items import pdfs_kept
from app.services.storage import PdfStorage

# Left free on the disk whoever asks: the database may be on it too, and stops when it is full.
KEPT_FREE = 2 * 1024**3
GB = 1024**3

NO_ROOM = "IntuitRead has no room for anything new right now. Please try again later."


class NoRoomError(Exception):
    """The message is for the reader."""


async def check_room(
    session: AsyncSession, storage: PdfStorage, size: int, what: str = "this paper"
) -> None:
    """Raises NoRoomError when the viewer can't store ``size`` bytes more."""
    if storage.per_person is None:
        return
    viewer = viewer_id()
    keys = list(await session.scalars(select(Paper.pdf_key)))
    keys += await session.scalars(select(NotebookImage.file_key))
    # What they passed on to a team stays there when they delete their own copy.
    shared = await session.scalars(
        select(TeamPaper.pdf_key).where(
            TeamPaper.added_by == viewer, TeamPaper.pdf_key.is_not(None)
        )
    )
    keys += [key for key in shared if key]
    await asyncio.to_thread(_check, storage, viewer, keys, size, what)


def _check(storage: PdfStorage, viewer: str, keys: list[str], size: int, what: str) -> None:
    limit = storage.per_person or 0
    stored = _size(storage.path(key) for key in keys)
    deleted = _size(pdfs_kept(storage.root, viewer))
    if stored + deleted + size > limit:
        message = (
            f"You have {limit / GB:g} GB of space for papers, pictures and files, and {what} "
            "doesn’t fit. "
            "Delete what you no longer need to make room."
        )
        if deleted:
            message += (
                " Papers the assistant deleted take up space for 30 days, so that you can undo it."
            )
        raise NoRoomError(message)
    if shutil.disk_usage(storage.root).free - size < KEPT_FREE:
        raise NoRoomError(NO_ROOM)


def _size(files: Iterable[Path]) -> int:
    """A file under two names (PdfStorage.copy) takes up its space once."""
    sizes = {}
    for file in files:
        try:
            found = file.stat()
        except FileNotFoundError:
            continue
        sizes[found.st_dev, found.st_ino] = found.st_size
    return sum(sizes.values())
