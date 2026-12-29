"""Work done by the reader's own assistant, such as Claude over the MCP server in mcp-server/.

The assistant reads and writes on the reader's own plan and hands the result in here, where it is
checked and saved like the work of IntuitRead's own AI and shows in the same places. Nothing here
calls an AI: no route may depend on the explainer or start a paper's reading notes.

Unlike the app's own AI, an assistant can correct itself. Work with a quote that is not in the
paper is refused, naming the quote, rather than saved without it.
"""

import re
from collections.abc import Sequence
from typing import Any

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.base import (
    NEW_TO_THE_FIELD,
    ChatDraft,
    ExplainDraft,
    PaperContext,
    PrereqDraft,
    ResearchTopic,
    SummaryPoint,
    SummarySection,
    TakeVerdict,
    Target,
)
from app.api.deps import (
    AssistedReviewsDep,
    CheckerDep,
    ComparisonDep,
    GuideDep,
    MapFinderDep,
    MemoryDep,
    PrepDep,
    SessionDep,
    SummaryDep,
    load_paper,
)
from app.api.routes.ai import require_text, save_answer, save_explanation, save_find
from app.api.routes.library_search import with_subfolders
from app.api.routes.list_chat import AskedList, load_map, load_review, not_listed, save_turn
from app.api.schemas import (
    AssistantAnswerIn,
    AssistantCandidatesIn,
    AssistantComparisonIn,
    AssistantExplanationIn,
    AssistantFindIn,
    AssistantFolderAnswerIn,
    AssistantGuideIn,
    AssistantListAnswerIn,
    AssistantRatingsIn,
    AssistantReviewIn,
    AssistantSummaryIn,
    AssistantThemesIn,
    ChatIn,
    ChatMessageOut,
    ExplainIn,
    ListMessageOut,
    MapCandidateOut,
    MapCandidatesOut,
)
from app.db.models import ChatMessage, Folder, ListMessage, LiteratureReview, Paper
from app.services.assisted_review import ReviewWork, WrongStepError
from app.services.cross_paper import Sources, listed
from app.services.evidence_validator import ValidatedQuotes, validate_quotes
from app.services.library_search import Scope
from app.services.list_chat import check_quotes
from app.services.literature_review import NoPapersError, clean_queries
from app.services.literature_search import SearchUnavailableError
from app.services.paper_check import PaperChecker, import_link, library_owner
from app.services.paper_extras import library_entries
from app.services.paper_prep import load_context
from app.services.passages import Found
from app.services.prerequisites import Prerequisites
from app.services.reading_map import NoResultsError
from app.services.research_topic import load_topic
from app.services.structured_summary import StructuredSummary, cite_points
from app.services.take_comparison import TakeChecker, TakeComparison

router = APIRouter(prefix="/own-assistant", tags=["own assistant"])

# Saved with a chat message, so the reader can tell whose answer it is.
MARK: dict[str, Any] = {"by_assistant": True}
MAP_ABSTRACT_CHARS = 500
# The MCP server runs from the same checkout as the app, but keeps running through an update.
RESTART = "If your tool has no such field, ask the reader to quit and reopen Claude."

_PAPER_LINK = re.compile(r"\[([^\]]*)\]\(paper:([^)\s]*)\)")
_CITE_LINK = re.compile(r"\]\(cite:")
_NUMBERED = re.compile(r"\[([EP])\s*(\d+)")


def _refuse(why: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"Nothing was saved. {why}")


def _not_in_paper(quotes: Sequence[str]) -> HTTPException:
    shown = "; ".join(f"“{quote[:80]}”" for quote in quotes[:3])
    return _refuse(
        f"These quotes are not in the paper word for word: {shown}. Copy each from the paper's "
        "text, at least a few words long, or leave it out."
    )


async def _read(session: AsyncSession, paper_id: str, verb: str) -> PaperContext:
    await require_text(session, paper_id, verb)
    return await load_context(session, paper_id)


def _checked(paper: PaperContext, quotes: Sequence[str]) -> ValidatedQuotes:
    checked = validate_quotes(paper.pages, quotes)
    if checked.rejected:
        raise _not_in_paper(checked.rejected)
    return checked


async def _topic(
    session: AsyncSession, paper_id: str, points: Sequence[SummaryPoint]
) -> ResearchTopic | None:
    """The reader's topic, which points on a topic have to be about."""
    topic = await load_topic(session, await load_paper(session, paper_id))
    if topic is None and any(p.section is SummarySection.TOPIC for p in points):
        raise _refuse("The reader has set no topic for this paper, so leave out points on one.")
    return topic


