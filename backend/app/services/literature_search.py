"""Finds candidate papers for a literature review in the search services researchers already use.

Nothing here comes from a model's memory: every candidate is a record from OpenAlex, Semantic
Scholar or arXiv. Several searches run in each service, their rankings are fused, and records of
the same paper are merged. A second pass follows citations from the best papers found, which
catches relevant work that words the question differently.
"""

import asyncio
import logging
import math
import re
from collections import Counter
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field, replace

from app.domain.paper import PaperMetadata
from app.providers.arxiv import STOP_WORDS, ArxivProvider
from app.providers.base import PaperNotFoundError, ProviderResponseError
from app.providers.datacite import DataCiteProvider
from app.providers.openalex import MAX_IDS, OpenAlexProvider
from app.providers.semantic_scholar import SemanticScholarProvider
from app.services.paper_check import normalize_title, title_match

logger = logging.getLogger(__name__)

Years = tuple[int | None, int | None]

# Reciprocal rank fusion: a paper scores 1 / (RANK_OFFSET + rank) for every list it is in.
RANK_OFFSET = 20
PER_QUERY = 50
MOST_CITED_PER_QUERY = 25
# Most-cited lists are for landmark papers; they carry more off-topic ones, so they count less.
MOST_CITED_WEIGHT = 0.5
# arXiv asks for one request every three seconds, and OpenAlex has most of arXiv anyway.
ARXIV_QUERIES = 3
ARXIV_PAUSE = 3.0
SCHOLAR_PAUSE = 1.1
# With fewer candidates than this, search again inside the papers' full text.
TOO_FEW = 10
SEEDS = 15
GIVE_UP_AFTER = 2
# How much a tenfold difference in citations lifts a paper among equally good matches.
CITATION_LIFT = 0.15
# A paper cited by this many of the other candidates gets the full lift for being central.
CENTRAL_AT = 10
CENTRAL_LIFT = 1.0
CITING_PER_SEED = 50
# A title less like arXiv's own than this is another paper's, not a reworded one.
SAME_TITLE = 0.5
ARXIV_IDS_PER_REQUEST = 100
# How long to wait for arXiv, and then for DataCite, which is asked about each paper by itself.
CONFIRM_SECONDS = 8.0
DATACITE_SECONDS = 12.0
DATACITE_AT_ONCE = 20


class SearchUnavailableError(RuntimeError):
    """Every search service failed, so nothing could be looked up."""


@dataclass
class Candidate:
    record: PaperMetadata
    sources: set[str] = field(default_factory=set)
    score: float = 0.0
    found_by: str = "search"
    # How many of the closest matches cite it, when counted (reading maps).
    cited_here: int = 0


@dataclass
class SearchReport:
    """What the searches did, for "How this search was done"."""

    # Records each service returned, before merging. A service that never answered is left out.
    found: dict[str, int] = field(default_factory=dict)
    # Services that failed for at least one search.
    failed: list[str] = field(default_factory=list)
    # Why, and what to do about it, for those that said.
    problems: dict[str, str] = field(default_factory=dict)
    # Records found by each query, over all services.
    per_query: list[int] = field(default_factory=list)


@dataclass
class ServiceProgress:
    """How far the searches in one service are, for the reader waiting on them."""

    # "searching", then "done", or "failed" when it answered none of the searches.
    state: str = "searching"
    # The search it is running now.
    query: str = ""
    # Records returned so far.
    found: int = 0


# Called with every service's progress each time one of them moves on.
SearchWatcher = Callable[[dict[str, ServiceProgress]], None]


class CandidatePool:
    """Candidates with records of the same paper merged: by arXiv ID, DOI, OpenAlex ID or title."""

    def __init__(self) -> None:
        self._by_key: dict[str, Candidate] = {}
        self._all: list[Candidate] = []

    def add(self, record: PaperMetadata, source: str, score: float = 0.0) -> Candidate:
        record = _with_arxiv_id(record)
        matches: list[Candidate] = []
        for key in paper_keys(record):
            match = self._by_key.get(key)
            if match is not None and match not in matches and _same_era(match.record, record, key):
                matches.append(match)
        if not matches:
            candidate = Candidate(record)
            self._all.append(candidate)
        else:
            candidate = matches[0]
            candidate.record = merge_records(candidate.record, record)
            # The new record can show that two candidates were one paper all along.
            for other in matches[1:]:
                candidate.record = merge_records(candidate.record, other.record)
                candidate.sources |= other.sources
                candidate.score += other.score
                self._all.remove(other)
                for key, owner in list(self._by_key.items()):
                    if owner is other:
                        self._by_key[key] = candidate
        candidate.sources.add(source)
        candidate.score += score
        for key in paper_keys(candidate.record):
            self._by_key.setdefault(key, candidate)
        return candidate

    def find(self, record: PaperMetadata) -> Candidate | None:
        for key in paper_keys(_with_arxiv_id(record)):
            match = self._by_key.get(key)
            if match is not None and _same_era(match.record, record, key):
                return match
        return None

    def __contains__(self, record: PaperMetadata) -> bool:
        return self.find(record) is not None

    def __len__(self) -> int:
        return len(self._all)

    def ranked(self) -> list[Candidate]:
        """Best first: how well the searches ranked it, lifted a little by how cited it is, so
        that among good matches the papers a field relies on are not left unread."""

        # A paper that many of the others cite is one the field builds on.
        cited_here: Counter[str] = Counter()
        for candidate in self._all:
            cited_here.update(set(candidate.record.references))

        def rank(candidate: Candidate) -> float:
            record = candidate.record
            cited = math.log10(1 + (record.citation_count or 0))
            central = min(1.0, cited_here[record.openalex_id or ""] / CENTRAL_AT)
            return -candidate.score * (1 + CITATION_LIFT * cited) * (1 + CENTRAL_LIFT * central)

        return sorted(self._all, key=rank)


