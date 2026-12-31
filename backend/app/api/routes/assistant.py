"""What the AI changed in the library when a chat could still do that (app.services.organizer), and
taking it back. Its chat beside the whole library can be read, but takes no more messages."""

from functools import partial

from fastapi import APIRouter, HTTPException, Request, status
from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import SessionDep
from app.api.discard import discard_paper
from app.api.routes.list_chat import messages_out
from app.api.schemas import ChangesUndoneOut, ListMessageOut
from app.db.models import ChatMessage, ListMessage
from app.services.undo_changes import undo_changes

router = APIRouter(tags=["assistant"])

# A message that belongs to no review, map or folder is of the chat beside the whole library.
_OF_THE_LIBRARY = and_(
    ListMessage.review_id.is_(None), ListMessage.map_id.is_(None), ListMessage.folder_id.is_(None)
)


async def _messages(session: AsyncSession) -> list[ListMessage]:
    query = (
        select(ListMessage)
        .where(_OF_THE_LIBRARY)
        .order_by(ListMessage.created_at, ListMessage.role.desc())
    )
    return list((await session.scalars(query)).all())


@router.get("/assistant/chat", response_model=list[ListMessageOut])
async def assistant_chat(session: SessionDep) -> list[ListMessageOut]:
    return await messages_out(session, await _messages(session))


@router.post("/changes/{message_id}/undo", response_model=ChangesUndoneOut)
async def undo(message_id: str, request: Request, session: SessionDep) -> ChangesUndoneOut:
    """Take back everything the assistant did for one message, of any chat. What the reader has
    changed again since stays as it is, and ``kept`` says so."""
    message: ListMessage | ChatMessage | None = await session.get(ListMessage, message_id)
    if message is None:
        message = await session.get(ChatMessage, message_id)
    changes = message.extra.get("changes") if message else None
    if message is None or not changes:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "there is nothing to undo here")
    if changes["undone"]:
        raise HTTPException(status.HTTP_409_CONFLICT, "this has been undone already")
    kept = await undo_changes(
        session,
        changes["undo"],
        partial(discard_paper, request.app.state, session),
        request.app.state.deleted,
    )
    message.extra = {**message.extra, "changes": {**changes, "undone": True, "kept": kept}}
    await session.commit()
    return ChangesUndoneOut(kept=kept)
