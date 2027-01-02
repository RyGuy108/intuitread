"""Questions about all the papers in a folder, and what other papers say about a passage."""

from collections.abc import Awaitable, Callable, Sequence
from dataclasses import replace
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response, status
from fastapi.responses import StreamingResponse
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.base import (
    AIProviderError,
    AIRefusedError,
    AnswerWatcher,
    ConnectRequest,
    Excerpt,
    Explainer,
    FolderContext,
    FolderDraft,
    FolderRequest,
    Kept,
    SourcePaper,
)
from app.api.answer_stream import SearchWatcher, StepWatcher
from app.api.deps import AnswersDep, ExplainerDep, SessionDep, load_paper
from app.api.routes.library_search import with_subfolders
from app.api.routes.list_chat import (
    NDJSON,
    keep_list_ready,
    messages_out,
    save_turn,
)
from app.api.schemas import (
    ConnectedPassage,
    ConnectIn,
    ConnectionOut,
    FolderAskIn,
    ListMessageOut,
    NearbyOut,
    SourceSearchIn,
)
from app.db.models import Folder, ListMessage, Paper
from app.services.cross_paper import (
    QUESTION_CHARS,
    Cited,
    Sources,
    clean_lookups,
    conversation,
    latest,
    linking_watcher,
    listed,
    load_openings,
)
from app.services.folders import family
from app.services.library_search import PassageKind, Scope
from app.services.organizer import propose
from app.services.passages import Found, find_passages, query_words

router = APIRouter(tags=["across papers"])

# "What do they conclude?" has no word to look for but those that papers conclude with.
GENERAL_QUERY = "we show results demonstrate conclude contribution limitation propose"
# A follow-up this short ("And on longer texts?") is about what was asked before it.
SHORT_QUESTION = 4
# What the model reads to judge how other papers bear on a passage, and how many it may name.
CONNECT_CHARS = 14_000
MAX_CONNECTIONS = 6
# Shown at once, before the model has read anything.
MAX_NEARBY = 8
NEARBY_PER_PAPER = 2


# Ask a folder


async def _folder(session: AsyncSession, folder_id: str) -> Folder:
    folder = await session.get(Folder, folder_id)
    if folder is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "folder not found")
    return folder


async def _messages(session: AsyncSession, folder_id: str) -> list[ListMessage]:
    query = (
        select(ListMessage)
        .where(ListMessage.folder_id == folder_id)
        .order_by(ListMessage.created_at, ListMessage.role.desc())
    )
    return list((await session.scalars(query)).all())


async def _opened(
    session: AsyncSession, folder_id: str
) -> tuple[FolderContext, Scope, Sources, set[tuple[str, str]]]:
    """The folder as every question sees it, where to look for passages, and what is shown
    already."""
    folder = await _folder(session, folder_id)
    scope = Scope(folder_ids=await with_subfolders(session, folder_id))
    papers = await session.scalars(
        select(Paper).where(*scope.conditions()).order_by(Paper.created_at, Paper.id)
    )
    sources = Sources([listed(paper) for paper in papers])
    opened, shown = await load_openings(session, sources)
    return FolderContext(folder.name, opened, f"folder:{folder_id}"), scope, sources, shown


def search_query(question: str, earlier: Sequence[ListMessage]) -> str:
    words = query_words(question)
    if len(words) < SHORT_QUESTION:
        before = [m.content for m in earlier if m.role == "user"][-1:]
        question = " ".join([question, *before])
    return question if query_words(question) else GENERAL_QUERY


async def look_in(
    session: AsyncSession,
    sources: Sources,
    scope: Scope,
    shown: set[tuple[str, str]],
    queries: Sequence[str],
    max_chars: int = QUESTION_CHARS,
) -> list[Excerpt]:
    """What each search brings up that is not among ``shown``, which it joins."""
    excerpts: list[Excerpt] = []
    room = max_chars // max(1, len(queries))
    for query in queries:
        for found in await find_passages(session, query, scope, max_chars=room):
            if any((found.paper_id, text) not in shown for text in found.sentences):
                shown.update((found.paper_id, text) for text in found.sentences)
                excerpts.append(sources.add(found))
    return excerpts


async def answered(
    session: AsyncSession,
    explainer: Explainer,
    context: FolderContext,
    ask: FolderRequest,
    look: Callable[[Sequence[str]], Awaitable[list[Excerpt]]],
    on_search: SearchWatcher,
) -> tuple[FolderDraft, list[str]]:
    """The answer, and what was looked for again before it: one AI call, or two when the first
    asks for other words. A reply without an answer is asked for once more, unless it says that
    the message is no question but asks to ``organize`` the folder."""
    await session.commit()  # hold no database connection while the answer is written
    looked_for: list[str] = []
    try:
        draft = await explainer.ask_folder(context, ask)
        looked_for = clean_lookups(draft.look_for)
        if looked_for:
            on_search(looked_for)
            more = [*await look(looked_for), *ask.excerpts]
            await session.commit()
            ask = replace(ask, excerpts=more, looked_for=looked_for)
            draft = await explainer.ask_folder(context, ask)
        if draft.organize:
            return draft, looked_for
        if not draft.answer.strip():
            draft = await explainer.ask_folder(context, replace(ask, must_answer=True))
        if not draft.answer.strip():
            raise AIProviderError("the AI wrote no answer. Try asking again")
    except AIRefusedError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    return draft, looked_for


