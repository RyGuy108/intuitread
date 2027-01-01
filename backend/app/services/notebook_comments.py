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


def for_visitors(comments: Sequence[NotebookComment]) -> list[NotebookComment]:
    """The open threads that a visitor started, with the answers to them. What the owner wrote for
    themselves stays theirs."""
    theirs = {
        each.id
        for each in comments
        if each.thread_id is None and each.author and each.resolved_at is None
    }
    return [each for each in comments if (each.thread_id or each.id) in theirs]


async def add_comment(
    session: AsyncSession, notebook_id: str, written: NotebookCommentIn, *, author: str = ""
) -> NotebookComment:
    """``author`` is the name a visitor gave. They can only answer in threads that they see."""
    count = await session.scalar(
        select(func.count(NotebookComment.id)).where(NotebookComment.notebook_id == notebook_id)
    )
    if (count or 0) >= MAX_COMMENTS:
        raise CommentError("This notebook has as many comments as it can hold.")
    if written.thread_id is not None:
        thread = await session.get(NotebookComment, written.thread_id)
        if (
            thread is None
            or thread.notebook_id != notebook_id
            or thread.thread_id is not None
            or (author and not for_visitors([thread]))
        ):
            raise CommentError("This comment is no longer there.")
        # An answer to something that was settled opens it again.
        thread.resolved_at = None
    comment = NotebookComment(
        notebook_id=notebook_id,
        thread_id=written.thread_id,
        body=written.body,
        author=author,
        **(written.place.model_dump() if written.place else {}),
    )
    session.add(comment)
    await session.commit()
    return comment