def paper_keys(record: PaperMetadata) -> list[str]:
    keys: list[str] = []
    if record.arxiv_id:
        keys.append(f"arxiv:{re.sub(r'v\d+$', '', record.arxiv_id).lower()}")
    if record.doi:
        keys.append(f"doi:{record.doi.lower()}")
    if record.openalex_id:
        keys.append(f"openalex:{record.openalex_id}")
    title = normalize_title(record.title)
    if len(title.split()) >= 3:  # "Introduction" is the title of a great many works
        keys.append(f"title:{title}")
    return keys


def _same_era(a: PaperMetadata, b: PaperMetadata, key: str) -> bool:
    """Two records with one title are one paper only if their years are close (a preprint and
    its journal version), not a yearly report or a reused title."""
    if not key.startswith("title:") or a.year is None or b.year is None:
        return True
    return abs(a.year - b.year) <= 3


def _with_arxiv_id(record: PaperMetadata) -> PaperMetadata:
    match = re.fullmatch(r"10\.48550/arxiv\.(.+)", record.doi or "", re.IGNORECASE)
    if match is None or record.arxiv_id:
        return record
    return record.model_copy(update={"arxiv_id": match.group(1)})


def _is_preprint(record: PaperMetadata) -> bool:
    if (record.doi or "").lower().startswith("10.48550/"):
        return True
    return not record.doi and (not record.venue or "arxiv" in record.venue.lower())


def merge_records(a: PaperMetadata, b: PaperMetadata) -> PaperMetadata:
    """One record of a paper from two. The published version's details win over a preprint's."""
    first, second = (b, a) if _is_preprint(a) and not _is_preprint(b) else (a, b)
    # Follow citations from whichever OpenAlex record has the most of them.
    linked = max((a, b), key=lambda r: (r.openalex_id is not None, r.citation_count or 0))
    counts = [r.citation_count for r in (a, b) if r.citation_count is not None]
    return first.model_copy(
        update={
            "authors": first.authors or second.authors,
            "year": first.year or second.year,
            "venue": first.venue or second.venue,
            "abstract": first.abstract or second.abstract,
            "doi": first.doi or second.doi,
            "arxiv_id": first.arxiv_id or second.arxiv_id,
            "landing_page_url": first.landing_page_url or second.landing_page_url,
            "pdf_url": first.pdf_url or second.pdf_url,
            "citation_count": max(counts) if counts else None,
            "openalex_id": linked.openalex_id,
            "references": tuple(dict.fromkeys((*a.references, *b.references))),
            "retracted": a.retracted or b.retracted,
        }
    )


