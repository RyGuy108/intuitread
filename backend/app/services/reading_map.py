"""Reading maps: papers on a topic, in the order to read them.

The papers come from the same search as literature reviews: the model words the topic as several
searches, which run in OpenAlex, Semantic Scholar and arXiv, and the citations of the best matches
are followed. A map is for learning a field, so the papers the field cites most are put forward
beside the closest matches, and retracted papers are left out. The model then only picks from those
records and puts them in order; a pick that is not one of the records is dropped. The foundational
papers it passed over are listed under the map, so the reader can add them. Without a model
(demo mode) the most cited of the closest matches are taken, oldest first.
"""

import asyncio
import math
from collections import Counter
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field, replace
from typing import Any

from app.ai.base import Explainer, Level, MapCandidate, ReadingMapRequest, ReviewPlanRequest
from app.services.literature_review import clean_queries
from app.services.literature_search import (
    Candidate,
    LiteratureSearch,
    SearchReport,
    ServiceProgress,
    search_unavailable,
    topic_words,
)
from app.services.paper_check import (
    CheckedPaper,
    LibraryEntry,
    from_record,
    normalize_title,
)

# How many records to show the model: the closest matches, then the rest by how much of a
# landmark each is on the topic.
CANDIDATE_LIMIT = 60
CLOSEST = 25
# Papers ranked below this in the search are too far off the topic, unless those above cite them.
ON_TOPIC = 100
# Citations are followed from this many of the closest matches, for up to this many papers.
SEEDS = 12
FROM_CITATIONS = 150
# A paper cited by this many of the closest ON_TOPIC matches is one the field builds on.
CENTRAL_AT = 15
CENTRAL_WEIGHT = 2.0
# Foundational papers the model left out are offered beside the map, up to this many.
LEFT_OUT = 6
# To be one, a paper must be cited by this many of the closest matches and be about the topic, not
# only a tool its papers share: this much of one of the searches is in its title and abstract.
FOUNDATION_AT = 5
ABOUT_AT = 0.75
MIN_PAPERS = 2
MAX_PAPERS = 12


class NoResultsError(LookupError):
    """No search service found papers on the topic."""


@dataclass
class MapPreview:
    papers: list[CheckedPaper]
    # Papers much of the topic builds on that are not among ``papers``.
    left_out: list[CheckedPaper] = field(default_factory=list)
    # Which services the candidates came from, for the "Found with …" line.
    sources: list[str] = field(default_factory=list)
    # Services that failed at least one search, and why, for those that said.
    failed: list[str] = field(default_factory=list)
    problems: dict[str, str] = field(default_factory=dict)
    candidates: int = 0


@dataclass
class MapProgress:
    """What the finder is doing now, for the reader waiting on it."""

    # "planning", "searching", "citations" or "choosing", in that order.
    step: str = "planning"
    queries: list[str] = field(default_factory=list)
    services: dict[str, ServiceProgress] = field(default_factory=dict)
    # Different papers the searches found, and how many of them the picks are made from.
    unique: int | None = None
    shortlist: int | None = None


MapWatcher = Callable[[MapProgress], None]