# One paper ----------------------------------------------------------------------------------


@router.post("/papers/{paper_id}/summary", response_model=StructuredSummary)
async def write_summary(
    paper_id: str, payload: AssistantSummaryIn, session: SessionDep, summaries: SummaryDep
) -> StructuredSummary:
    """Save the structured summary on the Overview tab, in place of any that is there."""
    paper = await _read(session, paper_id, "summarized")
    for point in payload.points:
        _checked(paper, point.quotes)
    if not payload.terms and payload.level in NEW_TO_THE_FIELD:
        raise _refuse(
            "At this level a summary must come with `terms`: the terms and ideas its points rest "
            f"on, explained in plain words. {RESTART}"
        )
    topic = await _topic(session, paper_id, payload.points)
    summary = cite_points(list(paper.pages), payload.points, payload.level, topic)
    if summary.dropped:
        raise _refuse("Every point needs text and at least one quote from the paper.")
    summary.terms = payload.terms
    summary.by_assistant = True
    summaries.write(paper_id, summary)
    return summary


@router.post("/papers/{paper_id}/guide", response_model=Prerequisites)
async def write_guide(
    paper_id: str, payload: AssistantGuideIn, session: SessionDep, guides: GuideDep
) -> Prerequisites:
    """Save the paper's Guide, in place of any that is there. Each recommended paper is looked up,
    and left out when no paper service has it."""
    await load_paper(session, paper_id)
    paper = await load_context(session, paper_id)
    topic = await _topic(session, paper_id, payload.points)
    await session.commit()  # hold no database connection during the lookups
    for point in payload.points:
        _checked(paper, point.quotes)
    if any(p.section is not SummarySection.TOPIC or not p.quotes for p in payload.points):
        raise _refuse('Each of a Guide\'s `points` has the section "topic" and a quote.')
    bare = [c.term for c in payload.concepts if not c.example.strip()]
    if bare and payload.level in NEW_TO_THE_FIELD:
        raise _refuse(
            "At this level each concept needs an `example`, a small concrete case that shows it. "
            f"Missing for: {', '.join(bare)}. {RESTART}"
        )
    draft = PrereqDraft(
        overview=payload.overview,
        concepts=payload.concepts,
        papers=payload.papers,
        points=payload.points,
    )
    return await guides.save(paper, payload.level, draft, topic, by_assistant=True)


@router.post("/papers/{paper_id}/comparison", response_model=TakeComparison)
async def write_comparison(
    paper_id: str, payload: AssistantComparisonIn, session: SessionDep, comparisons: ComparisonDep
) -> TakeComparison:
    """Save a comparison of the reader's own summary with the paper."""
    take = (await load_paper(session, paper_id)).summary.strip()
    if not take:
        raise _refuse("The reader has not written a summary of this paper to compare.")
    paper = await _read(session, paper_id, "compared with your summary")
    checker = TakeChecker(paper.pages, take, payload.level)
    for point in payload.points:
        _checked(paper, point.quotes)
        kept = checker.check([point]).points
        if not kept or (point.verdict is not TakeVerdict.MISSED and not kept[0].claim):
            raise _refuse(
                f"This point can't be shown: “{(point.claim or point.text)[:80]}”. `claim` must be "
                "copied word for word from the reader's summary (empty for `missed`), and every "
                "point but `not_in_paper` needs a quote from the paper."
            )
    found = checker.check(payload.points)
    comparisons.write(paper_id, found)
    return found


@router.post("/papers/{paper_id}/answers", response_model=list[ChatMessageOut])
async def add_answer(
    paper_id: str, payload: AssistantAnswerIn, session: SessionDep, memory: MemoryDep
) -> list[ChatMessage]:
    """Add a question and its answer to the paper's Ask tab."""
    paper = await _read(session, paper_id, "quoted")
    return await save_answer(
        session,
        memory,
        paper_id,
        ChatIn(question=payload.question, level=payload.level),
        ChatDraft(answer=payload.answer),
        _checked(paper, payload.quotes),
        MARK,
    )


@router.post("/papers/{paper_id}/explanations", response_model=list[ChatMessageOut])
async def add_explanation(
    paper_id: str, payload: AssistantExplanationIn, session: SessionDep, memory: MemoryDep
) -> list[ChatMessage]:
    """Add an explanation of a passage, or of the whole paper, to the paper's Ask tab."""
    paper = await _read(session, paper_id, "quoted")
    return await save_explanation(
        session,
        memory,
        paper_id,
        ExplainIn(
            target=Target.SELECTION if payload.passage else Target.PAPER,
            level=payload.level,
            page_number=payload.page_number,
            text=payload.passage or paper.title,
        ),
        ExplainDraft(explanation=payload.explanation, key_terms=payload.key_terms),
        _checked(paper, payload.quotes),
        MARK,
    )


