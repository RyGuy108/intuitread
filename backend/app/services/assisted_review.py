"""Literature reviews judged by the reader's own assistant, such as Claude over the MCP server.

The steps and the result are those of app.services.literature_review, but IntuitRead calls no AI:
it runs the searches, follows the citations and checks every quote, while the assistant words the
searches, rates the abstracts and groups the papers. It hands its work in a piece at a time, so
the review is saved as it goes and can be picked up again after a break.
"""

from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Any

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.base import PaperRating, Theme
from app.db.models import LiteratureReview, ReviewPaper
from app.domain.paper import PaperMetadata
from app.services.literature_review import (
    DEPTHS,
    RELATED,
    RELEVANT,
    NoPapersError,
    ReviewRunner,
    clean_queries,
    final_counts,
    search_counts,
    set_rating,
    set_themes,
    within_evidence,
)
from app.services.literature_search import (
    Candidate,
    CandidatePool,
    LiteratureSearch,
    SearchReport,
    Years,
    search_unavailable,
)

# How many papers are handed over at a time: what fits in one reply to an assistant.
BATCH = 20
ABSTRACT_CHARS = 2000
# With no word from the assistant for this long, the reader is told that it stopped.
GIVEN_UP_AFTER = timedelta(hours=1)
STOPPED = (
    "Your assistant stopped before it had finished. Ask it to carry on with this review, or run "
    "the search here."
)


class WrongStepError(ValueError):
    """The assistant asked for something the review is not ready for. Says what to do instead."""


class PaperToRate(BaseModel):
    number: int
    title: str
    authors: list[str]
    year: int | None
    abstract: str
    retracted: bool = False


class RatedPaper(BaseModel):
    number: int
    title: str
    year: int | None
    score: int
    reason: str


class ReviewWork(BaseModel):
    """Where an assisted review stands and what the assistant does next."""

    review_id: str
    question: str
    criteria: list[str]
    status: str
    # "rate", "follow_citations", "finish" or "done".
    next_step: str
    rated: int
    total: int
    # The next papers to rate, best search matches first.
    to_rate: list[PaperToRate] = []
    # Once all are rated: those to group into themes, best first.
    to_group: list[RatedPaper] = []
    # Papers whose quote is not in their abstract word for word. Rated, but with no quote.
    quotes_not_found: list[int] = []
    failed_services: list[str] = []


def is_assisted(review: LiteratureReview) -> bool:
    return bool(review.stats.get("by_assistant"))


def has_stopped(review: LiteratureReview) -> bool:
    """Whether the assistant has left an unfinished review alone for long."""
    touched = review.stats.get("touched")
    return not touched or datetime.now(UTC) - datetime.fromisoformat(touched) > GIVEN_UP_AFTER