class LiteratureSearch:
    def __init__(
        self,
        *,
        openalex: OpenAlexProvider,
        scholar: SemanticScholarProvider,
        arxiv: ArxivProvider,
        datacite: DataCiteProvider | None = None,
        time_limit: float = 40.0,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._openalex = openalex
        self._scholar = scholar
        self._arxiv = arxiv
        self._datacite = datacite
        # A service that is slow to answer is cut off here; what it already found is kept.
        self._time_limit = time_limit
        self._sleep = sleep

    async def search(
        self,
        queries: Sequence[str],
        years: Years,
        watch: SearchWatcher | None = None,
        *,
        into: CandidatePool | None = None,
    ) -> tuple[CandidatePool, SearchReport]:
        """Run every query in every service and fuse the rankings, duplicates merged. ``into`` is
        the pool to fill, for a caller that wants to look at it before every service is done."""
        pool = CandidatePool() if into is None else into
        report = SearchReport(per_query=[0] * len(queries))
        answered: set[str] = set()
        progress: dict[str, ServiceProgress] = {}
        # OpenAlex runs two lists of searches at once; it is done when both are.
        running: Counter[str] = Counter()

        def tell(source: str, state: str, query: str = "") -> None:
            progress[source] = ServiceProgress(state, query, report.found.get(source, 0))
            if watch is not None:
                watch({name: replace(service) for name, service in progress.items()})

        async def run(
            source: str,
            jobs: Sequence[tuple[int, float, Callable[[], Awaitable[list[PaperMetadata]]]]],
            pause: float,
        ) -> None:
            running[source] += 1
            try:
                async with asyncio.timeout(self._time_limit):
                    failures = 0
                    for position, (query, weight, job) in enumerate(jobs):
                        if failures == GIVE_UP_AFTER:
                            break  # it is down or throttling: don't hold the review up
                        if position and pause:
                            await self._sleep(pause)
                        tell(source, "searching", queries[query])
                        try:
                            records = await job()
                        except PaperNotFoundError:
                            records = []
                        except ProviderResponseError as error:
                            _note_failure(report, source, error)
                            failures += 1
                            continue
                        failures = 0
                        answered.add(source)
                        report.found[source] = report.found.get(source, 0) + len(records)
                        report.per_query[query] += len(records)
                        for rank, record in enumerate(records):
                            if in_years(record, years):
                                pool.add(record, source, weight / (RANK_OFFSET + rank))
            except TimeoutError:
                _note_failure(report, source)
            running[source] -= 1
            if not running[source]:
                tell(source, "done" if source in answered else "failed")

        def best(query: str) -> Callable[[], Awaitable[list[PaperMetadata]]]:
            return lambda: self._openalex.search_papers(query, limit=PER_QUERY, years=years)

        def landmarks(query: str) -> Callable[[], Awaitable[list[PaperMetadata]]]:
            return lambda: self._openalex.search_papers(
                query, limit=MOST_CITED_PER_QUERY, years=years, most_cited=True
            )

        def full_text(query: str) -> Callable[[], Awaitable[list[PaperMetadata]]]:
            return lambda: self._openalex.search_papers(
                query, limit=PER_QUERY, years=years, full_text=True
            )

        def scholar(query: str) -> Callable[[], Awaitable[list[PaperMetadata]]]:
            # Semantic Scholar finds nothing for a hyphenated word.
            plain = query.replace("-", " ").replace('"', " ")
            return lambda: self._scholar.search_topic(plain, limit=PER_QUERY, years=years)

        def arxiv(query: str) -> Callable[[], Awaitable[list[PaperMetadata]]]:
            return lambda: self._arxiv.search_topic(query, limit=PER_QUERY, years=years)

        numbered = list(enumerate(queries))
        await asyncio.gather(
            run("openalex", [(i, 1.0, best(q)) for i, q in numbered], 0),
            run("openalex", [(i, MOST_CITED_WEIGHT, landmarks(q)) for i, q in numbered], 0),
            run("semantic_scholar", [(i, 1.0, scholar(q)) for i, q in numbered], SCHOLAR_PAUSE),
            run("arxiv", [(i, 1.0, arxiv(q)) for i, q in numbered[:ARXIV_QUERIES]], ARXIV_PAUSE),
        )
        if not answered:
            raise search_unavailable("Couldn't reach the paper search services.", report)
        if len(pool) < TOO_FEW:
            await run("openalex", [(i, 0.5, full_text(q)) for i, q in numbered], 0)
        return pool, report

    async def follow_citations(
        self,
        seeds: Sequence[PaperMetadata],
        known: CandidatePool,
        years: Years,
        topic: str,
        limit: int,
        report: SearchReport,
    ) -> list[Candidate]:
        """Papers the seeds cite, and papers that cite them, that are not in ``known`` (the ones
        already screened). Those linked to several seeds and on the topic come first. Failures
        are added to ``report``."""
        resolved = await self._with_openalex_ids(list(seeds)[:SEEDS], report)
        links: Counter[str] = Counter()
        for seed in resolved:
            links.update(set(seed.references))
        records: dict[str, PaperMetadata] = {}

        async def citing(seed: PaperMetadata) -> None:
            if not seed.openalex_id:
                return
            for record in await self._openalex.citing(seed.openalex_id, limit=CITING_PER_SEED):
                if record.openalex_id:
                    records[record.openalex_id] = record

        async def referenced() -> None:
            ids = [i for i, _ in links.most_common(2 * MAX_IDS)]
            for start in range(0, len(ids), MAX_IDS):
                for record in await self._openalex.by_ids(ids[start : start + MAX_IDS]):
                    if record.openalex_id:
                        records[record.openalex_id] = record

        outcomes = await asyncio.gather(
            referenced(), *(citing(s) for s in resolved), return_exceptions=True
        )
        for outcome in outcomes:
            if isinstance(outcome, ProviderResponseError):
                _note_failure(report, "openalex", outcome)
            elif isinstance(outcome, BaseException):
                raise outcome

        seed_ids = {s.openalex_id for s in resolved if s.openalex_id}
        words = topic_words(topic)
        fresh = CandidatePool()
        for key, record in records.items():
            if record in known or not in_years(record, years):
                continue
            linked = links[key] + len(seed_ids & set(record.references))
            text = normalize_title(f"{record.title} {record.abstract or ''}")
            shared = sum(word in text for word in words) / len(words) if words else 0.0
            # The seeds' shared toolkit (an optimizer, a dataset) is linked to all of them, so
            # being on topic counts for as much as being well linked.
            candidate = fresh.add(record, "openalex", linked / max(1, len(resolved)) + shared)
            candidate.found_by = "citations"
        return fresh.ranked()[:limit]

    async def confirm_arxiv(self, candidates: Sequence[Candidate]) -> None:
        """Correct records that carry another paper's title. OpenAlex sometimes attaches a wrong
        title and abstract to an arXiv ID; arXiv's own record settles it. arXiv's API often turns
        callers away, and then its records at DataCite are used. When neither answers, the records
        stay as they are."""
        by_id: dict[str, Candidate] = {}
        for candidate in candidates:
            arxiv_id = candidate.record.arxiv_id
            if arxiv_id:
                by_id[re.sub(r"v\d+$", "", arxiv_id).lower()] = candidate
        ids = list(by_id)
        try:
            async with asyncio.timeout(CONFIRM_SECONDS):
                for start in range(0, len(ids), ARXIV_IDS_PER_REQUEST):
                    if start:
                        await self._sleep(ARXIV_PAUSE)
                    batch = ids[start : start + ARXIV_IDS_PER_REQUEST]
                    for official in await self._arxiv.by_ids(batch):
                        found = by_id.get((official.arxiv_id or "").lower())
                        if found is not None:
                            _use_official(found, official)
            return
        except (ProviderResponseError, TimeoutError):
            logger.info("review.arxiv_check_failed")
        if self._datacite is None:
            return
        datacite, slots = self._datacite, asyncio.Semaphore(DATACITE_AT_ONCE)

        async def settle(arxiv_id: str) -> None:
            async with slots:
                try:
                    _use_official(by_id[arxiv_id], await datacite.by_arxiv_id(arxiv_id))
                except (PaperNotFoundError, ProviderResponseError):
                    logger.info("review.datacite_check_failed")

        try:
            async with asyncio.timeout(DATACITE_SECONDS):  # those settled by then are kept
                await asyncio.gather(*(settle(i) for i in ids))
        except TimeoutError:
            logger.info("review.datacite_check_timed_out")

    async def _with_openalex_ids(
        self, seeds: list[PaperMetadata], report: SearchReport
    ) -> list[PaperMetadata]:
        missing = {
            (s.doi or f"10.48550/arxiv.{s.arxiv_id}").lower(): s
            for s in seeds
            if not s.openalex_id and (s.doi or s.arxiv_id)
        }
        if not missing:
            return seeds
        try:
            found = await self._openalex.by_dois(list(missing))
        except ProviderResponseError as error:
            _note_failure(report, "openalex", error)
            return seeds
        by_doi = {r.doi: r for r in found if r.doi}
        replaced = {id(seed): by_doi[doi] for doi, seed in missing.items() if doi in by_doi}
        return [replaced.get(id(seed), seed) for seed in seeds]


def _use_official(candidate: Candidate, official: PaperMetadata) -> None:
    if title_match(official.title, candidate.record.title) < SAME_TITLE:
        candidate.record = candidate.record.model_copy(
            update={
                "title": official.title,
                "authors": official.authors,
                "year": official.year,
                "abstract": official.abstract,
            }
        )


def search_unavailable(what: str, report: SearchReport) -> SearchUnavailableError:
    advice = list(report.problems.values())
    if len(advice) < len(report.failed):  # at least one gave no lasting reason
        advice.append("Try again in a minute.")
    return SearchUnavailableError(" ".join([what, *advice]))


def _note_failure(
    report: SearchReport, source: str, error: ProviderResponseError | None = None
) -> None:
    logger.info("review.source_failed", extra={"source": source})
    if source not in report.failed:
        report.failed.append(source)
    if error is not None and error.advice:
        report.problems[source] = error.advice


def in_years(record: PaperMetadata, years: Years) -> bool:
    if record.year is None:
        return not any(years)
    return (years[0] or 0) <= record.year <= (years[1] or 9999)


def topic_words(text: str) -> set[str]:
    """The text's content words, cut to their first letters so "learn" matches "learning"."""
    words = normalize_title(text).split()
    return {w[:6] for w in words if len(w) > 2 and w not in STOP_WORDS}
