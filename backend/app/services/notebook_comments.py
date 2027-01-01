"""Comments on a notebook. They stand beside the document, never in it."""

from collections.abc import Sequence

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.schemas import NotebookCommentIn
from app.db.models import NotebookComment

MAX_COMMENTS = 2_000


class CommentError(ValueError):
    """The comment can't be added, for a reason to tell."""


async def comments_on(session: AsyncSession, notebook_id: str) -> Sequence[NotebookComment]:
    """All of them, the first one written first."""
    return (
        await session.scalars(
            select(NotebookComment)
            .where(NotebookComment.notebook_id == notebook_id)
            .order_by(NotebookComment.created_at, NotebookComment.id)
        )
    ).all()


async def add_comment(
    session: AsyncSession, notebook_id: str, written: NotebookCommentIn
) -> NotebookComment:
    count = await session.scalar(
        select(func.count(NotebookComment.id)).where(NotebookComment.notebook_id == notebook_id)
    )
    if (count or 0) >= MAX_COMMENTS:
        raise CommentError("This notebook has as many comments as it can hold.")
    if written.thread_id is not None:
        thread = await session.get(NotebookComment, written.thread_id)
        if thread is None or thread.notebook_id != notebook_id or thread.thread_id is not None:
            raise CommentError("This comment is no longer there.")
        # An answer to something that was settled opens it again.
        thread.resolved_at = None
    comment = NotebookComment(
        notebook_id=notebook_id,
        thread_id=written.thread_id,
        body=written.body,
        **(written.place.model_dump() if written.place else {}),
    )
    session.add(comment)
    await session.commit()
    return comment
