"""Comments on the words of a notebook (app.services.notebook_comments)."""

from collections.abc import Sequence
from datetime import UTC, datetime

from fastapi import APIRouter, HTTPException, Response, status

from app.api.deps import SessionDep
from app.api.routes.notebooks import load_notebook
from app.api.schemas import NotebookCommentIn, NotebookCommentOut, NotebookCommentUpdate
from app.db.models import NotebookComment
from app.services.notebook_comments import CommentError, add_comment, comments_on

router = APIRouter(prefix="/notebooks/{notebook_id}/comments", tags=["notebooks"])


@router.get("", response_model=list[NotebookCommentOut])
async def list_comments(notebook_id: str, session: SessionDep) -> Sequence[NotebookComment]:
    """The threads and their replies, the first one written first. The resolved ones too."""
    await load_notebook(session, notebook_id)
    return await comments_on(session, notebook_id)


@router.post("", response_model=NotebookCommentOut, status_code=status.HTTP_201_CREATED)
async def write_comment(
    notebook_id: str, payload: NotebookCommentIn, session: SessionDep
) -> NotebookComment:
    await load_notebook(session, notebook_id)
    try:
        return await add_comment(session, notebook_id, payload)
    except CommentError as error:
        raise HTTPException(status.HTTP_409_CONFLICT, str(error)) from None


@router.patch("/{comment_id}", response_model=NotebookCommentOut)
async def update_comment(
    notebook_id: str, comment_id: str, payload: NotebookCommentUpdate, session: SessionDep
) -> NotebookComment:
    """Settle a thread or open it again, or say where its words are now that they were changed."""
    comment = await _comment(session, notebook_id, comment_id)
    if comment.thread_id is not None:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "Only a whole thread can be changed."
        )
    if payload.resolved is not None:
        comment.resolved_at = datetime.now(UTC) if payload.resolved else None
    if payload.place is not None:
        comment.quote = payload.place.quote
        comment.before = payload.place.before
        comment.after = payload.place.after
    await session.commit()
    return comment


@router.delete("/{comment_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_comment(notebook_id: str, comment_id: str, session: SessionDep) -> Response:
    """With its replies, when it is the first of a thread."""
    await session.delete(await _comment(session, notebook_id, comment_id))
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


async def _comment(session: SessionDep, notebook_id: str, comment_id: str) -> NotebookComment:
    await load_notebook(session, notebook_id)
    comment = await session.get(NotebookComment, comment_id)
    if comment is None or comment.notebook_id != notebook_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "comment not found")
    return comment
