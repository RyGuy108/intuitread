"""Checks that papers an AI recommends really exist before IntuitRead offers to add them.

Language models misremember titles and sometimes invent papers outright, so a recommendation is
only a lead. Each one is looked up by title in Semantic Scholar, OpenAlex (when a key is set) and
arXiv, and kept only when a record's title matches closely. The record, not the model, then
supplies the authors, year, abstract and the arXiv ID or DOI used to add the paper.
"""

import asyncio
import difflib
import logging
import re
import unicodedata
from collections.abc import Awaitable, Callable, Iterable, Sequence
from dataclasses import dataclass, field

from pydantic import BaseModel

from app.ai.base import PaperSuggestion
from app.domain.paper import PaperMetadata
from app.providers.base import PaperNotFoundError, ProviderResponseError

logger = logging.getLogger(__name__)

TitleSearch = Callable[[str], Awaitable[list[PaperMetadata]]]

# How close a record's title must be to the suggested one (0-1, after normalizing case,
# accents and punctuation). A title this close matches on its own: it allows a typo or a
# dropped "the", but not an extra word ("Attention Is Not All You Need" scores 0.93 against
# "Attention Is All You Need", and is a different paper).
SURE_TITLE_MATCH = 0.97
# A looser match counts only when the first author's surname is on the record too.
MIN_TITLE_MATCH = 0.9


class CheckedPaper(BaseModel):
    """A recommended paper as a real record describes it."""

    title: str
    authors: list[str] = []
    year: int | None = None
    venue: str | None = None
    abstract: str | None = None
    arxiv_id: str | None = None
    doi: str | None = None
    url: str | None = None
    # Where the record came from: "semantic_scholar", "openalex", "arxiv" or "library".
    source: str
    # Why the AI recommends it.
    reason: str = ""
    # What to import to add it (an arXiv ID, a DOI or a PDF link); None when it can't be added
    # automatically, for example a paywalled paper with no open-access copy.
    link: str | None = None
    # Set when the paper is already in the reader's library.
    library_paper_id: str | None = None


@dataclass(frozen=True)
class LibraryEntry:
    paper_id: str
    title: str
    doi: str | None = None
    arxiv_id: str | None = None
    authors: Sequence[str] = ()
    year: int | None = None


@dataclass
class CheckResult:
    papers: list[CheckedPaper] = field(default_factory=list)
    # Suggested titles no source has a record of: dropped.
    not_found: list[str] = field(default_factory=list)
    # Suggested titles that could not be checked because every source failed: dropped too.
    unchecked: list[str] = field(default_factory=list)


def normalize_title(title: str) -> str:
    text = unicodedata.normalize("NFKD", title)
    text = "".join(c for c in text if not unicodedata.combining(c)).lower()
    return " ".join(re.findall(r"[a-z0-9]+", text))


def title_match(a: str, b: str) -> float:
    left, right = normalize_title(a), normalize_title(b)
    if not left or not right:
        return 0.0
    return difflib.SequenceMatcher(None, left, right).ratio()


def _surname(name: str) -> str:
    parts = normalize_title(name).split()
    return parts[-1] if parts else ""


def is_match(suggestion: PaperSuggestion, record: PaperMetadata) -> bool:
    score = title_match(suggestion.title, record.title)
    if score >= SURE_TITLE_MATCH:
        return True
    surname = _surname(suggestion.first_author)
    if score < MIN_TITLE_MATCH or not surname:
        return False
    return any(surname in normalize_title(author).split() for author in record.authors)


