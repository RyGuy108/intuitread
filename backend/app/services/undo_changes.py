"""Takes back what was changed in the library for one message of a chat (app.services.organizer).

Something the reader has changed again since is left as it is, and they are told: their own work
comes first.
"""

from collections.abc import Awaitable, Callable, Sequence
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.access import WITH_TRASH
from app.db.models import (
    ChatMessage,
    Folder,
    Highlight,
    ListMessage,
    LiteratureReview,
    ManuscriptCheck,
    MarginNote,
    Notebook,
    NotebookImage,
    Paper,
    PaperResource,
    ReadingMap,
    ReviewPaper,
    WebLink,
)
from app.services.deleted_items import DeletedItems
from app.services.folders import descendants

Row = Folder | Paper | WebLink | Notebook | ReadingMap | ReviewPaper
ROWS: dict[str, type[Row]] = {
    "folder": Folder,
    "paper": Paper,
    "website": WebLink,
    "notebook": Notebook,
    "map": ReadingMap,
    "review_paper": ReviewPaper,
}


async def in_folder(session: AsyncSession, folder_id: str) -> bool:
    """Whether anything would lose its place, or go, if the folder did. A notebook in
    the trash counts, and so does the folder's own chat."""
    for column in (
        Paper.folder_id,
        WebLink.folder_id,
        Folder.parent_id,
        Notebook.folder_id,
        NotebookImage.folder_id,
        LiteratureReview.folder_id,
        ManuscriptCheck.folder_id,
        ListMessage.folder_id,
    ):
        query = select(func.count()).where(column == folder_id)
        if await session.scalar(query, execution_options=WITH_TRASH):
            return True
    return False


def map_paper_ids(reading_map: ReadingMap) -> list[str]:
    return [str(item["paper_id"]) for item in reading_map.items]


async def undo_changes(
    session: AsyncSession,
    steps: Sequence[dict[str, Any]],
    discard: Callable[[Paper], Awaitable[None]],
    deleted: DeletedItems,
) -> list[str]:
    """Undo the steps, the last one first. Returns what was left as it is, and why."""
    kept: list[str] = []
    for step in reversed(steps):
        op = step["op"]
        if op == "set":
            note = await _set_back(session, step)
        elif op == "map_papers":
            note = await _papers_back(session, step)
        elif op == "deleted":
            back = await deleted.restore(session, step["key"])
            note = None if back else f"\u201c{step['name']}\u201d could not be brought back."
        elif op == "deleted_folder":
            note = await _folder_back(session, step)
        elif op == "added":
            note = await _take_out(session, step, discard)
        elif step["what"] == "folder":
            note = await _unmake_folder(session, step)
        else:
            note = await _unmake_map(session, step)
        await session.flush()
        if note and note not in kept:
            kept.append(note)
    return kept


def _name(row: Any) -> str:
    text = getattr(row, "title", None) or getattr(row, "name", None) or getattr(row, "topic", None)
    return f"\u201c{text or 'A paper'}\u201d"


async def _set_back(session: AsyncSession, step: dict[str, Any]) -> str | None:
    row: Row | None = await session.get(ROWS[step["what"]], step["id"])
    if row is None:
        return None  # deleted since
    field, before = step["field"], step["before"]
    if getattr(row, field) != step["after"]:
        return f"{_name(row)} has been changed since, so it was left as it is."
    if field in ("folder_id", "parent_id") and before:
        if await session.get(Folder, before) is None:
            before = None
        elif field == "parent_id":
            folders = list(await session.scalars(select(Folder)))
            if before in descendants(folders, row.id):
                return f"{_name(row)} has been changed since, so it was left as it is."
    setattr(row, field, before)
    return None


async def _papers_back(session: AsyncSession, step: dict[str, Any]) -> str | None:
    reading_map = await session.get(ReadingMap, step["id"])
    if reading_map is None:
        return None
    if map_paper_ids(reading_map) != step["after"]:
        return f"The map {_name(reading_map)} has been changed since, so it was left as it is."
    reading_map.items = step["before"]
    return None


async def _folder_back(session: AsyncSession, step: dict[str, Any]) -> str | None:
    if await session.get(Folder, step["id"]) is None:
        parent = step["parent_id"]
        if parent and await session.get(Folder, parent) is None:
            parent = None
        session.add(
            Folder(id=step["id"], name=step["name"], parent_id=parent, topic=step.get("topic"))
        )
    return None


async def _unmake_folder(session: AsyncSession, step: dict[str, Any]) -> str | None:
    folder = await session.get(Folder, step["id"])
    if folder is None:
        return None
    if await in_folder(session, folder.id):
        return f"The folder {_name(folder)} is in use now, so it was kept."
    for reading_map in await session.scalars(
        select(ReadingMap).where(ReadingMap.folder_id == folder.id)
    ):
        reading_map.folder_id = None
    await session.flush()
    await session.delete(folder)
    return None


async def _unmake_map(session: AsyncSession, step: dict[str, Any]) -> str | None:
    reading_map = await session.get(ReadingMap, step["id"])
    if reading_map is None:
        return None
    changed = (reading_map.topic, map_paper_ids(reading_map)) != (step["topic"], step["papers"])
    asked = select(func.count()).where(ListMessage.map_id == reading_map.id)
    if changed or await session.scalar(asked):
        return f"The map {_name(reading_map)} is in use now, so it was kept."
    await session.delete(reading_map)
    return None


async def _take_out(
    session: AsyncSession, step: dict[str, Any], discard: Callable[[Paper], Awaitable[None]]
) -> str | None:
    """A paper that was added goes again, unless the reader has done something with it."""
    paper = await session.get(Paper, step["id"])
    if paper is None:
        return None
    used = bool(
        paper.summary
        or paper.saved_note
        or paper.last_opened_at
        or paper.reading_status != "not_started"
    )
    for column in (
        Highlight.paper_id,
        MarginNote.paper_id,
        ChatMessage.paper_id,
        PaperResource.paper_id,
    ):
        count = await session.scalar(select(func.count()).where(column == paper.id))
        used = used or bool(count)
    maps = await session.scalars(select(ReadingMap))
    if used or any(paper.id in map_paper_ids(m) for m in maps):
        return f"{_name(paper)} is in use now, so it stays in your library."
    await discard(paper)
    return None
