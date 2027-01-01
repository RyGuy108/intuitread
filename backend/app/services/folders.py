from uuid import NAMESPACE_OID, uuid5

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.viewer import viewer_id
from app.db.models import Folder, LiteratureReview, Notebook, Paper, WebLink

UNNAMED = "Unnamed workspace"


async def settled_folders(session: AsyncSession) -> list[Folder]:
    """The viewer's folders, by name. Everyone has a workspace of their own and everything is in
    one: whoever has none yet gets one to name, and so does what was saved without a place."""
    by_name = select(Folder).order_by(Folder.name)
    folders = list((await session.scalars(by_name)).all())
    loose = [
        kind
        for kind in (Paper, WebLink, Notebook, LiteratureReview)
        if await session.scalar(select(kind.id).where(kind.folder_id.is_(None)).limit(1))
    ]
    if not loose and any(not f.parent_id and not f.team_id for f in folders):
        return folders
    # Always the same ID, so that two requests at once can't make two of them.
    first = uuid5(NAMESPACE_OID, f"workspace of {viewer_id()}").hex
    if all(folder.id != first for folder in folders):
        session.add(Folder(id=first, name=UNNAMED))
        try:
            await session.commit()
        except IntegrityError:
            await session.rollback()
    for kind in loose:
        await session.execute(update(kind).where(kind.folder_id.is_(None)).values(folder_id=first))
    await session.commit()
    return list((await session.scalars(by_name)).all())


def descendants(folders: list[Folder], folder_id: str) -> set[str]:
    found: set[str] = set()
    frontier = [folder_id]
    while frontier:
        current = frontier.pop()
        for folder in folders:
            if folder.parent_id == current and folder.id not in found:
                found.add(folder.id)
                frontier.append(folder.id)
    return found


def outermost(folders: list[Folder], folder_id: str) -> str:
    parents = {folder.id: folder.parent_id for folder in folders}
    found, seen = folder_id, {folder_id}
    while (parent := parents.get(found)) is not None and parent not in seen:
        seen.add(parent)
        found = parent
    return found


def family(folders: list[Folder], folder_id: str) -> set[str]:
    """Every folder of the same research: the outermost one around this one, and all within it."""
    root = outermost(folders, folder_id)
    return {root} | descendants(folders, root)