@router.post("/papers/{paper_id}/finds", response_model=list[ChatMessageOut])
async def add_find(
    paper_id: str, payload: AssistantFindIn, session: SessionDep, memory: MemoryDep
) -> list[ChatMessage]:
    """Add the paper's own sentences that answer a question to its Ask tab, as Find does."""
    paper = await _read(session, paper_id, "quoted")
    checked = _checked(paper, payload.quotes)
    return await save_find(session, memory, paper_id, payload.question, checked, MARK)


# Several papers -----------------------------------------------------------------------------


def _check_paper_links(answer: str, known: set[str]) -> None:
    unknown = [found for _, found in _PAPER_LINK.findall(answer) if found not in known]
    if unknown:
        raise _refuse(f"The answer links to paper:{unknown[0]}, which is not one of these papers.")


async def _add_list_answer(
    session: AsyncSession, asked: AskedList, payload: AssistantListAnswerIn, checker: PaperChecker
) -> list[ListMessageOut]:
    papers = asked.context.papers
    _check_paper_links(payload.answer, {p.paper_id for p in papers})
    quotes: list[dict[str, Any]] = []
    for quote in payload.quotes:
        found = check_quotes(papers, [quote])
        if not found:
            raise _refuse(
                f"No abstract here has this quote word for word: “{quote[:80]}”. Copy it from one, "
                "or leave it out."
            )
        quotes += [item for item in found if item not in quotes]
    library = await library_entries(session)
    await session.commit()  # hold no database connection during the lookups
    checked = await checker.check(payload.papers, library)
    where = {"review_id": asked.review_id, "map_id": asked.map_id}
    answer = ListMessage(
        **where,
        role="assistant",
        content=payload.answer,
        quotes=quotes,
        papers=[p.model_dump() for p in not_listed(checked.papers, asked)],
        extra={"not_found": checked.not_found, "unchecked": checked.unchecked, **MARK},
    )
    return await save_turn(session, where, payload.question, answer)


@router.post("/reviews/{review_id}/answers", response_model=list[ListMessageOut])
async def add_review_answer(
    review_id: str, payload: AssistantListAnswerIn, session: SessionDep, checker: CheckerDep
) -> list[ListMessageOut]:
    """Add a question about a finished review and its answer to the review's chat."""
    return await _add_list_answer(session, await load_review(session, review_id), payload, checker)


@router.post("/reading-maps/{map_id}/answers", response_model=list[ListMessageOut])
async def add_map_answer(
    map_id: str,
    payload: AssistantListAnswerIn,
    session: SessionDep,
    checker: CheckerDep,
    prep: PrepDep,
) -> list[ListMessageOut]:
    """Add a question about a reading map and its answer to the map's chat."""
    return await _add_list_answer(session, await load_map(session, prep, map_id), payload, checker)


@router.post("/folders/{folder_id}/answers", response_model=list[ListMessageOut])
async def add_folder_answer(
    folder_id: str, payload: AssistantFolderAnswerIn, session: SessionDep
) -> list[ListMessageOut]:
    """Add a question about a folder and its answer to the folder's chat. Each "[E1]" becomes a
    link to the sentence it cites, which must be in that paper."""
    if await session.get(Folder, folder_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "folder not found")
    scope = Scope(folder_ids=await with_subfolders(session, folder_id))
    papers = {p.id: p for p in await session.scalars(select(Paper).where(*scope.conditions()))}
    _check_paper_links(payload.answer, set(papers))
    if _CITE_LINK.search(payload.answer):
        raise _refuse("Cite sentences as [E1], [E2] and so on, not as links.")
    named = {(letter, int(number)) for letter, number in _NUMBERED.findall(payload.answer)}
    for letter, number in named:
        if letter == "P":
            raise _refuse("Name a paper as a link, [Child et al. 2019](paper:<its id>), not [P1].")
        if letter == "E" and not 1 <= number <= len(payload.citations):
            raise _refuse(f"The answer cites [E{number}], but there is no such citation.")
    sources = Sources([listed(paper) for paper in papers.values()])
    texts: dict[str, PaperContext] = {}
    for number, citation in enumerate(payload.citations, 1):
        if citation.paper_id not in papers:
            raise _refuse(f"Citation {number} is of a paper that is not in this folder.")
        if citation.paper_id not in texts:
            texts[citation.paper_id] = await load_context(session, citation.paper_id)
        found = _checked(texts[citation.paper_id], [citation.quote]).citations[0]
        # Added in order, one sentence each, so that citation n is the nth sentence.
        sources.add(Found(citation.paper_id, found.page_number, (citation.quote,)))
    await sources.check(session, range(1, len(payload.citations) + 1))
    content, cited = sources.link(payload.answer)
    where: dict[str, str | None] = {"folder_id": folder_id}
    answer = ListMessage(
        **where,
        role="assistant",
        content=content,
        quotes=[c.saved() for c in cited],
        papers=[],
        extra=MARK,
    )
    return await save_turn(session, where, payload.question, answer)


