"""Literature reviews: find the papers that bear on a research question, and show the work.

A review runs in the background in five steps, each one something a researcher would otherwise
do by hand:

1. plan: the AI words the question as several database searches and writes down what a paper
   must be about to belong (the reader can supply both instead);
2. search: every search runs in OpenAlex, Semantic Scholar and arXiv (app.services
   .literature_search), so every candidate is a real record;
3. screen: the AI reads each candidate's title and abstract and rates it against the question,
   with a reason and a sentence from the abstract that is checked to be there;
4. follow citations: what the best papers cite, and what cites them, is screened the same way,
   and the publisher's details of the papers that belong are fetched from Crossref;
5. map: the relevant papers are grouped into the strands of work in the field.

The AI never adds a paper: it only words searches, rates records and groups them. The searches,
their counts and the rules are saved with the review, so it can be checked and repeated.
"""

import asyncio
import logging
from collections.abc import Callable, Sequence
from dataclasses import asdict
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.ai.base import (
    AIProviderError,
    Explainer,
    MapCandidate,
    PaperRating,
    ReviewPlanRequest,
    ScreenRequest,
    ThemeRequest,
)
from app.db.models import LiteratureReview, ReviewPaper
from app.domain.paper import PaperMetadata
from app.providers.base import PaperNotFoundError, ProviderResponseError
from app.providers.crossref import MAX_DOIS, CrossrefProvider
from app.services.evidence_validator import validate_quotes
from app.services.literature_search import (
    Candidate,
    CandidatePool,
    LiteratureSearch,
    SearchUnavailableError,
    ServiceProgress,
)
from app.services.paper_check import title_match

logger = logging.getLogger(__name__)

# How many papers are screened: (from the searches, from following citations).
DEPTHS: dict[str, tuple[int, int]] = {"quick": (60, 30), "thorough": (120, 60)}
SCREEN_BATCH = 20
MAX_QUERIES = 8
# Ratings of 7 and up answer the question; 4 to 6 are related; below that is screened out.
RELEVANT = 7
RELATED = 4
# Papers grouped into themes at most.
THEME_PAPERS = 80
MIN_THEME_PAPERS = 4
DETAILS_SECONDS = 25.0
# Crossref takes one search a second from callers without an account.
CROSSREF_PAUSE = 1.1
# What Crossref has better than the search services: everything a reference is made of.
PUBLISHER_FIELDS = (
    "authors", "year", "venue", "volume", "issue", "page_range", "publisher", "entry_type",
)  # fmt: skip


class NoPapersError(LookupError):
    """Every search ran and none found a paper."""


def clean_queries(queries: Sequence[str], question: str) -> list[str]:
    """Searches trimmed, without repeats; the question itself when there are none."""
    cleaned: list[str] = []
    for query in queries:
        text = " ".join(query.split())[:200]
        if text and text.lower() not in (q.lower() for q in cleaned):
            cleaned.append(text)
    return cleaned[:MAX_QUERIES] or [" ".join(question.split())[:200]]


def _as_candidate(candidate: Candidate) -> MapCandidate:
    record = candidate.record
    return MapCandidate(
        title=record.title,
        authors=record.authors,
        year=record.year,
        abstract=record.abstract or "",
        citation_count=record.citation_count,
    )


def checked_quote(abstract: str | None, quote: str) -> str:
    """The quote if it is word for word in the abstract, else nothing."""
    if not abstract or not quote.strip():
        return ""
    found = validate_quotes([(1, abstract)], [quote]).citations
    return found[0].quote if found else ""


