"""Literature reviews: find the papers that bear on a research question, and show the work.

A review runs in the background in five steps, each one something a researcher would otherwise
do by hand:

1. plan: the AI words the question as several database searches and writes down what a paper
   must be about to belong (the reader can supply both instead);
2. search: every search runs in OpenAlex, Semantic Scholar and arXiv (app.services
   .literature_search), so every candidate is a real record;
3. screen: the AI reads each candidate's title and abstract and rates it against the question,
   with a reason and a sentence from the abstract that is checked to be there. A small model goes
   through all of them, then the strongest model rates the best of them again;
4. follow citations: what the best papers cite, and what cites them, is screened the same way,
   and the publisher's details of the papers that belong are fetched from Crossref;
5. map: the relevant papers are grouped into the strands of work in the field.

The AI never adds a paper: it only words searches, rates records and groups them. The searches,
their counts and the rules are saved with the review, so it can be checked and repeated.
"""

import asyncio
import logging
from collections.abc import Callable, Coroutine, Iterator, Mapping, Sequence
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import asdict, dataclass, replace
from functools import partial
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.ai.base import (
    AILimitError,
    AIProviderError,
    Explainer,
    MapCandidate,
    PaperRating,
    ReviewPlanRequest,
    ScreenRequest,
    Theme,
    ThemeRequest,
)
from app.ai.overnight import Overnight, overnight, tonight
from app.core.viewer import acting_as
from app.db.models import LiteratureReview, ReviewPaper
from app.domain.paper import PaperMetadata
from app.providers.base import PaperNotFoundError, ProviderResponseError
from app.providers.crossref import MAX_DOIS, CrossrefProvider
from app.services.evidence_validator import validate_quotes
from app.services.literature_search import (
    Candidate,
    CandidatePool,
    LiteratureSearch,
    SearchReport,
    SearchUnavailableError,
    ServiceProgress,
    search_unavailable,
)
from app.services.paper_check import title_match

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class Rated:
    """A candidate with its rating, or None where the model gave none."""

    candidate: Candidate
    rating: PaperRating | None
    # The rating is not just the smaller model's first one.
    checked: bool = True

    @property
    def score(self) -> int:
        return self.rating.score if self.rating else -1


# How many papers are screened: (from the searches, from following citations).
DEPTHS: dict[str, tuple[int, int]] = {"quick": (60, 30), "thorough": (120, 60)}
# How many of each are then rated again by the strongest model. The reader can ask for more.
CHECKED: dict[str, tuple[int, int]] = {"quick": (20, 10), "thorough": (40, 20)}
# Small, because batches run side by side and the reader waits for the slowest.
SCREEN_BATCH = 10
MAX_QUERIES = 8
# Ratings of 7 and up answer the question; 4 to 6 are related; below that is screened out.
RELEVANT = 7
RELATED = 4
# The most a paper with no abstract can get: a title shows what a paper is about, not whether it
# answers the question. It stays among the related ones until the reader looks and keeps it.
TITLE_ONLY_MAX = RELEVANT - 1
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


def within_evidence(score: int, abstract: str | None) -> int:
    """The score, held below relevant when there was only a title to judge."""
    return score if (abstract or "").strip() else min(score, TITLE_ONLY_MAX)


def checked_quote(abstract: str | None, quote: str) -> str:
    """The quote if it is word for word in the abstract, else nothing."""
    if not abstract or not quote.strip():
        return ""
    found = validate_quotes([(1, abstract)], [quote]).citations
    return found[0].quote if found else ""


def _saved(record: PaperMetadata) -> dict[str, Any]:
    return record.model_dump(mode="json", exclude={"references"})


def _best_first(rated: Rated) -> int:
    return -rated.score


def set_rating(paper: ReviewPaper, rating: PaperRating) -> None:
    paper.score = max(0, min(10, rating.score))
    paper.reason = " ".join(rating.reason.split())[:600]
    paper.quote = checked_quote(paper.record.get("abstract"), rating.quote)


