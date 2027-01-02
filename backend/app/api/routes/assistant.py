"""The changes to the library that a folder's chat proposed (app.services.organizer): making those
the reader ticked, turning them down, and taking them back. The chat beside the whole library, which
once made changes by itself, can be read but takes no more messages."""

from functools import partial

from fastapi import APIRouter, HTTPException, Request, status
from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import SessionDep
from app.api.discard import discard_paper
from app.api.routes.list_chat import messages_out
from app.api.schemas import ChangesChosenIn, ChangesUndoneOut, ListMessageOut
from app.db.models import ChatMessage, Folder, ListMessage
from app.services.organizer import apply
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


async def _proposed(session: AsyncSession, message_id: str) -> tuple[ListMessage, Folder]:
    """The message with changes that are still open. It is locked, so that of two requests at once
    one is told."""
    message = await session.get(ListMessage, message_id, with_for_update=True)
    folder = await session.get(Folder, message.folder_id or "") if message else None
    if message is None or folder is None or not message.extra.keys() & {"proposal", "changes"}:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "there are no changes to make here")
    if "changes" in message.extra:
        raise HTTPException(status.HTTP_409_CONFLICT, "these changes have been made already")
    return message, folder


@router.post("/changes/{message_id}/apply", response_model=ListMessageOut)
async def apply_changes(
    message_id: str, payload: ChangesChosenIn, session: SessionDep
) -> ListMessageOut:
    """Make the proposed changes that the reader ticked. Uses no AI. What was changed since they
    were proposed stays as it is, and the result says so."""
    message, folder = await _proposed(session, message_id)
    proposal = message.extra["proposal"]
    changes = await apply(session, folder, proposal["steps"], set(payload.chosen))
    kept = {key: value for key, value in message.extra.items() if key != "proposal"}
    message.extra = {**kept, "changes": changes}
    await session.commit()
    return (await messages_out(session, [message]))[0]


@router.post("/changes/{message_id}/dismiss", response_model=ListMessageOut)
async def dismiss_changes(message_id: str, session: SessionDep) -> ListMessageOut:
    """Turn the proposed changes down. They stay in the chat to read, and can still be applied."""
    message, _ = await _proposed(session, message_id)
    proposal = {**message.extra["proposal"], "dismissed": True}
    message.extra = {**message.extra, "proposal": proposal}
    await session.commit()
    return (await messages_out(session, [message]))[0]


@router.post("/changes/{message_id}/undo", response_model=ChangesUndoneOut)
async def undo(message_id: str, request: Request, session: SessionDep) -> ChangesUndoneOut:
    """Take back everything that was changed for one message, of any chat. What the reader has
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