@router.post("/reading-maps/candidates", response_model=MapCandidatesOut)
async def map_candidates(
    payload: AssistantCandidatesIn, session: SessionDep, finder: MapFinderDep
) -> MapCandidatesOut:
    """The papers IntuitRead's own AI would choose a reading map from, for an assistant to choose
    from instead. The map is then saved with ``POST /reading-maps``."""
    library = await library_entries(session)
    await session.commit()  # hold no database connection while the services are asked
    queries = clean_queries([payload.topic, *payload.queries], payload.topic)
    try:
        found, report, total = await finder.candidates(payload.topic, queries)
    except NoResultsError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(error)) from error
    except SearchUnavailableError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    return MapCandidatesOut(
        topic=payload.topic,
        candidates=[
            MapCandidateOut(
                title=c.record.title,
                authors=list(c.record.authors)[:3],
                year=c.record.year,
                abstract=" ".join((c.record.abstract or "").split())[:MAP_ABSTRACT_CHARS],
                citation_count=c.record.citation_count,
                cited_here=c.cited_here,
                link=import_link(c.record),
                library_paper_id=library_owner(library, c.record),
            )
            for c in found
        ],
        found=total,
        failed=report.failed,
    )


# Literature reviews -------------------------------------------------------------------------


async def _review(session: AsyncSession, review_id: str) -> LiteratureReview:
    review = await session.get(LiteratureReview, review_id)
    if review is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "review not found")
    return review


def _wrong_step(error: WrongStepError) -> HTTPException:
    return HTTPException(status.HTTP_409_CONFLICT, str(error))


@router.post("/reviews", response_model=ReviewWork, status_code=status.HTTP_201_CREATED)
async def start_review(
    payload: AssistantReviewIn, session: SessionDep, reviews: AssistedReviewsDep
) -> ReviewWork:
    """Run the searches of a new review and hand over the first papers to rate."""
    years = (payload.year_from, payload.year_to)
    try:
        return await reviews.start(
            session, payload.question, years, payload.depth, payload.queries, payload.criteria
        )
    except NoPapersError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(error)) from error
    except SearchUnavailableError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error


@router.get("/reviews/{review_id}", response_model=ReviewWork)
async def review_work(
    review_id: str, session: SessionDep, reviews: AssistedReviewsDep
) -> ReviewWork:
    """Where a review stands, to carry on with it."""
    return await reviews.work(session, await _review(session, review_id))


@router.post("/reviews/{review_id}/ratings", response_model=ReviewWork)
async def rate_papers(
    review_id: str, payload: AssistantRatingsIn, session: SessionDep, reviews: AssistedReviewsDep
) -> ReviewWork:
    """Save ratings and hand over the next papers. Rating a paper again replaces its rating."""
    try:
        return await reviews.rate(session, await _review(session, review_id), payload.ratings)
    except WrongStepError as error:
        raise _wrong_step(error) from error


@router.post("/reviews/{review_id}/citations", response_model=ReviewWork)
async def follow_citations(
    review_id: str, session: SessionDep, reviews: AssistedReviewsDep
) -> ReviewWork:
    """Add papers that the best ones cite, or that cite them, to be rated too."""
    try:
        return await reviews.follow_citations(session, await _review(session, review_id))
    except WrongStepError as error:
        raise _wrong_step(error) from error


@router.post("/reviews/{review_id}/finish", response_model=ReviewWork)
async def finish_review(
    review_id: str, payload: AssistantThemesIn, session: SessionDep, reviews: AssistedReviewsDep
) -> ReviewWork:
    """Group the relevant and related papers into themes and finish the review."""
    try:
        return await reviews.finish(session, await _review(session, review_id), payload.themes)
    except WrongStepError as error:
        raise _wrong_step(error) from error