async def _organize(
    session: AsyncSession,
    folder_id: str,
    question: str,
    explainer: Explainer,
    history_limit: int,
    on_step: StepWatcher,
) -> list[ListMessageOut]:
    """Propose how to organize the folder. Nothing changes until the reader applies it."""
    on_step("Working out what could go where")
    earlier = await _messages(session, folder_id)
    folder = await _folder(session, folder_id)
    try:
        answer, extra = await propose(
            session, explainer, folder, question, latest(earlier, history_limit)
        )
    except AIRefusedError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    session.expire_all()
    await _folder(session, folder_id)  # it may have been deleted meanwhile
    message = ListMessage(
        folder_id=folder_id, role="assistant", content=answer, quotes=[], papers=[], extra=extra
    )
    return await save_turn(session, {"folder_id": folder_id}, question, message)


async def _ask(
    session: AsyncSession,
    folder_id: str,
    payload: FolderAskIn,
    explainer: Explainer,
    history_limit: int,
    on_text: AnswerWatcher,
    on_search: SearchWatcher,
    on_step: StepWatcher,
) -> list[ListMessageOut]:
    async def organized() -> list[ListMessageOut]:
        return await _organize(
            session, folder_id, payload.question, explainer, history_limit, on_step
        )

    if payload.organize:
        return await organized()
    context, scope, sources, shown = await _opened(session, folder_id)
    if not sources.papers:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "there are no papers in this folder to ask about yet"
        )
    where: dict[str, str | None] = {"folder_id": folder_id}
    earlier = await _messages(session, folder_id)

    async def look(queries: Sequence[str]) -> list[Excerpt]:
        return await look_in(session, sources, scope, shown, queries)

    ask = FolderRequest(
        question=payload.question,
        level=payload.level,
        excerpts=await look([search_query(payload.question, earlier)]),
        conversation=conversation(latest(earlier, history_limit)),
        on_text=linking_watcher(on_text, sources),
    )
    draft, looked_for = await answered(session, explainer, context, ask, look, on_search)
    if draft.organize:
        return await organized()
    await sources.check(session, sources.cited_in(draft.answer))
    content, cited = sources.link(draft.answer)
    await _folder(session, folder_id)  # it may have been deleted meanwhile
    extra: dict[str, Any] = draft.credit() | ({"searched": looked_for} if looked_for else {})
    # A scan has no text to look in. The answer can't take it into account, so the reader is told.
    if unread := [paper.title for paper in context.papers if paper.opening is None]:
        extra["unread"] = unread
    answer = ListMessage(
        folder_id=folder_id,
        role="assistant",
        content=content,
        quotes=[c.saved() for c in cited],
        papers=[],
        extra=extra,
    )
    return await save_turn(session, where, payload.question, answer)


@router.get("/folders/{folder_id}/chat", response_model=list[ListMessageOut])
async def folder_chat(folder_id: str, session: SessionDep) -> list[ListMessageOut]:
    return await messages_out(session, await _messages(session, folder_id))


@router.post("/folders/{folder_id}/chat/stream", response_class=StreamingResponse, responses=NDJSON)
async def ask_folder(
    request: Request,
    folder_id: str,
    payload: FolderAskIn,
    explainer: ExplainerDep,
    answers: AnswersDep,
) -> StreamingResponse:
    """Ask about all the papers in a folder and in the folders inside it, sent as it is written (see
    ``AnswerEvent``). The papers and the reader's notes are searched first, which uses no AI, then
    there is one AI call, or two when the first asks for other words to be looked for. A reply
    without an answer is asked for once more. In the answer
    "cite:<n>" links to the nth of its quotes, and "paper:<id>" to a paper.

    Asked to organize the folder, it proposes changes instead (``extra.proposal``), with one more AI
    call. None is made before ``/changes/{message_id}/apply``."""

    async def work(
        on_text: AnswerWatcher, on_search: SearchWatcher, on_step: StepWatcher
    ) -> list[ListMessageOut]:
        async with request.app.state.session_factory() as session:
            return await _ask(
                session,
                folder_id,
                payload,
                explainer,
                request.app.state.settings.chat_history_limit,
                on_text,
                on_search,
                on_step,
            )

    return answers.respond(work)


@router.post("/folders/{folder_id}/keep-ready", status_code=status.HTTP_204_NO_CONTENT)
async def keep_folder_ready(
    folder_id: str, session: SessionDep, explainer: ExplainerDep
) -> Response:
    """As for a review."""

    await _folder(session, folder_id)

    async def load() -> Kept:
        return (await _opened(session, folder_id))[0]

    return await keep_list_ready(session, explainer, f"folder:{folder_id}", load)


