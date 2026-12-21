"""What to read: prerequisites for one paper, and a chat that sees the whole library.

Every paper the AI recommends goes through app.services.paper_check before the reader sees it,
so only papers with a real record (arXiv, OpenAlex or Semantic Scholar) are offered.
"""

from fastapi import APIRouter, HTTPException, Request, Response, status
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.base import (
    AIProviderError,
    AIRefusedError,
    LibraryChatRequest,
    LibraryContext,
    LibraryPaper,
    PrereqRequest,
)
from app.api.deps import (
    CheckerDep,
    ExplainerDep,
    MemoryDep,
    PrepDep,
    PrereqDep,
    SessionDep,
    load_paper,
)
from app.api.schemas import LibraryChatIn, LibraryMessageOut, PrereqIn
from app.core.config import Settings
from app.db.models import LibraryMessage, Paper
from app.services.chat_memory import ChatMemory, MemoryTurn, render
from app.services.paper_check import CheckedPaper, LibraryEntry, mark_owned
from app.services.paper_prep import PaperPrep, load_context
from app.services.prerequisites import Prerequisites

router = APIRouter(tags=["discover"])

# The library chat's memory file, next to the per-paper ones (paper ids are 32 hex digits).
LIBRARY_MEMORY_ID = "library"


async def _library(session: AsyncSession) -> list[LibraryEntry]:
    rows = await session.execute(
        select(Paper.id, Paper.title, Paper.doi, Paper.arxiv_id, Paper.authors, Paper.year)
    )
    return [LibraryEntry(r.id, r.title, r.doi, r.arxiv_id, r.authors or (), r.year) for r in rows]


# Prerequisites ------------------------------------------------------------------------------


@router.get("/papers/{paper_id}/prerequisites", response_model=Prerequisites | None)
async def get_prerequisites(
    paper_id: str, session: SessionDep, prereqs: PrereqDep
) -> Prerequisites | None:
    """The saved prerequisites, or null before they are first worked out."""
    await load_paper(session, paper_id)
    found = prereqs.read(paper_id)
    if found is None:
        return None
    papers = mark_owned(found.papers, await _library(session))
    return found.model_copy(update={"papers": papers})


@router.post("/papers/{paper_id}/prerequisites", response_model=Prerequisites)
async def find_prerequisites(
    paper_id: str,
    payload: PrereqIn,
    session: SessionDep,
    explainer: ExplainerDep,
    checker: CheckerDep,
    prereqs: PrereqDep,
    prep: PrepDep,
) -> Prerequisites:
    """Work out what to know and read before this paper (one AI call), and save it."""
    await load_paper(session, paper_id)
    prep.start(paper_id)
    context = await load_context(session, paper_id, prep.digest(paper_id))
    if not any(text.strip() for _, text in context.pages):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "this PDF has no text layer (it may be a scan), so its prerequisites can't be found",
        )
    try:
        draft = await explainer.prerequisites(context, PrereqRequest(level=payload.level))
    except AIRefusedError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    entries = await _library(session)
    library = [e for e in entries if e.paper_id != paper_id]
    checked = await checker.check(draft.papers, library)
    # A paper is never its own prerequisite.
    itself = [e for e in entries if e.paper_id == paper_id]
    checked.papers = [p for p in checked.papers if not mark_owned([p], itself)[0].library_paper_id]
    found = Prerequisites(
        level=payload.level,
        overview=draft.overview,
        concepts=draft.concepts,
        papers=checked.papers,
        not_found=checked.not_found,
        unchecked=checked.unchecked,
    )
    prereqs.write(paper_id, found)
    return found


# Library chat -------------------------------------------------------------------------------


def _out(message: LibraryMessage, library: list[LibraryEntry]) -> LibraryMessageOut:
    papers = [CheckedPaper.model_validate(p) for p in message.papers or []]
    return LibraryMessageOut(
        id=message.id,
        role=message.role,
        content=message.content,
        papers=mark_owned(papers, library),
        extra=message.extra or {},
        created_at=message.created_at,
    )


async def _messages(session: AsyncSession) -> list[LibraryMessage]:
    query = select(LibraryMessage).order_by(LibraryMessage.created_at, LibraryMessage.role.desc())
    return list((await session.scalars(query)).all())


def _turn(message: LibraryMessage) -> MemoryTurn:
    content = message.content
    if message.papers:
        listed = "\n".join(
            f"{i}. {p.get('title')} ({p.get('year') or 'n.d.'})"
            for i, p in enumerate(message.papers, 1)
        )
        content = f"{content.rstrip()}\n\nRecommended reading, in order:\n\n{listed}"
    return MemoryTurn(role=message.role, kind="chat", content=content)


def _write_memory(memory: ChatMemory, messages: list[LibraryMessage]) -> str:
    return memory.write(LIBRARY_MEMORY_ID, "Your library", [_turn(m) for m in messages])


async def _library_context(session: AsyncSession, prep: PaperPrep) -> LibraryContext:
    papers = (await session.scalars(select(Paper).order_by(Paper.created_at))).all()
    return LibraryContext(
        [
            LibraryPaper(
                paper_id=p.id,
                title=p.title,
                authors=list(p.authors),
                year=p.year,
                abstract=p.abstract or "",
                summary=p.summary,
                notes=prep.digest(p.id),
            )
            for p in papers
        ]
    )


@router.get("/library/chat", response_model=list[LibraryMessageOut])
async def library_chat_history(session: SessionDep) -> list[LibraryMessageOut]:
    library = await _library(session)
    return [_out(m, library) for m in await _messages(session)]


@router.post("/library/chat", response_model=list[LibraryMessageOut])
async def library_chat(
    request: Request,
    payload: LibraryChatIn,
    session: SessionDep,
    explainer: ExplainerDep,
    checker: CheckerDep,
    memory: MemoryDep,
    prep: PrepDep,
) -> list[LibraryMessageOut]:
    settings: Settings = request.app.state.settings
    earlier = await _messages(session)
    recent = earlier[-settings.chat_history_limit :]
    notes = memory.notes(LIBRARY_MEMORY_ID)
    remembered = (
        render(
            "Your library", notes, [_turn(m) for m in recent], omitted=len(earlier) - len(recent)
        )
        if recent or notes
        else ""
    )
    try:
        draft = await explainer.library_chat(
            await _library_context(session, prep),
            LibraryChatRequest(question=payload.question, level=payload.level, memory=remembered),
        )
    except AIRefusedError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    library = await _library(session)
    checked = await checker.check(draft.papers, library)
    question = LibraryMessage(role="user", content=payload.question, papers=[], extra={})
    answer = LibraryMessage(
        role="assistant",
        content=draft.answer,
        papers=[p.model_dump() for p in checked.papers],
        extra={
            "not_found": checked.not_found,
            "unchecked": checked.unchecked,
            "level": payload.level.value,
        },
    )
    session.add(question)
    await session.flush()
    session.add(answer)
    await session.commit()
    _write_memory(memory, [*earlier, question, answer])
    return [_out(question, library), _out(answer, library)]


@router.delete("/library/chat", status_code=status.HTTP_204_NO_CONTENT)
async def clear_library_chat(session: SessionDep, memory: MemoryDep) -> Response:
    await session.execute(delete(LibraryMessage))
    await session.commit()
    _write_memory(memory, [])
    return Response(status_code=status.HTTP_204_NO_CONTENT)