class ReviewRunner:
    def __init__(
        self,
        search: LiteratureSearch,
        explainer: Explainer,
        session_factory: async_sessionmaker[AsyncSession],
        *,
        crossref: CrossrefProvider | None = None,
        concurrency: int = 4,
    ) -> None:
        self._search = search
        self._explainer = explainer
        self._crossref = crossref
        self._sessions = session_factory
        self._slots = asyncio.Semaphore(concurrency)
        self._tasks: dict[str, asyncio.Task[None]] = {}
        # What each running review is doing within its stage. Only worth knowing while it runs,
        # so it is not saved.
        self._live: dict[str, dict[str, Any]] = {}

    def start(self, review_id: str) -> None:
        task = asyncio.get_running_loop().create_task(self._run(review_id))
        self._tasks[review_id] = task

        def finished(_: asyncio.Task[None]) -> None:
            self._tasks.pop(review_id, None)
            self._live.pop(review_id, None)

        task.add_done_callback(finished)

    def live(self, review_id: str) -> dict[str, Any]:
        """Progress within the current stage: ``services`` (each search service's state, current
        search and records so far) and ``read`` of ``to_read`` abstracts."""
        return dict(self._live.get(review_id, {}))

    def running(self, review_id: str) -> bool:
        return review_id in self._tasks

    async def wait(self, review_id: str) -> None:
        task = self._tasks.get(review_id)
        if task is not None:
            await asyncio.shield(task)

    def cancel(self, review_id: str) -> None:
        task = self._tasks.pop(review_id, None)
        if task is not None:
            task.cancel()

    async def aclose(self) -> None:
        tasks = list(self._tasks.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    async def _run(self, review_id: str) -> None:
        try:
            await self._review(review_id)
        except asyncio.CancelledError:
            raise
        except (SearchUnavailableError, NoPapersError, AIProviderError) as error:
            await self._fail(review_id, str(error))
        except Exception:  # noqa: BLE001 - a failed review must not take the app down
            logger.warning("review.failed", extra={"review_id": review_id}, exc_info=True)
            await self._fail(review_id, "Something went wrong while searching. Try again.")

    async def _review(self, review_id: str) -> None:
        async with self._sessions() as session:
            review = await session.get(LiteratureReview, review_id)
            if review is None:
                return
            question, depth = review.question, review.depth
            years = (review.year_from, review.year_to)
            queries, criteria = list(review.queries), list(review.criteria)

        if not queries or not criteria:
            plan = await self._explainer.plan_review(ReviewPlanRequest(question))
            queries = queries or plan.queries
            criteria = criteria or [" ".join(c.split())[:300] for c in plan.criteria if c.strip()]
        queries = clean_queries(queries, question)
        criteria = criteria[:6]
        await self._update(review_id, {"stage": "searching"}, queries=queries, criteria=criteria)

        live = self._live.setdefault(review_id, {})

        def searching(services: dict[str, ServiceProgress]) -> None:
            live["services"] = {name: asdict(service) for name, service in services.items()}

        def read(count: int) -> None:
            live["read"] += count

        pool, report = await self._search.search(queries, years, searching)
        if not len(pool):
            if report.failed:
                raise SearchUnavailableError(
                    "Some paper search services didn't answer and the others found nothing. "
                    "Try again in a minute."
                )
            raise NoPapersError(
                "The searches found no papers. Try a broader question or a wider range of years."
            )
        first_limit, cited_limit = DEPTHS.get(depth, DEPTHS["quick"])
        ranked = pool.ranked()
        first = ranked[:first_limit]
        await self._search.confirm_arxiv(first)
        stats: dict[str, Any] = {
            "stage": "screening",
            "sources": report.found,
            "failed": report.failed,
            "per_query": report.per_query,
            "found": sum(report.found.values()),
            "unique": len(pool),
            "screening": len(first),
        }
        live.update(read=0, to_read=len(first))
        await self._update(review_id, stats)

        rated = await self._screen(question, criteria, first, read)
        best = sorted(rated, key=lambda item: -(item[1].score if item[1] else -1))
        seeds = [
            c.record
            for c, r in best
            if r is not None and r.score >= RELEVANT and not c.record.retracted
        ]
        extra: list[Candidate] = []
        if seeds and cited_limit:
            live.update(read=0, to_read=0)
            await self._update(review_id, {**stats, "stage": "citations"})
            topic = " ".join([question, *queries])
            screened = CandidatePool()
            for candidate in first:
                screened.add(candidate.record, "search")
            extra = await self._search.follow_citations(seeds, screened, years, topic, cited_limit)
            await self._search.confirm_arxiv(extra)
            for candidate in extra:
                # A search may have found it too, further down than the screening reached.
                earlier = pool.find(candidate.record)
                if earlier is not None:
                    candidate.sources |= earlier.sources
            live.update(read=0, to_read=len(extra))
            rated += await self._screen(question, criteria, extra, read)

        await self._use_publisher_details(
            [c for c, r in rated if r is not None and r.score >= RELATED]
        )
        papers = [self._paper(review_id, candidate, rating) for candidate, rating in rated]
        await self._update(review_id, {**stats, "stage": "themes"})
        themes = await self._themes(question, papers)

        scores = [p.score for p in papers]
        stats |= {
            "stage": "done",
            "screened": len(papers),
            "from_citations": len(extra),
            "relevant": sum(s is not None and s >= RELEVANT for s in scores),
            "related": sum(s is not None and RELATED <= s < RELEVANT for s in scores),
            "unrated": sum(s is None for s in scores),
            "not_screened": len(pool) - sum(p.found_by == "search" for p in papers),
        }
        async with self._sessions() as session:
            review = await session.get(LiteratureReview, review_id)
            if review is None:
                return  # deleted while it ran
            review.status, review.stats, review.themes = "done", stats, themes
            session.add_all(papers)
            await session.commit()

    async def _screen(
        self,
        question: str,
        criteria: Sequence[str],
        candidates: Sequence[Candidate],
        on_read: Callable[[int], None],
    ) -> list[tuple[Candidate, PaperRating | None]]:
        """Each candidate with its rating, or None where the model gave none."""
        batches = [
            candidates[start : start + SCREEN_BATCH]
            for start in range(0, len(candidates), SCREEN_BATCH)
        ]

        async def one(batch: Sequence[Candidate]) -> dict[int, PaperRating]:
            request = ScreenRequest(question, criteria, [_as_candidate(c) for c in batch])
            async with self._slots:
                draft = await self._explainer.screen_papers(request)
            on_read(len(batch))
            ratings: dict[int, PaperRating] = {}
            for rating in draft.ratings:
                if 1 <= rating.number <= len(batch):
                    ratings.setdefault(rating.number, rating)
            return ratings

        outcomes = await asyncio.gather(*(one(b) for b in batches), return_exceptions=True)
        errors = [o for o in outcomes if isinstance(o, BaseException)]
        for error in errors:
            if not isinstance(error, AIProviderError):
                raise error
        if batches and len(errors) == len(batches):
            raise errors[0]  # nothing could be rated: say why rather than show an empty review
        rated: list[tuple[Candidate, PaperRating | None]] = []
        for batch, outcome in zip(batches, outcomes, strict=True):
            ratings = outcome if isinstance(outcome, dict) else {}
            rated += [(c, ratings.get(n)) for n, c in enumerate(batch, 1)]
        return rated

    async def _use_publisher_details(self, candidates: Sequence[Candidate]) -> None:
        """Replace what a reference is made of with the publisher's own record from Crossref. The
        search services list a group author's members one by one ("Open Science Collaboration"
        becomes Nosek et al.) and leave out volumes and pages. A failure only costs the detail."""
        by_doi = {
            c.record.doi.lower(): c
            for c in candidates
            if c.record.doi and not c.record.doi.lower().startswith("10.48550/")
        }
        if self._crossref is None or not by_doi:
            return
        dois = list(by_doi)
        batches = [dois[start : start + MAX_DOIS] for start in range(0, len(dois), MAX_DOIS)]
        found: list[PaperMetadata] = []
        try:
            async with asyncio.timeout(DETAILS_SECONDS):
                for position, batch in enumerate(batches):
                    if position:
                        await asyncio.sleep(CROSSREF_PAUSE)
                    try:
                        found += await self._crossref.by_dois(batch)
                    except (ProviderResponseError, PaperNotFoundError):
                        logger.info("review.details_failed")
        except TimeoutError:
            logger.info("review.details_failed", extra={"reason": "timeout"})
        for official in found:
            candidate = by_doi.get(official.doi or "")
            if candidate is None or title_match(official.title, candidate.record.title) < 0.85:
                continue
            candidate.record = candidate.record.model_copy(
                update={
                    name: value
                    for name in PUBLISHER_FIELDS
                    if (value := getattr(official, name)) not in (None, ())
                }
            )

    def _paper(
        self, review_id: str, candidate: Candidate, rating: PaperRating | None
    ) -> ReviewPaper:
        record = candidate.record
        return ReviewPaper(
            review_id=review_id,
            record=record.model_dump(mode="json", exclude={"references"}),
            sources=sorted(candidate.sources),
            found_by=candidate.found_by,
            score=max(0, min(10, rating.score)) if rating else None,
            # Papers found by citations are scored on another scale; among equal ratings they
            # come after the ones the searches found.
            search_score=candidate.score * (0.01 if candidate.found_by == "citations" else 1),
            reason=" ".join(rating.reason.split())[:600] if rating else "",
            quote=checked_quote(record.abstract, rating.quote) if rating else "",
            theme="",
        )

    async def _themes(self, question: str, papers: Sequence[ReviewPaper]) -> list[dict[str, str]]:
        """Group the relevant and related papers, setting each one's theme. A failure here only
        costs the grouping, so it is not passed on."""
        chosen = sorted(
            (p for p in papers if p.score is not None and p.score >= RELATED),
            key=lambda p: -(p.score or 0),
        )[:THEME_PAPERS]
        if len(chosen) < MIN_THEME_PAPERS:
            return []
        request = ThemeRequest(
            question,
            [
                MapCandidate(
                    title=p.record["title"],
                    authors=(),
                    year=p.record.get("year"),
                    abstract=p.reason or (p.record.get("abstract") or ""),
                )
                for p in chosen
            ],
        )
        try:
            draft = await self._explainer.map_themes(request)
        except AIProviderError:
            logger.info("review.themes_failed")
            return []
        themes: list[dict[str, str]] = []
        for theme in draft.themes:
            name = " ".join(theme.name.split())[:120]
            members = [chosen[n - 1] for n in theme.numbers if 1 <= n <= len(chosen)]
            members = [p for p in members if not p.theme]
            if not name or not members or name in (t["name"] for t in themes):
                continue
            for paper in members:
                paper.theme = name
            themes.append({"name": name, "summary": " ".join(theme.summary.split())[:500]})
        return themes

    async def _update(
        self,
        review_id: str,
        stats: dict[str, Any],
        *,
        queries: list[str] | None = None,
        criteria: list[str] | None = None,
    ) -> None:
        async with self._sessions() as session:
            review = await session.get(LiteratureReview, review_id)
            if review is None:
                raise asyncio.CancelledError  # deleted: stop quietly
            review.stats = stats
            if queries is not None:
                review.queries = queries
            if criteria is not None:
                review.criteria = criteria
            await session.commit()

    async def _fail(self, review_id: str, message: str) -> None:
        async with self._sessions() as session:
            review = await session.get(LiteratureReview, review_id)
            if review is not None:
                review.status, review.error = "failed", message
                await session.commit()
