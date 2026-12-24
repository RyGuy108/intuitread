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
    Level,
    LibraryChatRequest,
    LibraryContext,
    LibraryPaper,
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
from app.api.routes.ai import require_text, write_for_reader
from app.api.schemas import LibraryChatIn, LibraryMessageOut, PrereqIn
from app.core.config import Settings
from app.db.models import LibraryMessage, Paper
from app.services.chat_memory import ChatMemory, MemoryTurn, render
from app.services.paper_check import CheckedPaper, LibraryEntry, mark_owned
from app.services.paper_extras import GUIDE, library_entries
from app.services.paper_prep import PaperPrep
from app.services.prerequisites import Prerequisites

router = APIRouter(tags=["discover"])

# The library chat's memory file, next to the per-paper ones (paper ids are 32 hex digits).
LIBRARY_MEMORY_ID = "library"


# Prerequisites ------------------------------------------------------------------------------


@router.get("/papers/{paper_id}/prerequisites", response_model=Prerequisites | None)
async def get_prerequisites(
    paper_id: str,
    session: SessionDep,
    prereqs: PrereqDep,
    prep: PrepDep,
    wait: bool = False,
    level: Level = Level.UNDERGRAD,
) -> Prerequisites | None:
    """The saved prerequisites, or null before they are first worked out. With ``wait``, a guide
    being written in the background is waited for."""
    await load_paper(session, paper_id)
    if wait and prereqs.read(paper_id) is None:
        await session.commit()  # hold no database connection while waiting
        await prep.await_extra(paper_id, GUIDE, level)
    found = prereqs.read(paper_id)
    if found is None:
        return None
    papers = mark_owned(found.papers, await library_entries(session))
    return found.model_copy(update={"papers": papers})


@router.post("/papers/{paper_id}/prerequisites", response_model=Prerequisites)
async def find_prerequisites(
    paper_id: str,
    payload: PrereqIn,
    session: SessionDep,
    prereqs: PrereqDep,
    prep: PrepDep,
) -> Prerequisites | None:
    """Work out what to know and read before this paper (one AI call), and save it."""
    await require_text(session, paper_id, "given a guide")
    await write_for_reader(prep, paper_id, GUIDE, payload.level)
    return prereqs.read(paper_id)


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
    library = await library_entries(session)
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
    library = await library_entries(session)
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