class ReadingMapFinder:
    def __init__(self, search: LiteratureSearch) -> None:
        self._search = search

    async def candidates(
        self,
        topic: str,
        queries: Sequence[str],
        watch: MapWatcher | None = None,
        *,
        confirmed: bool = True,
    ) -> tuple[list[Candidate], SearchReport, int]:
        """Papers to choose from, closest matches first, with what each service did and how many
        papers the searches turned up in all. Unless they are to be ``confirmed``, their titles
        are still to be checked with arXiv."""
        years = (None, None)
        now = MapProgress("searching", queries=list(queries))

        def tell(**changes: Any) -> None:
            nonlocal now
            now = replace(now, **changes)
            if watch is not None:
                watch(now)

        tell()
        pool, report = await self._search.search(
            queries, years, lambda services: tell(services=services)
        )
        if not len(pool):
            if report.failed:
                raise search_unavailable(
                    "Some paper search services didn't answer and the others found nothing.", report
                )
            raise NoResultsError(f"No papers found on “{topic}”. Try fewer or broader words.")
        tell(step="citations", unique=len(pool))
        ranked = [c for c in pool.ranked() if not c.record.retracted]
        cited = await self._search.follow_citations(
            [c.record for c in ranked[:SEEDS]], pool, years, topic, FROM_CITATIONS, report
        )
        # A field's core papers often word the topic differently (or came before its name), so
        # they rank low in a search however central they are.
        counts = _citations_within(ranked[:ON_TOPIC])
        rest = [
            *ranked[CLOSEST:ON_TOPIC],
            *(c for c in ranked[ON_TOPIC:] if counts[c.record.openalex_id or ""] >= FOUNDATION_AT),
            *(c for c in cited if not c.record.retracted),
        ]
        landmarks = _landmarks_first(rest, ranked[:ON_TOPIC], queries)
        chosen = [*ranked[:CLOSEST], *landmarks][:CANDIDATE_LIMIT]
        for candidate in chosen:
            candidate.cited_here = counts[candidate.record.openalex_id or ""]
        if confirmed:
            await self._search.confirm_arxiv(chosen)
        tell(step="choosing", shortlist=len(chosen))
        return chosen, report, len(pool)

    async def preview(
        self,
        explainer: Explainer,
        topic: str,
        count: int,
        level: Level,
        library: Sequence[LibraryEntry],
        watch: MapWatcher | None = None,
    ) -> MapPreview:
        if watch is not None:
            watch(MapProgress())
        plan = await explainer.plan_review(ReviewPlanRequest(topic))
        # The reader's own words are always one of the searches.
        queries = clean_queries([topic, *plan.queries], topic)
        found, report, total = await self.candidates(topic, queries, watch, confirmed=False)
        request = ReadingMapRequest(
            topic=topic,
            candidates=[as_map_candidate(c) for c in found],
            count=count,
            level=level,
        )
        # The AI chooses while arXiv is asked about the titles, which can take 20 seconds. In the
        # rare case that a title was another paper's, it chooses again.
        choosing = asyncio.get_running_loop().create_task(explainer.reading_map(request))
        try:
            await self._search.confirm_arxiv(found)
            shown = [as_map_candidate(c) for c in found]
            if shown == request.candidates:
                draft = await choosing
            else:
                draft = await explainer.reading_map(replace(request, candidates=shown))
        finally:
            choosing.cancel()
        papers: list[CheckedPaper] = []
        seen: set[int] = set()
        for pick in draft.picks:
            if not 1 <= pick.number <= len(found) or pick.number in seen:
                continue  # not one of the records: never shown
            seen.add(pick.number)
            papers.append(_checked(found[pick.number - 1], pick.reason, library))
            if len(papers) == count:
                break
        rest = [c for n, c in enumerate(found, 1) if n not in seen]
        left_out = [
            _checked(c, f"Cited by {c.cited_here} of the closest matches on this topic.", library)
            for c in foundations(rest, queries)
        ]
        return MapPreview(
            papers=papers,
            left_out=left_out,
            sources=[name for name, count in report.found.items() if count],
            failed=report.failed,
            problems=report.problems,
            candidates=total,
        )


def as_map_candidate(candidate: Candidate) -> MapCandidate:
    record = candidate.record
    return MapCandidate(
        title=record.title,
        authors=record.authors,
        year=record.year,
        abstract=record.abstract or "",
        citation_count=record.citation_count,
        cited_here=candidate.cited_here,
    )


def foundations(papers: Sequence[Candidate], queries: Sequence[str]) -> list[Candidate]:
    """The papers on the topic that most of its other papers build on, most cited there first."""
    searches = _searches(queries)
    core = [c for c in papers if c.cited_here >= FOUNDATION_AT and _about(c, searches) >= ABOUT_AT]
    return sorted(core, key=lambda c: -c.cited_here)[:LEFT_OUT]


def _citations_within(papers: Sequence[Candidate]) -> Counter[str]:
    """How many of these papers cite each work, by its OpenAlex ID."""
    cited_by: Counter[str] = Counter()
    for candidate in papers:
        cited_by.update(set(candidate.record.references))
    return cited_by


def _searches(queries: Sequence[str]) -> list[set[str]]:
    return [words for words in map(topic_words, queries) if words]


def _about(candidate: Candidate, searches: Sequence[set[str]]) -> float:
    """How much of the search it fits best is in its title and abstract, from 0 to 1."""
    text = normalize_title(f"{candidate.record.title} {candidate.record.abstract or ''}")
    return max((sum(w in text for w in s) / len(s) for s in searches), default=1.0)


def _landmarks_first(
    papers: Sequence[Candidate], on_topic: Sequence[Candidate], queries: Sequence[str]
) -> list[Candidate]:
    """Papers the field builds on first. Citations alone would put forward whatever is famous (an
    optimizer, an image classifier), so they count only as far as the paper is cited by the papers
    on the topic, or is itself about one of the searches."""
    cited_by = _citations_within(on_topic)
    searches = _searches(queries)

    def rank(candidate: Candidate) -> float:
        record = candidate.record
        about = _about(candidate, searches)
        central = min(1.0, cited_by[record.openalex_id or ""] / CENTRAL_AT)
        fame = math.log10(10 + (record.citation_count or 0))
        return -fame * (CENTRAL_WEIGHT * central + about**2)

    return sorted(papers, key=rank)


def _checked(candidate: Candidate, reason: str, library: Sequence[LibraryEntry]) -> CheckedPaper:
    return from_record(candidate.record, min(candidate.sources), reason, library)
