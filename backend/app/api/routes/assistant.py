"""The chat beside the whole library, which does what the reader asks for (app.services.organizer),
and taking back what was done in any chat."""

from functools import partial

from fastapi import APIRouter, HTTPException, Request, Response, status
from fastapi.responses import StreamingResponse
from sqlalchemy import and_, delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.base import AIProviderError, AIRefusedError, AnswerWatcher
from app.api.answer_stream import SearchWatcher, StepWatcher
from app.api.deps import AnswersDep, OrganizerDep, SessionDep
from app.api.discard import discard_paper
from app.api.routes.list_chat import NDJSON, messages_out, organized_answer, save_turn
from app.api.schemas import ChangesUndoneOut, ListChatIn, ListMessageOut
from app.db.models import ChatMessage, ListMessage
from app.services.organizer import Here, chat_so_far, suggested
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


@router.post("/assistant/chat/stream", response_class=StreamingResponse, responses=NDJSON)
async def ask_assistant(
    request: Request, payload: ListChatIn, organizer: OrganizerDep, answers: AnswersDep
) -> StreamingResponse:
    """Ask for something to be done in the library, or about what is in it. The changes are made
    at once and listed in the answer's ``extra.changes``. One AI call, or two with a search of the
    paper databases in between."""

    async def work(
        _: AnswerWatcher, on_search: SearchWatcher, on_step: StepWatcher
    ) -> list[ListMessageOut]:
        async with request.app.state.session_factory() as session:
            recent = (await _messages(session))[-request.app.state.settings.chat_history_limit :]
            try:
                organized = await organizer.run(
                    session,
                    payload.question,
                    Here(),
                    conversation=chat_so_far(recent),
                    outside=suggested(recent),
                    on_step=on_step,
                    on_search=on_search,
                )
            except AIRefusedError as error:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
            except AIProviderError as error:
                raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
            return await save_turn(session, {}, payload.question, organized_answer({}, organized))

    return answers.respond(work)


@router.delete("/assistant/chat", status_code=status.HTTP_204_NO_CONTENT)
async def clear_assistant_chat(session: SessionDep) -> Response:
    await session.execute(delete(ListMessage).where(_OF_THE_LIBRARY))
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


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
