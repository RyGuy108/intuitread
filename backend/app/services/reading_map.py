"""Reading maps: papers on a topic, in the order to read them.

The papers come from the same search as literature reviews: the model words the topic as several
searches, which run in OpenAlex, Semantic Scholar and arXiv, and the citations of the best matches
are followed. A map is for learning a field, so the papers the field cites most are put forward
beside the closest matches. The model then only picks from those records and puts them in order;
a pick that is not one of the records is dropped. Without a model (demo mode) the most cited of
the closest matches are taken, oldest first.
"""

from collections.abc import Sequence
from dataclasses import dataclass, field

from app.ai.base import Explainer, Level, MapCandidate, ReadingMapRequest, ReviewPlanRequest
from app.domain.paper import PaperMetadata
from app.services.literature_review import clean_queries
from app.services.literature_search import Candidate, LiteratureSearch, SearchUnavailableError
from app.services.paper_check import CheckedPaper, LibraryEntry, import_link, library_owner

# How many records to show the model: the closest matches, then the most cited of the rest.
CANDIDATE_LIMIT = 60
CLOSEST = 25
# Papers ranked below this in the search are too far off the topic, however cited they are.
ON_TOPIC = 100
# Citations are followed from this many of the closest matches, for up to this many papers.
SEEDS = 12
FROM_CITATIONS = 40
MIN_PAPERS = 2
MAX_PAPERS = 12


class NoResultsError(LookupError):
    """No search service found papers on the topic."""


@dataclass
class MapPreview:
    papers: list[CheckedPaper]
    # Which services the candidates came from, for the "Found with …" line.
    sources: list[str] = field(default_factory=list)
    candidates: int = 0


class ReadingMapFinder:
    def __init__(self, search: LiteratureSearch) -> None:
        self._search = search

    async def candidates(
        self, topic: str, queries: Sequence[str]
    ) -> tuple[list[Candidate], list[str], int]:
        """Papers to choose from, closest matches first, with the services that found them and
        how many papers the searches turned up in all."""
        years = (None, None)
        pool, report = await self._search.search(queries, years)
        if not len(pool):
            if report.failed:
                raise SearchUnavailableError(
                    "Some paper search services didn't answer and the others found nothing. "
                    "Try again in a minute."
                )
            raise NoResultsError(f"No papers found on “{topic}”. Try fewer or broader words.")
        ranked = pool.ranked()
        cited = await self._search.follow_citations(
            [c.record for c in ranked[:SEEDS]], pool, years, topic, FROM_CITATIONS
        )
        # A field's core papers often word the topic differently (or came before its name), so
        # they rank low in a search however central they are.
        landmarks = sorted(
            [*ranked[CLOSEST:ON_TOPIC], *cited], key=lambda c: -(c.record.citation_count or 0)
        )
        chosen = [*ranked[:CLOSEST], *landmarks][:CANDIDATE_LIMIT]
        return chosen, [name for name, count in report.found.items() if count], len(pool)

    async def preview(
        self,
        explainer: Explainer,
        topic: str,
        count: int,
        level: Level,
        library: Sequence[LibraryEntry],
    ) -> MapPreview:
        plan = await explainer.plan_review(ReviewPlanRequest(topic))
        # The reader's own words are always one of the searches.
        queries = clean_queries([topic, *plan.queries], topic)
        found, used, total = await self.candidates(topic, queries)
        request = ReadingMapRequest(
            topic=topic,
            candidates=[
                MapCandidate(
                    title=r.title,
                    authors=r.authors,
                    year=r.year,
                    abstract=r.abstract or "",
                    citation_count=r.citation_count,
                )
                for r in (c.record for c in found)
            ],
            count=count,
            level=level,
        )
        draft = await explainer.reading_map(request)
        papers: list[CheckedPaper] = []
        seen: set[int] = set()
        for pick in draft.picks:
            if not 1 <= pick.number <= len(found) or pick.number in seen:
                continue  # not one of the records: never shown
            seen.add(pick.number)
            papers.append(_checked(found[pick.number - 1], pick.reason, library))
            if len(papers) == count:
                break
        return MapPreview(papers=papers, sources=used, candidates=total)


def _checked(candidate: Candidate, reason: str, library: Sequence[LibraryEntry]) -> CheckedPaper:
    record: PaperMetadata = candidate.record
    return CheckedPaper(
        title=record.title,
        authors=list(record.authors),
        year=record.year,
        venue=record.venue,
        abstract=record.abstract,
        arxiv_id=record.arxiv_id,
        doi=record.doi,
        url=record.landing_page_url
        or (f"https://arxiv.org/abs/{record.arxiv_id}" if record.arxiv_id else None)
        or (f"https://doi.org/{record.doi}" if record.doi else None),
        source=min(candidate.sources),
        reason=reason,
        link=import_link(record),
        library_paper_id=library_owner(library, record),
    )
