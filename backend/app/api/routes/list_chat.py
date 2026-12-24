"""Ask about the papers in one literature review or one reading map."""

from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response, status
from fastapi.responses import StreamingResponse
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.base import (
    AIProviderError,
    AIRefusedError,
    AnswerWatcher,
    Explainer,
    ListChatRequest,
    ListContext,
    ListedPaper,
)
from app.api.deps import AnswersDep, CheckerDep, ExplainerDep, PrepDep, SessionDep
from app.api.schemas import ListChatIn, ListMessageOut
from app.core.config import Settings
from app.db.models import ListMessage, LiteratureReview, Paper, PaperPage, ReadingMap, ReviewPaper
from app.domain.paper import PaperMetadata
from app.services.list_chat import check_quotes, conversation, link_papers, linking_watcher
from app.services.literature_review import RELATED
from app.services.paper_check import CheckedPaper, LibraryEntry, PaperChecker, mark_owned
from app.services.paper_extras import library_entries
from app.services.paper_prep import PaperPrep

router = APIRouter(tags=["list chat"])

NDJSON: dict[int | str, dict[str, Any]] = {200: {"content": {"application/x-ndjson": {}}}}


@dataclass(frozen=True)
class _List:
    """The review or map a question is about."""

    context: ListContext
    # What the reader has done with the papers so far. It changes often, so it is sent with the
    # question and not in the cached list.
    state: str
    review_id: str | None = None
    map_id: str | None = None
    # The listed papers' identifiers, to leave them out of suggestions from elsewhere.
    entries: list[LibraryEntry] = field(default_factory=list)


ListLoader = Callable[[AsyncSession], Awaitable[_List]]


def _numbers(papers: Sequence[object], wanted: Callable[[int], bool]) -> str:
    return ", ".join(f"P{n + 1}" for n in range(len(papers)) if wanted(n))


async def _load_review(session: AsyncSession, review_id: str) -> _List:
    review = await session.get(LiteratureReview, review_id)
    if review is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "review not found")
    if review.status != "done":
        raise HTTPException(status.HTTP_409_CONFLICT, "the search has not finished yet")
    rows = (
        await session.scalars(
            select(ReviewPaper)
            .where(ReviewPaper.review_id == review_id)
            .order_by(
                ReviewPaper.score.desc().nulls_last(),
                ReviewPaper.search_score.desc(),
                ReviewPaper.id,
            )
        )
    ).all()
    records = [PaperMetadata.model_validate(row.record) for row in rows]
    listed = [
        ListedPaper(
            paper_id=row.id,
            title=record.title,
            authors=list(record.authors),
            year=record.year,
            venue=record.venue or "",
            text=record.abstract or "",
            facts=[
                "not rated" if row.score is None else f"rated {row.score}/10: {row.reason}",
                "" if row.checked else "that rating is only a quick first one",
                f"theme: {row.theme}" if row.theme else "",
                f"cited by {record.citation_count}" if record.citation_count else "",
                "RETRACTED by the journal" if record.retracted else "",
            ],
            # Papers that were screened out are named, so the reader can ask why, but not in full.
            brief=(row.score or 0) < RELATED,
        )
        for row, record in zip(rows, records, strict=True)
    ]
    about = [f"Research question: {review.question}"]
    if review.criteria:
        about.append("Papers were rated against: " + "; ".join(review.criteria))
    if review.queries:
        about.append("Searches run: " + "; ".join(review.queries))
    about += [f"Theme {t.get('name')}: {t.get('summary')}" for t in review.themes]
    kept = _numbers(rows, lambda n: rows[n].decision == "keep")
    skipped = _numbers(rows, lambda n: rows[n].decision == "skip")
    return _List(
        ListContext(kind="review", about="\n".join(about), papers=listed),
        state=f"Kept by the reader: {kept or 'none yet'}. Skipped: {skipped or 'none yet'}.",
        review_id=review_id,
        entries=[
            LibraryEntry(row.id, r.title, r.doi, r.arxiv_id, r.authors, r.year)
            for row, r in zip(rows, records, strict=True)
        ],
    )


async def _load_map(session: AsyncSession, prep: PaperPrep, map_id: str) -> _List:
    reading_map = await session.get(ReadingMap, map_id)
    if reading_map is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "reading map not found")
    ids = [item["paper_id"] for item in reading_map.items]
    found = {p.id: p for p in await session.scalars(select(Paper).where(Paper.id.in_(ids)))}
    papers = [
        (found[i["paper_id"]], str(i.get("reason", "")))
        for i in reading_map.items
        if i["paper_id"] in found
    ]
    without = [p.id for p, _ in papers if not p.abstract]
    first_pages = {
        page.paper_id: page.text
        for page in await session.scalars(
            select(PaperPage).where(PaperPage.paper_id.in_(without), PaperPage.page_number == 1)
        )
    }
    listed = [
        ListedPaper(
            paper_id=p.id,
            title=p.title,
            authors=list(p.authors),
            year=p.year,
            venue=p.venue or "",
            text=p.abstract or first_pages.get(p.id, ""),
            facts=[f"why it is on the map: {reason}" if reason else "", f"{p.page_count} pages"],
            summary=p.summary,
            notes=prep.digest(p.id),
        )
        for p, reason in papers
    ]
    read = _numbers(papers, lambda n: papers[n][0].reading_status == "read")
    started = _numbers(papers, lambda n: papers[n][0].reading_status == "in_progress")
    return _List(
        ListContext(kind="map", about=f"Topic: {reading_map.topic}", papers=listed),
        state=f"Read so far: {read or 'none'}. In progress: {started or 'none'}.",
        map_id=map_id,
        entries=[
            LibraryEntry(p.id, p.title, p.doi, p.arxiv_id, list(p.authors), p.year)
            for p, _ in papers
        ],
    )