def set_themes(
    drafts: Sequence[Theme], numbered: Mapping[int, ReviewPaper]
) -> list[dict[str, str]]:
    """Put each paper under the first theme that names its number. Themes left with no paper, or
    with another's name, are dropped."""
    themes: list[dict[str, str]] = []
    for theme in drafts:
        name = " ".join(theme.name.split())[:120]
        members = [numbered[n] for n in theme.numbers if n in numbered]
        members = [p for p in members if not p.theme]
        if not name or not members or name in (t["name"] for t in themes):
            continue
        for paper in members:
            paper.theme = name
        themes.append({"name": name, "summary": " ".join(theme.summary.split())[:500]})
    return themes


def search_counts(report: SearchReport, pool: CandidatePool, screening: int) -> dict[str, Any]:
    """What the searches found, for "How this search was done"."""
    return {
        "stage": "screening",
        "sources": report.found,
        "failed": report.failed,
        "problems": report.problems,
        "per_query": report.per_query,
        "found": sum(report.found.values()),
        "unique": len(pool),
        "screening": screening,
    }


def final_counts(papers: Sequence[ReviewPaper], unique: int) -> dict[str, Any]:
    scores = [p.score for p in papers]
    from_search = sum(p.found_by == "search" for p in papers)
    return {
        "stage": "done",
        "screened": len(papers),
        "from_citations": len(papers) - from_search,
        "relevant": sum(s is not None and s >= RELEVANT for s in scores),
        "related": sum(s is not None and RELATED <= s < RELEVANT for s in scores),
        "unrated": sum(s is None for s in scores),
        "not_screened": unique - from_search,
    }


def _shown(candidate: Candidate) -> tuple[str, str]:
    """What a rating is based on."""
    return candidate.record.title, candidate.record.abstract or ""


# Why the review being done now had to stop asking the AI, once it had to.
_stopped: ContextVar[list[str] | None] = ContextVar("review_stopped", default=None)


@contextmanager
def _noting_a_stop() -> Iterator[None]:
    """Other failures cost a batch of ratings. This one ends the review with those it has."""
    try:
        yield
    except AILimitError as error:
        if (stopped := _stopped.get()) is not None:
            stopped.append(str(error))
        raise


class FirstRatings:
    """The first ratings of a review. An abstract is sent to be rated once, however often its
    paper is asked about, so reading can start before the last search has answered. A paper whose
    title or abstract has changed since is rated again."""

    def __init__(
        self, rate: Callable[[Sequence[Candidate]], Coroutine[Any, Any, list[Rated]]]
    ) -> None:
        self._rate = rate
        self._asked: dict[tuple[str, str], tuple[asyncio.Task[list[Rated]], int]] = {}

    def begin(self, candidates: Sequence[Candidate]) -> list[asyncio.Task[list[Rated]]]:
        """Send those that were not sent yet. Returns what is being waited for."""
        fresh = [c for c in candidates if _shown(c) not in self._asked]
        for start in range(0, len(fresh), SCREEN_BATCH):
            batch = fresh[start : start + SCREEN_BATCH]
            task = asyncio.get_running_loop().create_task(self._rate(batch))
            # A failure is dealt with in ``of``, if the paper is asked about at all.
            task.add_done_callback(lambda done: done.cancelled() or done.exception())
            self._asked |= {_shown(c): (task, n) for n, c in enumerate(batch)}
        return list(dict.fromkeys(self._asked[_shown(c)][0] for c in candidates))

    async def of(
        self, candidates: Sequence[Candidate], on_read: Callable[[int], None]
    ) -> list[Rated]:
        """A rating for each. ``on_read`` is told how many have been read so far. Raises
        AIProviderError when none could be."""
        tasks = self.begin(candidates)
        places = [self._asked[_shown(c)] for c in candidates]

        def tell(_: object = None) -> None:
            on_read(sum(task.done() for task, _ in places))

        for task in tasks:
            task.add_done_callback(tell)
        tell()
        outcomes = await asyncio.gather(*tasks, return_exceptions=True)
        errors = [o for o in outcomes if isinstance(o, BaseException)]
        for error in errors:
            if not isinstance(error, AIProviderError):
                raise error
        if tasks and len(errors) == len(tasks):
            raise errors[0]  # nothing could be rated: say why rather than show an empty review
        return [
            Rated(c, None) if task.exception() else replace(task.result()[n], candidate=c)
            for c, (task, n) in zip(candidates, places, strict=True)
        ]

    def stop(self) -> None:
        for task, _ in self._asked.values():
            task.cancel()


