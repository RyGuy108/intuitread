"""What the reader is researching when they open a paper, so that the Guide and the summary can
point out what is useful for it.

It comes from what the reader set up themselves: the folder the paper is in, by the topic they gave
it or else its name, and their note on why they saved the paper. Uses no AI.
"""

from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.base import ResearchTopic
from app.db.models import Folder, Paper


def folder_topic(folders: Sequence[Folder], folder_id: str | None) -> str:
    """The topic of a folder, "" for none. A folder with no topic of its own goes by its name,
    after the topic of the folder it is in."""
    by_id = {folder.id: folder for folder in folders}
    parts: list[str] = []
    seen: set[str] = set()
    current = by_id.get(folder_id) if folder_id else None
    while current is not None and current.id not in seen:
        seen.add(current.id)
        if current.topic is not None:
            # One that was turned off adds nothing, and folders inside it still go by their names.
            parts += [current.topic] if current.topic else []
            break
        parts.append(current.name)
        current = by_id.get(current.parent_id) if current.parent_id else None
    return " / ".join(reversed(parts))


async def load_topic(session: AsyncSession, paper: Paper) -> ResearchTopic | None:
    """Null when nothing says what the paper is for, or the reader turned its folder's topic off."""
    folders = list(await session.scalars(select(Folder))) if paper.folder_id else []
    own = next((folder for folder in folders if folder.id == paper.folder_id), None)
    if own is not None and own.topic == "":
        return None
    topic = folder_topic(folders, paper.folder_id)
    why = paper.saved_note.strip()
    return ResearchTopic(topic=topic, why=why) if topic or why else None
