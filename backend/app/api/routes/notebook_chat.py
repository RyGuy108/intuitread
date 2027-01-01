"""Asking from a notebook, about everything the reader has for its research."""

import re
from collections.abc import Sequence
from dataclasses import replace
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response, status
from fastapi.responses import StreamingResponse
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.base import AnswerWatcher, Excerpt, Explainer, FolderRequest, Kept, SourcePaper
from app.api.answer_stream import SearchWatcher, StepWatcher
from app.api.deps import AnswersDep, ExplainerDep, SessionDep
from app.api.routes.cross_paper import GENERAL_QUERY, answered, look_in, search_query
from app.api.routes.list_chat import NDJSON, keep_list_ready, messages_out, save_turn
from app.api.schemas import ListMessageOut, NotebookAskIn
from app.db.models import ListMessage, Notebook
from app.services.cross_paper import conversation, latest
from app.services.notebook_assistant import MAX_NAMED, library_name, load_library, writing_in
from app.services.passages import query_words

router = APIRouter(tags=["notebooks"])

# How much of the papers' and notes' text goes with a question.
PASSAGES_CHARS = 20_000
# Words for the asking and not for what is asked: "What in my notes bears on this paragraph?" is
# not about paragraphs.
_ASKING = re.compile(
    r"\b(?:my|this|these|here|papers?|notes?|noted|notebooks?|library|folders?|highlights?|"
    r"paragraphs?|sentences?|passages?|sections?|claims?|sources?|citations?|research question|"
    r"bears?|consider(?:ed)?|miss(?:ed|ing)?|disagree(?:s|ment)?|think|wr(?:ite|iting|ote|itten))\b",
    re.IGNORECASE,
)


async def _notebook(session: AsyncSession, notebook_id: str) -> Notebook:
    notebook = await session.get(Notebook, notebook_id)
    if notebook is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "notebook not found")
    return notebook


async def _messages(session: AsyncSession, notebook_id: str) -> list[ListMessage]:
    query = (
        select(ListMessage)
        .where(ListMessage.notebook_id == notebook_id)
        .order_by(ListMessage.created_at, ListMessage.role.desc())
    )
    return list((await session.scalars(query)).all())


async def _ask(
    session: AsyncSession,
    notebook_id: str,
    payload: NotebookAskIn,
    explainer: Explainer,
    history_limit: int,
    on_text: AnswerWatcher,
    on_search: SearchWatcher,
) -> list[ListMessageOut]:
    notebook = await _notebook(session, notebook_id)
    library = await load_library(session, notebook.folder_id)
    sources = library.sources
    earlier = await _messages(session, notebook_id)
    shown: set[tuple[str, str]] = set()

    async def look(queries: Sequence[str]) -> list[Excerpt]:
        return await look_in(session, sources, library.scope, shown, queries, PASSAGES_CHARS)

    # "What have I missed here?" has no words to look for: what they are writing has them.
    at = payload.selection or payload.paragraph or library.question_of(notebook)
    question = search_query(_ASKING.sub(" ", payload.question) if at else payload.question, earlier)
    if at:
        question = "" if question == GENERAL_QUERY else _ASKING.sub(" ", question)
    queries = [query for query in (question, at) if query_words(query)]
    writing = writing_in(
        library,
        notebook,
        " ".join(queries),
        selection=payload.selection,
        paragraph=payload.paragraph,
    )
    excerpts = await look(queries)
    beyond = sorted({excerpt.paper for excerpt in excerpts if excerpt.paper > MAX_NAMED})
    unlisted = [
        (n, SourcePaper(p.title, p.authors, p.year)) for n in beyond if (p := sources.paper(n))
    ]
    ask = FolderRequest(
        question=payload.question,
        level=payload.level,
        excerpts=excerpts,
        conversation=conversation(latest(earlier, history_limit)),
        on_text=lambda text: on_text(library.link_notebooks(sources.link_so_far(text))),
        writing=replace(writing, unlisted=unlisted),
    )
    draft, looked_for = await answered(session, explainer, library.context, ask, look, on_search)
    await sources.check(session, sources.cited_in(draft.answer))
    content, cited = sources.link(draft.answer)
    await _notebook(session, notebook_id)  # it may have been deleted meanwhile
    extra: dict[str, Any] = draft.credit() | ({"searched": looked_for} if looked_for else {})
    answer = ListMessage(
        notebook_id=notebook_id,
        role="assistant",
        content=library.link_notebooks(content),
        quotes=[c.saved() for c in cited],
        papers=[],
        extra=extra,
    )
    where: dict[str, str | None] = {"notebook_id": notebook_id}
    return await save_turn(session, where, payload.question, answer)


@router.get("/notebooks/{notebook_id}/chat", response_model=list[ListMessageOut])
async def notebook_chat(notebook_id: str, session: SessionDep) -> list[ListMessageOut]:
    await _notebook(session, notebook_id)
    return await messages_out(session, await _messages(session, notebook_id))


@router.post(
    "/notebooks/{notebook_id}/chat/stream", response_class=StreamingResponse, responses=NDJSON
)
async def ask_notebook(
    request: Request,
    notebook_id: str,
    payload: NotebookAskIn,
    explainer: ExplainerDep,
    answers: AnswersDep,
) -> StreamingResponse:
    """Ask from a notebook about the papers, notes and notebooks of its research, sent as it is
    written (see ``AnswerEvent``). It finds and questions, and writes nothing into the notebook.
    The search uses no AI, then there is one AI call, or two when the first asks for other words.
    Links are as in a folder's chat, and "notebook:<id>" is one to a notebook."""

    async def work(
        on_text: AnswerWatcher, on_search: SearchWatcher, _: StepWatcher
    ) -> list[ListMessageOut]:
        async with request.app.state.session_factory() as session:
            limit = request.app.state.settings.chat_history_limit
            return await _ask(session, notebook_id, payload, explainer, limit, on_text, on_search)

    return answers.respond(work)


@router.post("/notebooks/{notebook_id}/keep-ready", status_code=status.HTTP_204_NO_CONTENT)
async def keep_notebook_ready(
    notebook_id: str, session: SessionDep, explainer: ExplainerDep
) -> Response:
    """As for a review: what is kept is the outline of the library."""
    folder_id = (await _notebook(session, notebook_id)).folder_id

    async def load() -> Kept:
        return (await load_library(session, folder_id)).context

    return await keep_list_ready(session, explainer, await library_name(session, folder_id), load)


@router.delete("/notebooks/{notebook_id}/chat", status_code=status.HTTP_204_NO_CONTENT)
async def clear_notebook_chat(notebook_id: str, session: SessionDep) -> Response:
    await session.execute(delete(ListMessage).where(ListMessage.notebook_id == notebook_id))
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
