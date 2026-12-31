"""Ask about the papers in one literature review or one reading map."""

import logging
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field, replace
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
    Kept,
    ListChatDraft,
    ListChatRequest,
    ListContext,
    ListedPaper,
)
from app.api.answer_stream import SearchWatcher, StepWatcher
from app.api.deps import (
    AnswersDep,
    CheckerDep,
    ExplainerDep,
    ListSearchDep,
    OrganizerDep,
    PrepDep,
    SessionDep,
)
from app.api.schemas import ListChatIn, ListMessageOut
from app.core.config import Settings
from app.db.models import ListMessage, LiteratureReview, Paper, PaperPage, ReadingMap, ReviewPaper
from app.domain.paper import PaperMetadata
from app.services.cross_paper import latest
from app.services.list_chat import (
    Found,
    check_quotes,
    clean_searches,
    conversation,
    link_papers,
    linking_watcher,
    look_further,
    split_suggestions,
)
from app.services.literature_review import RELATED
from app.services.literature_search import LiteratureSearch, Years
from app.services.organizer import Here, Organized, Organizer, Outside, chat_so_far, suggested
from app.services.paper_check import (
    CheckedPaper,
    LibraryEntry,
    PaperChecker,
    from_record,
    import_link,
    mark_owned,
    record_url,
)
from app.services.paper_extras import library_entries
from app.services.paper_prep import PaperPrep

logger = logging.getLogger(__name__)

router = APIRouter(tags=["list chat"])

NDJSON: dict[int | str, dict[str, Any]] = {200: {"content": {"application/x-ndjson": {}}}}


@dataclass(frozen=True)
class AskedList:
    """The review or map a question is about."""

    context: ListContext
    # What the reader has done with the papers so far. It changes often, so it is sent with the
    # question and not in the cached list.
    state: str
    review_id: str | None = None
    map_id: str | None = None
    # The listed papers' identifiers, to leave them out of suggestions from elsewhere.
    entries: list[LibraryEntry] = field(default_factory=list)
    # For changes to the library: where the reader is, and the papers that can be added to it.
    here: Here = field(default_factory=Here)
    outside: list[Outside] = field(default_factory=list)
    # The years a review is limited to. They limit the searches run for a question too.
    years: Years = (None, None)


ListLoader = Callable[[AsyncSession], Awaitable[AskedList]]


def _numbers(papers: Sequence[object], wanted: Callable[[int], bool]) -> str:
    return ", ".join(f"P{n + 1}" for n in range(len(papers)) if wanted(n))


async def load_review(session: AsyncSession, review_id: str) -> AskedList:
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
    if review.year_from or review.year_to:
        about.append(f"Years: {review.year_from or 'any'} to {review.year_to or 'now'}")
    about += [f"Theme {t.get('name')}: {t.get('summary')}" for t in review.themes]
    kept = _numbers(rows, lambda n: rows[n].decision == "keep")
    skipped = _numbers(rows, lambda n: rows[n].decision == "skip")
    return AskedList(
        ListContext("review", "\n".join(about), listed, f"review:{review_id}"),
        state=f"Kept by the reader: {kept or 'none yet'}. Skipped: {skipped or 'none yet'}.",
        review_id=review_id,
        entries=[
            LibraryEntry(row.id, r.title, r.doi, r.arxiv_id, r.authors, r.year)
            for row, r in zip(rows, records, strict=True)
        ],
        here=Here(review=review.question),
        outside=[
            Outside(
                CheckedPaper(
                    title=record.title,
                    authors=list(record.authors),
                    year=record.year,
                    arxiv_id=record.arxiv_id,
                    doi=record.doi,
                    url=record_url(record),
                    source=min(row.sources, default="search"),
                    link=import_link(record),
                    retracted=record.retracted,
                ),
                review_paper_id=row.id,
                facts=[
                    f"result of the review, rated {row.score}/10"
                    if row.score is not None
                    else "result of the review, not rated",
                    f"theme: {row.theme}" if row.theme else "",
                    {"keep": "kept by the reader", "skip": "skipped"}.get(row.decision or "", ""),
                ],
            )
            for row, record in zip(rows, records, strict=True)
        ],
        years=(review.year_from, review.year_to),
    )


