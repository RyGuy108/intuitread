"""Reading maps: papers on a topic, in the order to read them.

The papers come from real literature searches (Semantic Scholar first, then OpenAlex when a key
is set, then arXiv), never from the model's memory. The model only picks from those records and
puts them in order, and a pick that is not one of the records is dropped. Without a model (demo
mode) the most cited records are taken, oldest first.
"""

import asyncio
import logging
import re
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field

from app.ai.base import Explainer, Level, MapCandidate, ReadingMapRequest
from app.domain.paper import PaperMetadata
from app.providers.base import PaperNotFoundError, ProviderResponseError
from app.services.paper_check import (
    CheckedPaper,
    LibraryEntry,
    library_owner,
    normalize_title,
)

logger = logging.getLogger(__name__)

TopicSearch = Callable[[str, int], Awaitable[list[PaperMetadata]]]

# How many records to show the model. Enough to choose a path from; few enough to stay cheap.
CANDIDATE_LIMIT = 30
MIN_PAPERS = 2
MAX_PAPERS = 12


class NoResultsError(LookupError):
    """No search service found papers on the topic."""


class SearchUnavailableError(RuntimeError):
    """Every search service failed, so nothing could be looked up."""


@dataclass
class MapPreview:
    papers: list[CheckedPaper]
    # Which services the candidates came from, for the "Found with …" line.
    sources: list[str] = field(default_factory=list)
    candidates: int = 0


class ReadingMapFinder:
    def __init__(
        self,
        sources: Sequence[tuple[str, TopicSearch]],
        *,
        doi_import: bool,
        timeout: float = 20.0,
    ) -> None:
        self._sources = list(sources)
        self._doi_import = doi_import
        self._timeout = timeout

    async def candidates(self, topic: str) -> tuple[list[tuple[str, PaperMetadata]], list[str]]:
        """Records on the topic from every service that answers, best first, duplicates merged."""
        results = await asyncio.gather(
            *(self._search(name, run, topic) for name, run in self._sources)
        )
        if all(found is None for found in results):
            raise SearchUnavailableError(
                "Couldn't reach the paper search services. Try again in a minute."
            )
        merged: list[tuple[str, PaperMetadata]] = []
        keys: set[str] = set()
        used: list[str] = []
        # Interleave the services' rankings so one service's oddities don't crowd out the rest.
        lists = [
            (name, found or []) for (name, _), found in zip(self._sources, results, strict=True)
        ]
        for rank in range(CANDIDATE_LIMIT):
            for name, found in lists:
                if rank >= len(found) or len(merged) >= CANDIDATE_LIMIT:
                    continue
                record = found[rank]
                key = _key(record)
                if key in keys:
                    continue
                keys.add(key)
                merged.append((name, record))
                if name not in used:
                    used.append(name)
        if not merged:
            raise NoResultsError(f"No papers found on “{topic}”. Try fewer or broader words.")
        return merged, used

    async def preview(
        self,
        explainer: Explainer,
        topic: str,
        count: int,
        level: Level,
        library: Sequence[LibraryEntry],
    ) -> MapPreview:
        found, used = await self.candidates(topic)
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
                for _, r in found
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
            source, record = found[pick.number - 1]
            papers.append(self._checked(source, record, pick.reason, library))
            if len(papers) == count:
                break
        return MapPreview(papers=papers, sources=used, candidates=len(found))

    def _checked(
        self, source: str, record: PaperMetadata, reason: str, library: Sequence[LibraryEntry]
    ) -> CheckedPaper:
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
            source=source,
            reason=reason,
            link=self._link(record),
            library_paper_id=library_owner(library, record),
        )

    def _link(self, record: PaperMetadata) -> str | None:
        if record.arxiv_id:
            return record.arxiv_id
        if record.doi and self._doi_import:
            return f"https://doi.org/{record.doi}"
        return record.pdf_url

    async def _search(self, name: str, run: TopicSearch, topic: str) -> list[PaperMetadata] | None:
        try:
            return await asyncio.wait_for(run(topic, CANDIDATE_LIMIT), self._timeout)
        except PaperNotFoundError:
            return []
        except (ProviderResponseError, TimeoutError):
            logger.info("reading_map.source_failed", extra={"source": name})
            return None


def _key(record: PaperMetadata) -> str:
    if record.arxiv_id:
        return f"arxiv:{re.sub(r'v\d+$', '', record.arxiv_id).lower()}"
    if record.doi:
        return f"doi:{record.doi.lower()}"
    return f"title:{normalize_title(record.title)}"
