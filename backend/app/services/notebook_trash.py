"""Notebooks that were deleted stay in the trash for 30 days, and are then deleted for good."""

import asyncio
import logging
from collections.abc import Collection
from contextlib import suppress
from datetime import UTC, datetime, timedelta

from sqlalchemy import Text, cast, exists, or_, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.viewer import acting_as
from app.db.access import WITH_TRASH
from app.db.models import Notebook, NotebookImage, NotebookVersion
from app.services.notebooks import own_pictures
from app.services.storage import PdfStorage

logger = logging.getLogger(__name__)

# Also for a picture that no notebook shows any more, so that taking it out can be undone.
KEPT_FOR = timedelta(days=30)


async def trashed(session: AsyncSession, notebook_id: str | None = None) -> list[Notebook]:
    """What is in the viewer's trash, the last one deleted first, or this one of it."""
    query = select(Notebook).where(Notebook.deleted_at > datetime.now(UTC) - KEPT_FOR)
    if notebook_id is not None:
        query = query.where(Notebook.id == notebook_id)
    query = query.order_by(Notebook.deleted_at.desc(), Notebook.id)
    return list(await session.scalars(query, execution_options=WITH_TRASH))


async def delete_for_good(
    session: AsyncSession, storage: PdfStorage, notebooks: Collection[Notebook]
) -> None:
    """With their versions, and the pictures that are in nothing else. Commits."""
    pictures: set[str] = set()
    for notebook in notebooks:
        versions = await session.scalars(
            select(NotebookVersion.content).where(NotebookVersion.notebook_id == notebook.id)
        )
        pictures |= own_pictures(notebook.content).union(*(own_pictures(v) for v in versions))
        await session.delete(notebook)
    await session.commit()
    await discard_unused(session, storage, pictures)


async def empty_daily(
    sessions: async_sessionmaker[AsyncSession], storage: PdfStorage, closing: asyncio.Event
) -> None:
    """Runs until the app is ``closing``, so that the 30 days end for those who don't come back too.
    It is told, not cancelled: SQLite's driver can hang when it is cut off in a query."""
    while not closing.is_set():
        try:
            await empty_expired(sessions, storage)
        except (SQLAlchemyError, OSError):
            logger.warning("notebook_trash.not_emptied", exc_info=True)
        with suppress(TimeoutError):
            await asyncio.wait_for(closing.wait(), 24 * 3600)


async def empty_expired(sessions: async_sessionmaker[AsyncSession], storage: PdfStorage) -> None:
    table = Notebook.__table__
    ended = datetime.now(UTC) - KEPT_FOR
    async with sessions() as session:
        # On the table itself: nobody is signed in here (app.db.access).
        owners = await session.scalars(
            select(table.c.user_id).where(table.c.deleted_at <= ended).distinct()
        )
        for owner in owners.all():
            with acting_as(owner):
                query = select(Notebook).where(Notebook.deleted_at <= ended)
                found = await session.scalars(query, execution_options=WITH_TRASH)
                await delete_for_good(session, storage, found.all())


async def discard_unused(session: AsyncSession, storage: PdfStorage, shown: set[str]) -> None:
    """Delete the pictures that no notebook has any more, in the trash or in an earlier version
    either, nor the reader among their figures: those of a notebook that was just deleted for good
    (``shown``), and those taken out of one long ago. Commits."""
    in_a_notebook = exists().where(cast(Notebook.content, Text).contains(NotebookImage.id))
    in_a_version = exists().where(cast(NotebookVersion.content, Text).contains(NotebookImage.id))
    query = select(NotebookImage).where(
        or_(
            NotebookImage.id.in_(shown),
            NotebookImage.created_at < datetime.now(UTC) - KEPT_FOR,
        ),
        ~NotebookImage.kept,
        ~in_a_notebook,
        ~in_a_version,
    )
    unused = list((await session.scalars(query, execution_options=WITH_TRASH)).all())
    keys = [image.file_key for image in unused]
    for image in unused:
        await session.delete(image)
    await session.commit()
    for key in keys:
        storage.delete(key)