class ReviewRunner:
    def __init__(
        self,
        search: LiteratureSearch,
        explainer: Explainer,
        session_factory: async_sessionmaker[AsyncSession],
        *,
        crossref: CrossrefProvider | None = None,
        concurrency: int = 6,
        overnight_dir: Path | None = None,
    ) -> None:
        self._search = search
        self._explainer = explainer
        self._crossref = crossref
        self._sessions = session_factory
        self._slots = asyncio.Semaphore(concurrency)
        # Requests left for the night wait for hours, so they are all sent at once.
        self._night_slots = asyncio.Semaphore(100)
        self._overnight_dir = overnight_dir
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

    async def carry_on(self) -> None:
        """Take up the overnight reviews that were running when the app was closed. The answers
        that were already asked for are waiting at Claude, and are not paid for again."""
        reviews = LiteratureReview.__table__
        try:
            async with self._sessions() as session:
                # Everyone's, so not through the ORM, which shows only the viewer's own.
                rows = await session.execute(
                    select(reviews.c.id, reviews.c.user_id).where(
                        reviews.c.status == "running", reviews.c.overnight.is_(True)
                    )
                )
                waiting = [(row.id, row.user_id) for row in rows]
        except (SQLAlchemyError, OSError):
            logger.warning("review.not_carried_on", exc_info=True)
            return
        for review_id, user_id in waiting:
            with acting_as(user_id):
                self.start(review_id)

    def _night_work(self, review_id: str) -> Overnight | None:
        if self._overnight_dir is None:
            return None
        return Overnight(self._overnight_dir / f"{review_id}.json")

    def live(self, review_id: str) -> dict[str, Any]:
        """Progress within the current stage: ``services`` (each search service's state, current
        search and records so far), ``read`` of ``to_read`` abstracts, and ``rechecked`` of
        ``to_recheck`` rated again by the strongest model."""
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
        if work := self._night_work(review_id):
            work.finish()

    async def aclose(self) -> None:
        tasks = list(self._tasks.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    async def _run(self, review_id: str) -> None:
        work: Overnight | None = None
        try:
            async with self._sessions() as session:
                review = await session.get(LiteratureReview, review_id)
            work = self._night_work(review_id) if review and review.overnight else None
            with overnight(work):
                await self._review(review_id)
        except asyncio.CancelledError:
            raise
        except (SearchUnavailableError, NoPapersError, AIProviderError) as error:
            await self._fail(review_id, str(error))
        except Exception:  # noqa: BLE001 - a failed review must not take the app down
            logger.warning("review.failed", extra={"review_id": review_id}, exc_info=True)
            await self._fail(review_id, "Something went wrong while searching. Try again.")
        # Not reached when the app is closed: the review is then taken up again later.
        if work is not None:
            work.finish()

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
        stopped: list[str] = []
        _stopped.set(stopped)

        first_limit, cited_limit = DEPTHS.get(depth, DEPTHS["quick"])
        first_checks, cited_checks = CHECKED.get(depth, CHECKED["quick"])
        ratings = FirstRatings(partial(self._rate, question, criteria))
        pool = CandidatePool()
        ahead: asyncio.Task[None] | None = None
        searched = False

        async def read_ahead() -> None:
            """Start on the papers OpenAlex found while the slower services are still searching.
            The best ones seldom change after it, and only a small model's ratings are cheap
            enough to have a few of them go unused."""
            best = pool.ranked()[:first_limit]
            trial = await ratings.of(best[:SCREEN_BATCH], lambda _: None)
            if not searched and not all(r.checked for r in trial):
                ratings.begin(best)

        def searching(services: dict[str, ServiceProgress]) -> None:
            nonlocal ahead
            live["services"] = {name: asdict(service) for name, service in services.items()}
            found = services.get("openalex")
            # What is left for the night is asked for once everything is known.
            if ahead is None and found and found.state == "done" and tonight() is None:
                ahead = asyncio.get_running_loop().create_task(read_ahead())
                ahead.add_done_callback(lambda done: done.cancelled() or done.exception())

        def read(count: int) -> None:
            live["read"] = count

        def read_again(count: int) -> None:
            live["rechecked"] += count

        async def rate(candidates: list[Candidate], checks: int) -> list[Rated]:
            rated = await self._rate_and_confirm(ratings, candidates, read)
            # Best first; papers rated the same stay in the order the searches ranked them.
            unsure = sorted((r for r in rated if not r.checked and r.score > 0), key=_best_first)
            live.update(rechecked=0, to_recheck=len(unsure[:checks]))
            return await self._check(question, criteria, rated, unsure[:checks], read_again)

        details: asyncio.Task[None] | None = None
        try:
            _, report = await self._search.search(queries, years, searching, into=pool)
            searched = True
            if not len(pool):
                if report.failed:
                    raise search_unavailable(
                        "Some paper search services didn't answer and the others found nothing.",
                        report,
                    )
                raise NoPapersError(
                    "The searches found no papers. Try a broader question or a wider range of "
                    "years."
                )
            first = pool.ranked()[:first_limit]
            stats = search_counts(report, pool, len(first))
            live.update(read=0, to_read=len(first), rechecked=0, to_recheck=0)
            await self._update(review_id, stats)
            rated = await rate(first, first_checks)
            # The strongest model's ratings go first: every citation followed starts from these.
            seeds = [
                r.candidate.record
                for r in sorted(rated, key=lambda r: (not r.checked, -r.score))
                if r.score >= RELEVANT and not r.candidate.record.retracted
            ]
            # The publishers' details change nothing that comes next, so nothing waits for them
            # until the end.
            worth = [r.candidate for r in rated if r.score >= RELATED]
            details = asyncio.get_running_loop().create_task(self.use_publisher_details(worth))
            if seeds and cited_limit and not stopped:
                live.update(read=0, to_read=0, rechecked=0, to_recheck=0)
                await self._update(review_id, {**stats, "stage": "citations"})
                topic = " ".join([question, *queries])
                screened = CandidatePool()
                for candidate in first:
                    screened.add(candidate.record, "search")
                extra = await self._search.follow_citations(
                    seeds, screened, years, topic, cited_limit, report
                )
                for candidate in extra:
                    # A search may have found it too, further down than the screening reached.
                    earlier = pool.find(candidate.record)
                    if earlier is not None:
                        candidate.sources |= earlier.sources
                live.update(read=0, to_read=len(extra))
                more = await rate(extra, cited_checks)
                rated += more
                worth = [r.candidate for r in more if r.score >= RELATED]
                details = asyncio.get_running_loop().create_task(self._then_details(details, worth))

            papers = [self._paper(review_id, r) for r in rated]
            await self._update(review_id, {**stats, "stage": "themes"})
            themes, _ = await asyncio.gather(self._themes(question, papers), details)
        finally:
            searched = True
            ratings.stop()
            if details is not None:
                details.cancel()
        for paper, result in zip(papers, rated, strict=True):
            paper.record = _saved(result.candidate.record)

        stats |= final_counts(papers, len(pool))
        if stopped:
            stats["stopped"] = stopped[0]
        async with self._sessions() as session:
            review = await session.get(LiteratureReview, review_id)
            if review is None:
                return  # deleted while it ran
            review.status, review.stats, review.themes = "done", stats, themes
            session.add_all(papers)
            await session.commit()

    async def _rate_and_confirm(
        self,
        ratings: FirstRatings,
        candidates: Sequence[Candidate],
        on_read: Callable[[int], None],
    ) -> list[Rated]:
        """The first ratings, and arXiv's word on the titles. The few papers whose title turns out
        to be another's are rated again, which is quicker than having all of them wait for arXiv.
        """
        if tonight() is not None:
            await self._search.confirm_arxiv(candidates)
            return await ratings.of(candidates, on_read)
        reading = asyncio.get_running_loop().create_task(ratings.of(candidates, on_read))
        try:
            await self._search.confirm_arxiv(candidates)
            await reading
        finally:
            reading.cancel()
        return await ratings.of(candidates, on_read)

    async def _then_details(
        self, earlier: asyncio.Task[None], candidates: Sequence[Candidate]
    ) -> None:
        """One after the other, as Crossref limits how often it is asked."""
        await earlier
        await self.use_publisher_details(candidates)

    async def _rate(
        self,
        question: str,
        criteria: Sequence[str],
        batch: Sequence[Candidate],
        *,
        closely: bool = False,
    ) -> list[Rated]:
        request = ScreenRequest(
            question, criteria, [_as_candidate(c) for c in batch], closely=closely
        )
        async with self._slots if tonight() is None else self._night_slots:
            with _noting_a_stop():
                draft = await self._explainer.screen_papers(request)
        ratings: dict[int, PaperRating] = {}
        for rating in draft.ratings:
            if 1 <= rating.number <= len(batch):
                # Before anything uses it, so no citations are followed from a title alone.
                score = within_evidence(rating.score, batch[rating.number - 1].record.abstract)
                held = rating.model_copy(update={"score": score})
                ratings.setdefault(rating.number, held)
        return [
            Rated(c, ratings.get(n), checked=not draft.first_pass or n not in ratings)
            for n, c in enumerate(batch, 1)
        ]

    async def _rate_closely(
        self,
        question: str,
        criteria: Sequence[str],
        candidates: Sequence[Candidate],
        on_read: Callable[[int], None],
    ) -> list[Rated]:
        """The strongest model's ratings."""
        batches = [
            candidates[start : start + SCREEN_BATCH]
            for start in range(0, len(candidates), SCREEN_BATCH)
        ]

        async def one(batch: Sequence[Candidate]) -> list[Rated]:
            rated = await self._rate(question, criteria, batch, closely=True)
            on_read(len(batch))
            return rated

        outcomes = await asyncio.gather(*(one(b) for b in batches), return_exceptions=True)
        errors = [o for o in outcomes if isinstance(o, BaseException)]
        for error in errors:
            if not isinstance(error, AIProviderError):
                raise error
        if batches and len(errors) == len(batches):
            raise errors[0]  # nothing could be rated: say why rather than show an empty review
        rated: list[Rated] = []
        for batch, outcome in zip(batches, outcomes, strict=True):
            rated += outcome if isinstance(outcome, list) else [Rated(c, None) for c in batch]
        return rated

    async def _check(
        self,
        question: str,
        criteria: Sequence[str],
        rated: list[Rated],
        chosen: Sequence[Rated],
        on_read: Callable[[int], None],
    ) -> list[Rated]:
        """``rated``, with the strongest model's rating of the ``chosen`` in place of the first
        one. Where it gives none, the first rating stands and stays marked as such."""
        try:
            again = await self._rate_closely(
                question, criteria, [r.candidate for r in chosen], on_read
            )
        except AIProviderError:
            logger.info("review.check_failed")
            return rated
        better = {id(r.candidate): r for r in again if r.rating is not None}
        return [better.get(id(r.candidate), r) for r in rated]

    async def check_papers(self, review: LiteratureReview, papers: Sequence[ReviewPaper]) -> None:
        """Have the strongest model rate saved papers that only have a first rating. Raises
        AIProviderError when it rates none of them."""
        chosen = [
            Candidate(PaperMetadata.model_validate(p.record), set(p.sources), found_by=p.found_by)
            for p in papers
        ]
        rated = await self._rate_closely(review.question, review.criteria, chosen, lambda _: None)
        for paper, result in zip(papers, rated, strict=True):
            if result.rating is not None:
                set_rating(paper, result.rating)
                paper.checked = True

    async def use_publisher_details(self, candidates: Sequence[Candidate]) -> None:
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

    def _paper(self, review_id: str, rated: Rated) -> ReviewPaper:
        candidate, record = rated.candidate, rated.candidate.record
        paper = ReviewPaper(
            review_id=review_id,
            record=_saved(record),
            sources=sorted(candidate.sources),
            found_by=candidate.found_by,
            score=None,
            checked=rated.checked,
            # Papers found by citations are scored on another scale; among equal ratings they
            # come after the ones the searches found.
            search_score=candidate.score * (0.01 if candidate.found_by == "citations" else 1),
            reason="",
            quote="",
            theme="",
        )
        if rated.rating is not None:
            set_rating(paper, rated.rating)
        return paper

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
            with _noting_a_stop():
                draft = await self._explainer.map_themes(request)
        except AIProviderError:
            logger.info("review.themes_failed")
            return []
        return set_themes(draft.themes, dict(enumerate(chosen, 1)))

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
