"""Finding the library's own copy of a work that a reference list names. No AI is involved."""

import re
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from functools import cached_property
from operator import itemgetter

from app.db.models import Paper, TeamPaper
from app.domain.letters import plain_letters
from app.services.cross_paper import surname
from app.services.review_export import cite_key

MIN_TITLE = 12
# A title that was shortened or got a new subtitle is still known by how it starts.
TITLE_START = 40
DOI = re.compile(r"10\.\d{4,9}/[^\s\"{}<>]+")
ARXIV = re.compile(r"\b(\d{4}\.\d{4,5})(?:v\d+)?\b")


@dataclass(frozen=True)
class Record:
    """What the library knows a paper by."""

    id: str
    title: str
    authors: tuple[str, ...]
    year: int | None
    cite_key: str | None = None
    doi: str | None = None
    arxiv_id: str | None = None

    @cached_property
    def squashed(self) -> str:
        return squash(self.title)

    @cached_property
    def surnames(self) -> tuple[str, ...]:
        return tuple(_last_word(surname(author)) for author in self.authors if author.strip())

    @cached_property
    def key(self) -> str:
        record = {"title": self.title, "authors": list(self.authors), "year": self.year}
        return cite_key(record).lower()


def record_of(paper: Paper | TeamPaper) -> Record:
    return Record(
        paper.id,
        paper.title,
        tuple(paper.authors),
        paper.year,
        paper.cite_key,
        paper.doi,
        paper.arxiv_id,
    )


def squash(text: str) -> str:
    """Letters and digits only, so that line breaks, hyphens, accents and braces make no
    difference."""
    return re.sub(r"[^a-z0-9]", "", plain_letters(text).lower())


def _last_word(name: str) -> str:
    """ "van der Maaten" and "Maaten" are the same person."""
    return squash((name.split() or [""])[-1])


class Shelf:
    """The library, laid out to find its copy of a work without going through every paper."""

    def __init__(self, library: Sequence[Record]) -> None:
        self._by_id: dict[str, tuple[int, Record]] = {}
        self._by_opening: dict[str, list[Record]] = defaultdict(list)
        for place, record in enumerate(library):
            if record.doi:
                self._by_id.setdefault(record.doi.lower(), (place, record))
            if record.arxiv_id:
                self._by_id.setdefault(record.arxiv_id.split("v")[0], (place, record))
            if len(record.squashed) >= MIN_TITLE:
                self._by_opening[record.squashed[:MIN_TITLE]].append(record)

    def copy_of(self, entry: str) -> Record | None:
        """The library's copy of the work that an entry of a reference list names."""
        ids = [doi.rstrip(".,;)").lower() for doi in DOI.findall(entry)] + ARXIV.findall(entry)
        named = [self._by_id[name] for name in ids if name in self._by_id]
        if named:
            return min(named, key=itemgetter(0))[1]
        plain = squash(entry)
        openings = {plain[at : at + MIN_TITLE] for at in range(len(plain) - MIN_TITLE + 1)}
        titled = [
            record
            for opening in openings & self._by_opening.keys()
            for record in self._by_opening[opening]
            if _titled(record, plain)
        ]
        # "Layer Normalization" is also in "On Layer Normalization in the Transformer".
        return max(titled, key=lambda r: len(r.squashed), default=None)


def _titled(record: Record, squashed: str) -> bool:
    title = record.squashed
    return len(title) >= MIN_TITLE and title[:TITLE_START] in squashed