async def _messages(
    session: AsyncSession, *, review_id: str | None = None, map_id: str | None = None
) -> list[ListMessage]:
    query = select(ListMessage).order_by(ListMessage.created_at, ListMessage.role.desc())
    query = (
        query.where(ListMessage.review_id == review_id)
        if review_id
        else query.where(ListMessage.map_id == map_id)
    )
    return list((await session.scalars(query)).all())


async def _out(session: AsyncSession, messages: Sequence[ListMessage]) -> list[ListMessageOut]:
    library = await library_entries(session)
    return [
        ListMessageOut(
            id=m.id,
            role=m.role,
            content=m.content,
            quotes=m.quotes,
            papers=mark_owned([CheckedPaper.model_validate(p) for p in m.papers], library),
            extra=m.extra,
            created_at=m.created_at,
        )
        for m in messages
    ]


async def _ask(
    session: AsyncSession,
    load: ListLoader,
    payload: ListChatIn,
    explainer: Explainer,
    checker: PaperChecker,
    history_limit: int,
    on_text: AnswerWatcher,
) -> list[ListMessageOut]:
    asked = await load(session)
    listed = asked.context.papers
    if not listed:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "there are no papers here")
    earlier = await _messages(session, review_id=asked.review_id, map_id=asked.map_id)
    library = await library_entries(session)
    await session.commit()  # hold no database connection while the answer is written
    try:
        draft = await explainer.list_chat(
            asked.context,
            ListChatRequest(
                question=payload.question,
                level=payload.level,
                state=asked.state,
                conversation=conversation(earlier[-history_limit:], listed),
                on_text=linking_watcher(on_text, listed),
            ),
        )
    except AIRefusedError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    checked = await checker.check(draft.papers, library)
    # A paper that is already listed is no suggestion.
    fresh = [p for p in checked.papers if not mark_owned([p], asked.entries)[0].library_paper_id]
    await load(session)  # it may have been deleted meanwhile
    where = {"review_id": asked.review_id, "map_id": asked.map_id}
    question = ListMessage(
        **where, role="user", content=payload.question, quotes=[], papers=[], extra={}
    )
    answer = ListMessage(
        **where,
        role="assistant",
        content=link_papers(draft.answer, listed),
        quotes=check_quotes(listed, draft.quotes),
        papers=[p.model_dump() for p in fresh],
        extra={"not_found": checked.not_found, "unchecked": checked.unchecked},
    )
    session.add(question)
    await session.flush()
    session.add(answer)
    await session.commit()
    return await _out(session, [question, answer])


def _respond(
    request: Request,
    load: ListLoader,
    payload: ListChatIn,
    explainer: Explainer,
    checker: PaperChecker,
    answers: AnswersDep,
) -> StreamingResponse:
    settings: Settings = request.app.state.settings

    async def work(on_text: AnswerWatcher) -> list[ListMessageOut]:
        async with request.app.state.session_factory() as session:
            return await _ask(
                session, load, payload, explainer, checker, settings.chat_history_limit, on_text
            )

    return answers.respond(work)


@router.get("/reviews/{review_id}/chat", response_model=list[ListMessageOut])
async def review_chat(review_id: str, session: SessionDep) -> list[ListMessageOut]:
    return await _out(session, await _messages(session, review_id=review_id))


@router.post("/reviews/{review_id}/chat/stream", response_class=StreamingResponse, responses=NDJSON)
async def ask_review(
    request: Request,
    review_id: str,
    payload: ListChatIn,
    explainer: ExplainerDep,
    checker: CheckerDep,
    answers: AnswersDep,
) -> StreamingResponse:
    """Ask about a finished review's papers (one AI call), sent as it is written (see
    ``AnswerEvent``). Papers in the answer are links to ``paper:<review paper id>``."""
    return _respond(
        request, lambda s: _load_review(s, review_id), payload, explainer, checker, answers
    )


@router.delete("/reviews/{review_id}/chat", status_code=status.HTTP_204_NO_CONTENT)
async def clear_review_chat(review_id: str, session: SessionDep) -> Response:
    await session.execute(delete(ListMessage).where(ListMessage.review_id == review_id))
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/reading-maps/{map_id}/chat", response_model=list[ListMessageOut])
async def map_chat(map_id: str, session: SessionDep) -> list[ListMessageOut]:
    return await _out(session, await _messages(session, map_id=map_id))


@router.post(
    "/reading-maps/{map_id}/chat/stream", response_class=StreamingResponse, responses=NDJSON
)
async def ask_map(
    request: Request,
    map_id: str,
    payload: ListChatIn,
    explainer: ExplainerDep,
    checker: CheckerDep,
    prep: PrepDep,
    answers: AnswersDep,
) -> StreamingResponse:
    """Ask about a saved map's papers (one AI call), as for a review. Papers in the answer are
    links to ``paper:<library paper id>``."""
    return _respond(
        request, lambda s: _load_map(s, prep, map_id), payload, explainer, checker, answers
    )


@router.delete("/reading-maps/{map_id}/chat", status_code=status.HTTP_204_NO_CONTENT)
async def clear_map_chat(map_id: str, session: SessionDep) -> Response:
    await session.execute(delete(ListMessage).where(ListMessage.map_id == map_id))
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