class AssistedReviews:
    def __init__(self, search: LiteratureSearch, runner: ReviewRunner) -> None:
        self._search = search
        self._runner = runner

    async def start(
        self,
        session: AsyncSession,
        question: str,
        years: Years,
        depth: str,
        queries: Sequence[str],
        criteria: Sequence[str],
    ) -> ReviewWork:
        searches = clean_queries(queries, question)
        pool, report = await self._search.search(searches, years)
        if not len(pool):
            if report.failed:
                raise search_unavailable(
                    "Some paper search services didn't answer and the others found nothing.", report
                )
            raise NoPapersError("The searches found no papers. Try broader or fewer words.")
        first = pool.ranked()[: DEPTHS[depth][0]]
        await self._search.confirm_arxiv(first)
        review = LiteratureReview(
            question=question,
            year_from=years[0],
            year_to=years[1],
            depth=depth,
            status="running",
            queries=searches,
            criteria=list(criteria),
            themes=[],
            stats=search_counts(report, pool, len(first)) | {"by_assistant": True},
        )
        session.add(review)
        await session.flush()
        return await self._add(session, review, first, [])

    async def work(self, session: AsyncSession, review: LiteratureReview) -> ReviewWork:
        return _work(review, await _numbered(session, review))

    async def rate(
        self, session: AsyncSession, review: LiteratureReview, ratings: Sequence[PaperRating]
    ) -> ReviewWork:
        _require_open(review)
        papers = await _numbered(session, review)
        if unknown := [r.number for r in ratings if r.number not in papers]:
            raise WrongStepError(f"There is no paper {unknown[0]} in this review. Nothing saved.")
        unquoted: list[int] = []
        for rating in ratings:
            paper = papers[rating.number]
            score = within_evidence(rating.score, paper.record.get("abstract"))
            set_rating(paper, rating.model_copy(update={"score": score}))
            if rating.quote.strip() and not paper.quote:
                unquoted.append(rating.number)
        _touch(review, papers)
        await session.commit()
        return _work(review, papers).model_copy(update={"quotes_not_found": unquoted})

    async def follow_citations(self, session: AsyncSession, review: LiteratureReview) -> ReviewWork:
        _require_open(review)
        papers = await _numbered(session, review)
        _require_all_rated(papers)
        if review.stats.get("citations_followed"):
            raise WrongStepError("The citations have been followed already. Finish the review.")
        records = {n: PaperMetadata.model_validate(p.record) for n, p in papers.items()}
        best = sorted(papers, key=lambda n: -(papers[n].score or 0))
        seeds = [
            records[n]
            for n in best
            if (papers[n].score or 0) >= RELEVANT and not records[n].retracted
        ]
        known = CandidatePool()
        for record in records.values():
            known.add(record, "search")
        stats = review.stats
        report = SearchReport(failed=list(stats["failed"]), problems=dict(stats["problems"]))
        years = (review.year_from, review.year_to)
        topic = " ".join([review.question, *review.queries])
        limit = DEPTHS[review.depth][1]
        await session.commit()  # hold no database connection while the services are asked
        extra: list[Candidate] = []
        if seeds:
            extra = await self._search.follow_citations(seeds, known, years, topic, limit, report)
            await self._search.confirm_arxiv(extra)
        if await session.get(LiteratureReview, review.id, populate_existing=True) is None:
            raise WrongStepError("This review was deleted meanwhile.")
        if review.stats.get("citations_followed"):
            raise WrongStepError("The citations have been followed already. Finish the review.")
        review.stats = {
            **review.stats,
            "stage": "citations",
            "citations_followed": True,
            "failed": report.failed,
            "problems": report.problems,
        }
        return await self._add(session, review, extra, list(papers.values()))

    async def finish(
        self, session: AsyncSession, review: LiteratureReview, themes: Sequence[Theme]
    ) -> ReviewWork:
        _require_open(review)
        papers = await _numbered(session, review)
        _require_all_rated(papers)
        good = {n: p for n, p in papers.items() if (p.score or 0) >= RELATED}
        for paper in papers.values():
            paper.theme = ""
        named = set_themes(themes, good)
        candidates = {
            n: Candidate(PaperMetadata.model_validate(p.record), set(p.sources))
            for n, p in good.items()
        }
        await self._runner.use_publisher_details(list(candidates.values()))
        for number, paper in papers.items():
            record = (
                candidates[number].record
                if number in candidates
                else PaperMetadata.model_validate(paper.record)
            )
            # What it cites was only needed to follow the citations.
            paper.record = record.model_dump(mode="json", exclude={"references"})
        counts = final_counts(list(papers.values()), review.stats["unique"])
        kept = {k: v for k, v in review.stats.items() if k not in WORKING}
        review.stats = kept | counts
        review.themes, review.status = named, "done"
        await session.commit()
        return _work(review, papers)

    async def _add(
        self,
        session: AsyncSession,
        review: LiteratureReview,
        candidates: Sequence[Candidate],
        before: Sequence[ReviewPaper],
    ) -> ReviewWork:
        added = [
            ReviewPaper(
                review_id=review.id,
                record=c.record.model_dump(mode="json"),
                sources=sorted(c.sources),
                found_by=c.found_by,
                # As in ReviewRunner: among equal ratings, those the searches found come first.
                search_score=c.score * (0.01 if c.found_by == "citations" else 1),
                checked=True,
                reason="",
                quote="",
                theme="",
            )
            for c in candidates
        ]
        session.add_all(added)
        await session.flush()
        papers = dict(enumerate([*before, *added], 1))
        review.stats = {**review.stats, "order": [p.id for p in papers.values()]}
        _touch(review, papers)
        await session.commit()
        return _work(review, papers)