@router.delete("/folders/{folder_id}/chat", status_code=status.HTTP_204_NO_CONTENT)
async def clear_folder_chat(folder_id: str, session: SessionDep) -> Response:
    await session.execute(delete(ListMessage).where(ListMessage.folder_id == folder_id))
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# Connect a passage


async def _related(
    session: AsyncSession, paper_id: str | None, text: str, scope: Scope
) -> tuple[list[Found], dict[str, Paper]]:
    """The passages of the papers there, but ``paper_id``, that share the most with the text."""
    found = await find_passages(
        session, text, scope, without=paper_id, max_chars=CONNECT_CHARS, only_close=True
    )
    papers = await session.scalars(select(Paper).where(Paper.id.in_({f.paper_id for f in found})))
    return found, {paper.id: paper for paper in papers}


def _passage(cited: Cited, papers: dict[str, Paper]) -> ConnectedPassage:
    paper = papers[cited.paper_id]
    return ConnectedPassage(
        paper_id=paper.id,
        title=paper.title,
        authors=list(paper.authors),
        year=paper.year,
        page_number=cited.page_number,
        page_end=cited.page_end,
        quote=cited.quote,
        kind=cited.kind,
        note=cited.note,
    )


@router.post("/papers/{paper_id}/connect/nearby", response_model=NearbyOut)
async def nearby(paper_id: str, payload: ConnectIn, session: SessionDep) -> NearbyOut:
    """Passages of the other papers that share the most with the selected text. Uses no AI."""
    await load_paper(session, paper_id)
    found, papers = await _related(session, paper_id, payload.text, Scope())
    others = await session.scalar(select(func.count(Paper.id)).where(Paper.id != paper_id))
    return NearbyOut(searched=others or 0, passages=await _best(session, found, papers))


@router.post("/sources/find", response_model=NearbyOut)
async def find_sources(payload: SourceSearchIn, session: SessionDep) -> NearbyOut:
    """Passages of the papers that share the most with a sentence the reader wrote, for them to
    cite. Their own notes are left out: those are no source. Uses no AI."""
    scope = Scope()
    if payload.folder_id:
        folders = list(await session.scalars(select(Folder)))
        scope = Scope(folder_ids=list(family(folders, payload.folder_id)))
    found, papers = await _related(session, None, payload.text, scope)
    found = [f for f in found if f.kind in (PassageKind.TEXT, PassageKind.HIGHLIGHT)]
    count = await session.scalar(select(func.count(Paper.id)).where(*scope.conditions()))
    return NearbyOut(searched=count or 0, passages=await _best(session, found, papers))


async def _best(
    session: AsyncSession, found: Sequence[Found], papers: dict[str, Paper]
) -> list[ConnectedPassage]:
    """The closest sentence of each passage, from no paper more than a few times."""
    sources = Sources([listed(paper) for paper in papers.values()])
    taken: dict[str, int] = {}
    best: list[int] = []
    for passage in found:
        if len(best) == MAX_NEARBY:
            break
        if taken.get(passage.paper_id, 0) < NEARBY_PER_PAPER:
            taken[passage.paper_id] = taken.get(passage.paper_id, 0) + 1
            best.append(sources.add(passage).first + passage.best)
    await sources.check(session, best)
    cited = [_passage(one, papers) for number in best if (one := sources.sentence(number))]
    # A sentence that a paper repeats, as in its abstract and its end, is found at the same place.
    return list({(p.paper_id, p.page_number, p.quote): p for p in cited}.values())


@router.post("/papers/{paper_id}/connect", response_model=list[ConnectionOut])
async def connect(
    paper_id: str, payload: ConnectIn, session: SessionDep, explainer: ExplainerDep
) -> list[ConnectionOut]:
    """Which passages of the other papers define, support, contradict or add to the selected text,
    each with a sentence on how. One AI call, or none when no other paper shares its words."""
    paper = await load_paper(session, paper_id)
    found, papers = await _related(session, paper_id, payload.text, Scope())
    # What the reader wrote on other papers is shown to them, but it is no evidence.
    found = [f for f in found if f.kind in (PassageKind.TEXT, PassageKind.HIGHLIGHT)]
    if not found:
        return []
    sources = Sources([listed(other) for other in papers.values()])
    request = ConnectRequest(
        level=payload.level,
        passage=payload.text,
        page_number=payload.page_number,
        title=paper.title,
        papers=[SourcePaper(p.title, p.authors, p.year) for p in sources.papers],
        excerpts=[sources.add(passage) for passage in found],
    )
    await session.commit()  # hold no database connection while the AI reads
    try:
        draft = await explainer.connect(paper_id, request)
    except AIRefusedError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    await sources.check(session, [c.sentence for c in draft.connections])
    chosen: dict[Cited, ConnectionOut] = {}
    for connection in draft.connections:
        cited = sources.sentence(connection.sentence)
        if cited and cited not in chosen:
            chosen[cited] = ConnectionOut(
                relation=connection.relation,
                note=connection.note.strip(),
                passage=_passage(cited, papers),
            )
    return list(chosen.values())[:MAX_CONNECTIONS]