class PaperChecker:
    def __init__(
        self,
        sources: Sequence[tuple[str, TitleSearch]],
        *,
        doi_import: bool,
        concurrency: int = 3,
    ) -> None:
        self._sources = list(sources)
        self._doi_import = doi_import
        self._slots = asyncio.Semaphore(concurrency)
        self._cache: dict[str, tuple[str, PaperMetadata] | None] = {}

    async def check(
        self, suggestions: Iterable[PaperSuggestion], library: Sequence[LibraryEntry]
    ) -> CheckResult:
        wanted: list[PaperSuggestion] = []
        seen: set[str] = set()
        for suggestion in suggestions:
            key = normalize_title(suggestion.title)
            if key and key not in seen:
                seen.add(key)
                wanted.append(suggestion)
        outcomes = await asyncio.gather(*(self._one(s, library) for s in wanted))
        result = CheckResult()
        ids: set[str] = set()
        for suggestion, outcome in zip(wanted, outcomes, strict=True):
            if outcome == "not_found":
                result.not_found.append(suggestion.title)
            elif outcome == "unchecked":
                result.unchecked.append(suggestion.title)
            elif isinstance(outcome, CheckedPaper):
                key = outcome.arxiv_id or outcome.doi or normalize_title(outcome.title)
                if key not in ids:  # two suggestions can resolve to one paper
                    ids.add(key)
                    result.papers.append(outcome)
        return result

    async def _one(
        self, suggestion: PaperSuggestion, library: Sequence[LibraryEntry]
    ) -> CheckedPaper | str:
        owned = _in_library(library, title=suggestion.title)
        if owned is not None:
            return CheckedPaper(
                title=owned.title,
                authors=list(owned.authors),
                year=owned.year,
                source="library",
                reason=suggestion.reason,
                arxiv_id=owned.arxiv_id,
                doi=owned.doi,
                library_paper_id=owned.paper_id,
            )
        found = await self._lookup(suggestion)
        if found is None or isinstance(found, str):
            return found or "not_found"
        source, record = found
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
            reason=suggestion.reason,
            link=self._link(record),
            library_paper_id=library_owner(library, record),
        )

    async def _lookup(self, suggestion: PaperSuggestion) -> tuple[str, PaperMetadata] | str | None:
        key = normalize_title(suggestion.title) + "|" + _surname(suggestion.first_author)
        if key in self._cache:
            return self._cache[key]
        failures = 0
        async with self._slots:
            for name, search in self._sources:
                try:
                    records = await search(suggestion.title)
                except PaperNotFoundError:
                    continue
                except ProviderResponseError:
                    logger.info("paper_check.source_failed", extra={"source": name})
                    failures += 1
                    continue
                match = next((r for r in records if is_match(suggestion, r)), None)
                if match is not None:
                    self._remember(key, (name, match))
                    return name, match
        if self._sources and failures == len(self._sources):
            return "unchecked"  # not cached: a later try may get through
        self._remember(key, None)
        return None

    def _remember(self, key: str, value: tuple[str, PaperMetadata] | None) -> None:
        if len(self._cache) > 2000:
            self._cache.clear()
        self._cache[key] = value

    def _link(self, record: PaperMetadata) -> str | None:
        if record.arxiv_id:
            return record.arxiv_id
        if record.doi and self._doi_import:
            return f"https://doi.org/{record.doi}"
        return record.pdf_url


def _in_library(library: Sequence[LibraryEntry], *, title: str) -> LibraryEntry | None:
    return next((e for e in library if title_match(e.title, title) >= SURE_TITLE_MATCH), None)


def library_owner(library: Sequence[LibraryEntry], record: PaperMetadata) -> str | None:
    for entry in library:
        if record.arxiv_id and entry.arxiv_id == record.arxiv_id:
            return entry.paper_id
        if record.doi and entry.doi and entry.doi.lower() == record.doi.lower():
            return entry.paper_id
    owned = _in_library(library, title=record.title)
    return owned.paper_id if owned else None


def mark_owned(
    papers: Sequence[CheckedPaper], library: Sequence[LibraryEntry]
) -> list[CheckedPaper]:
    """Saved recommendations with "already in your library" brought up to date."""
    marked: list[CheckedPaper] = []
    for paper in papers:
        owner = library_owner(
            library,
            PaperMetadata(title=paper.title, arxiv_id=paper.arxiv_id, doi=paper.doi),
        )
        marked.append(paper.model_copy(update={"library_paper_id": owner}))
    return marked