# Kept in a review's counts only while the assistant is at work.
WORKING = ("order", "touched", "citations_followed", "read", "to_read")


async def _numbered(session: AsyncSession, review: LiteratureReview) -> dict[int, ReviewPaper]:
    """The review's papers by the numbers the assistant knows them by."""
    rows = await session.scalars(select(ReviewPaper).where(ReviewPaper.review_id == review.id))
    by_id = {paper.id: paper for paper in rows}
    order: list[str] = review.stats.get("order", [])
    return {n: by_id[paper_id] for n, paper_id in enumerate(order, 1) if paper_id in by_id}


def _require_open(review: LiteratureReview) -> None:
    if not is_assisted(review):
        raise WrongStepError("IntuitRead's own AI rates this review. Start a new one instead.")
    if review.status != "running":
        raise WrongStepError("This review is finished. Start a new one instead.")


def _require_all_rated(papers: dict[int, ReviewPaper]) -> None:
    if left := [n for n, p in papers.items() if p.score is None]:
        raise WrongStepError(f"{len(left)} papers still need a rating, starting with {left[0]}.")


def _touch(review: LiteratureReview, papers: dict[int, ReviewPaper]) -> None:
    """Note the progress, for the reader watching the review."""
    stage = review.stats["stage"]
    now = [p for p in papers.values() if (p.found_by == "citations") == (stage == "citations")]
    review.stats = {
        **review.stats,
        "touched": datetime.now(UTC).isoformat(),
        "read": sum(p.score is not None for p in now),
        "to_read": len(now),
    }


def _work(review: LiteratureReview, papers: dict[int, ReviewPaper]) -> ReviewWork:
    unrated = [n for n, p in papers.items() if p.score is None]
    good = sorted(
        (n for n, p in papers.items() if (p.score or 0) >= RELATED),
        key=lambda n: -(papers[n].score or 0),
    )
    if review.status != "running":
        step = "done"
    elif unrated:
        step = "rate"
    elif not review.stats.get("citations_followed") and any(
        (p.score or 0) >= RELEVANT for p in papers.values()
    ):
        step = "follow_citations"
    else:
        step = "finish"
    return ReviewWork(
        review_id=review.id,
        question=review.question,
        criteria=review.criteria,
        status=review.status,
        next_step=step,
        rated=len(papers) - len(unrated),
        total=len(papers),
        to_rate=[
            _to_rate(n, papers[n].record) for n in unrated[:BATCH] if review.status == "running"
        ],
        to_group=[
            RatedPaper(
                number=n,
                title=papers[n].record["title"],
                year=papers[n].record.get("year"),
                score=papers[n].score or 0,
                reason=papers[n].reason,
            )
            for n in good
            if step == "finish"
        ],
        failed_services=review.stats.get("failed", []),
    )


def _to_rate(number: int, record: dict[str, Any]) -> PaperToRate:
    abstract = " ".join((record.get("abstract") or "").split())
    return PaperToRate(
        number=number,
        title=record["title"],
        authors=record.get("authors", [])[:3],
        year=record.get("year"),
        abstract=abstract[:ABSTRACT_CHARS],
        retracted=record.get("retracted", False),
    )