async def load_map(session: AsyncSession, prep: PaperPrep, map_id: str) -> AskedList:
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
    return AskedList(
        ListContext("map", f"Topic: {reading_map.topic}", listed, f"map:{map_id}"),
        state=f"Read so far: {read or 'none'}. In progress: {started or 'none'}.",
        map_id=map_id,
        entries=[
            LibraryEntry(p.id, p.title, p.doi, p.arxiv_id, list(p.authors), p.year)
            for p, _ in papers
        ],
        here=Here(map_id=map_id),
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


async def messages_out(
    session: AsyncSession, messages: Sequence[ListMessage]
) -> list[ListMessageOut]:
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


async def keep_list_ready(
    session: AsyncSession,
    explainer: Explainer,
    saved_as: str,
    load: Callable[[], Awaitable[Kept]],
) -> Response:
    async def loaded() -> Kept:
        kept = await load()
        await session.commit()  # hold no database connection while waiting for the AI
        return kept

    try:
        await explainer.keep_ready(saved_as, loaded)
    except AIProviderError as error:
        # Nothing the reader needs to hear about: the next question loads the papers again.
        logger.warning("ai.keep_ready_failed", extra={"saved_as": saved_as, "reason": str(error)})
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def not_listed(papers: Sequence[CheckedPaper], asked: AskedList) -> list[CheckedPaper]:
    return [p for p in papers if not mark_owned([p], asked.entries)[0].library_paper_id]


async def save_turn(
    session: AsyncSession, where: dict[str, str | None], asked: str, answer: ListMessage
) -> list[ListMessageOut]:
    question = ListMessage(**where, role="user", content=asked, quotes=[], papers=[], extra={})
    session.add(question)
    await session.flush()
    session.add(answer)
    await session.commit()
    return await messages_out(session, [question, answer])


def organized_answer(where: dict[str, str | None], organized: Organized) -> ListMessage:
    """The message that says what was changed in the library."""
    return ListMessage(
        **where,
        role="assistant",
        content=organized.answer,
        quotes=[],
        papers=[p.model_dump() for p in organized.papers],
        extra=organized.extra,
    )


async def _ask(
    session: AsyncSession,
    load: ListLoader,
    payload: ListChatIn,
    explainer: Explainer,
    checker: PaperChecker,
    search: LiteratureSearch,
    organizer: Organizer,
    history_limit: int,
    on_text: AnswerWatcher,
    on_search: SearchWatcher,
    on_step: StepWatcher,
) -> list[ListMessageOut]:
    asked = await load(session)
    listed = asked.context.papers
    where = {"review_id": asked.review_id, "map_id": asked.map_id}
    earlier = await _messages(session, review_id=asked.review_id, map_id=asked.map_id)
    library = await library_entries(session)
    await session.commit()  # hold no database connection while the answer is written
    ask = ListChatRequest(
        question=payload.question,
        level=payload.level,
        state=asked.state,
        conversation=conversation(latest(earlier, history_limit), listed),
        on_text=linking_watcher(on_text, listed),
    )
    found: Found | None = None
    try:
        # With nothing in the list to ask about, the reader can only want something put there.
        draft = (
            await explainer.list_chat(asked.context, ask)
            if listed
            else ListChatDraft(organize=True)
        )
        if draft.organize:
            recent = earlier[-history_limit:]
            organized = await organizer.run(
                session,
                payload.question,
                asked.here,
                conversation=chat_so_far(recent),
                outside=[*asked.outside, *suggested(recent)],
                years=asked.years,
                on_step=on_step,
                on_search=on_search,
            )
            await load(session)  # it may have been deleted meanwhile
            return await save_turn(
                session, where, payload.question, organized_answer(where, organized)
            )
        if any(query.strip() for query in draft.searches):
            # The list can't settle it: look further, then have it answered from what is there.
            queries = clean_searches(draft.searches)
            on_search(queries)
            found = await look_further(search, queries, asked.years, asked.entries)
            ask = replace(
                ask,
                found=found.for_model(),
                on_text=linking_watcher(on_text, listed, found.candidates),
            )
            draft = await explainer.list_chat(asked.context, ask)
        if not draft.answer.strip():
            draft = await explainer.list_chat(asked.context, replace(ask, must_answer=True))
        if not draft.answer.strip():
            raise AIProviderError("the AI wrote no answer. Try asking again")
    except AIRefusedError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    offered, others = split_suggestions(draft.answer, draft.papers, found)
    checked = await checker.check(others, library)
    # A paper that is already listed is no suggestion.
    fresh = [from_record(c.record, min(c.sources), why, library) for c, why in offered]
    fresh += not_listed(checked.papers, asked)
    await load(session)  # it may have been deleted meanwhile
    answer = ListMessage(
        **where,
        role="assistant",
        content=link_papers(draft.answer, listed, found.candidates if found else ()),
        quotes=check_quotes(listed, draft.quotes),
        papers=[p.model_dump() for p in fresh],
        extra={"not_found": checked.not_found, "unchecked": checked.unchecked}
        | ({"searched": found.queries, "search_failed": found.failed} if found else {}),
    )
    return await save_turn(session, where, payload.question, answer)


def _respond(
    request: Request,
    load: ListLoader,
    payload: ListChatIn,
    explainer: Explainer,
    checker: PaperChecker,
    search: LiteratureSearch,
    organizer: Organizer,
    answers: AnswersDep,
) -> StreamingResponse:
    settings: Settings = request.app.state.settings

    async def work(
        on_text: AnswerWatcher, on_search: SearchWatcher, on_step: StepWatcher
    ) -> list[ListMessageOut]:
        async with request.app.state.session_factory() as session:
            return await _ask(
                session,
                load,
                payload,
                explainer,
                checker,
                search,
                organizer,
                settings.chat_history_limit,
                on_text,
                on_search,
                on_step,
            )

    return answers.respond(work)


@router.get("/reviews/{review_id}/chat", response_model=list[ListMessageOut])
async def review_chat(review_id: str, session: SessionDep) -> list[ListMessageOut]:
    return await messages_out(session, await _messages(session, review_id=review_id))


@router.post("/reviews/{review_id}/chat/stream", response_class=StreamingResponse, responses=NDJSON)
async def ask_review(
    request: Request,
    review_id: str,
    payload: ListChatIn,
    explainer: ExplainerDep,
    checker: CheckerDep,
    search: ListSearchDep,
    organizer: OrganizerDep,
    answers: AnswersDep,
) -> StreamingResponse:
    """Ask about a finished review's papers, sent as it is written (see ``AnswerEvent``). One AI
    call, or two with a search of the paper databases in between when the list can't settle the
    question. Listed papers in the answer are links to ``paper:<review paper id>``."""
    return _respond(
        request,
        lambda s: load_review(s, review_id),
        payload,
        explainer,
        checker,
        search,
        organizer,
        answers,
    )


@router.post("/reviews/{review_id}/keep-ready", status_code=status.HTTP_204_NO_CONTENT)
async def keep_review_ready(
    review_id: str, session: SessionDep, explainer: ExplainerDep
) -> Response:
    """The chat is still open. Claude forgets the papers five minutes after their last use, and
    loading them again costs about 25 times what keeping them does."""

    if await session.get(LiteratureReview, review_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "review not found")

    async def load() -> Kept:
        return (await load_review(session, review_id)).context

    return await keep_list_ready(session, explainer, f"review:{review_id}", load)


@router.delete("/reviews/{review_id}/chat", status_code=status.HTTP_204_NO_CONTENT)
async def clear_review_chat(review_id: str, session: SessionDep) -> Response:
    await session.execute(delete(ListMessage).where(ListMessage.review_id == review_id))
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/reading-maps/{map_id}/chat", response_model=list[ListMessageOut])
async def map_chat(map_id: str, session: SessionDep) -> list[ListMessageOut]:
    return await messages_out(session, await _messages(session, map_id=map_id))


@router.post(
    "/reading-maps/{map_id}/chat/stream", response_class=StreamingResponse, responses=NDJSON
)
async def ask_map(
    request: Request,
    map_id: str,
    payload: ListChatIn,
    explainer: ExplainerDep,
    checker: CheckerDep,
    search: ListSearchDep,
    organizer: OrganizerDep,
    prep: PrepDep,
    answers: AnswersDep,
) -> StreamingResponse:
    """Ask about a saved map's papers, as for a review. Listed papers in the answer are links to
    ``paper:<library paper id>``."""
    return _respond(
        request,
        lambda s: load_map(s, prep, map_id),
        payload,
        explainer,
        checker,
        search,
        organizer,
        answers,
    )


@router.post("/reading-maps/{map_id}/keep-ready", status_code=status.HTTP_204_NO_CONTENT)
async def keep_map_ready(
    map_id: str, session: SessionDep, explainer: ExplainerDep, prep: PrepDep
) -> Response:
    """As for a review."""

    if await session.get(ReadingMap, map_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "reading map not found")

    async def load() -> Kept:
        return (await load_map(session, prep, map_id)).context

    return await keep_list_ready(session, explainer, f"map:{map_id}", load)


@router.delete("/reading-maps/{map_id}/chat", status_code=status.HTTP_204_NO_CONTENT)
async def clear_map_chat(map_id: str, session: SessionDep) -> Response:
    await session.execute(delete(ListMessage).where(ListMessage.map_id == map_id))
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
