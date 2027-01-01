"""Search inside every paper in the library, and in the reader's own notes on them.

No AI is involved. The database finds the pages that have every word; the passages of the papers
that fit best are then cut from those pages, as whole sentences where the page allows it. A
sentence that says what the term means is put first, as that is what someone new to it needs.
"""

import asyncio
import re
from collections import defaultdict
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field, replace
from enum import StrEnum
from functools import lru_cache

from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from app.db.models import Highlight, MarginNote, Paper, PaperPage
from app.domain.search_text import ParsedSearch, Term, fold, search_text, shown_text
from app.services.pdf_text import clean_pages

MAX_PAPERS = 20
# Passages shown for each paper until the reader asks for the rest.
FIRST_PASSAGES = 3
MAX_PASSAGES = 100
SENTENCE_WORDS = 5
# A passage longer than this is cut around the words that were found.
MAX_CHARS = 320

_SENTENCE_END = re.compile(r"[.?!][\"'\u201d\u2019)\]]*\s+(?=[\"'\u201c\u2018(\[]?[A-Z0-9])")
_ABBREVIATION = re.compile(
    r"(?:\b(?i:e\.g|i\.e|et al|cf|vs|figs?|eqs?|secs?|tab|refs?|no|resp|approx|dr|st)|\b[A-Z])$"
)
_REFERENCES = re.compile(
    r"(?im)^[ \t]*(?:\d+\.?\s+)?(?:references|bibliography|literature cited)[^\S\n]*$"
)
_AFTER_REFERENCES = re.compile(
    # "A. Proofs" starts an appendix, "A. Vaswani, N. Shazeer" is one more reference.
    r"(?m)^[ \t]*(?:(?i:appendix|appendices|supplementary|supplemental)\b"
    r"|[A-H]\.?\s+[A-Z][a-z]+\b(?!,|\.|\s+and\s+[A-Z]\b))"
)

# "Pre-training is an important factor" says nothing of what it is.
_NO_MEANING = (
    r"(?:(?:very|more|most|highly|also)\s+)?(?:important|key|essential|critical|crucial|integral|"
    r"central|vital|major|significant|necessary|useful|common|popular|powerful|promising|"
    r"effective|good|great|challeng\w+|difficult|hard|lot|few|bit|part|result|open|active)\b"
)


class Meaning(StrEnum):
    """What a passage says of the term, for someone who is new to it."""

    DEFINITION = "definition"
    ABBREVIATION = "abbreviation"  # what it is short for, or its short form


class PassageKind(StrEnum):
    TEXT = "text"
    REFERENCE = "reference"  # in the paper's list of references
    HIGHLIGHT = "highlight"  # highlighted by the reader, or in a note on a highlight
    NOTE = "note"  # a margin note
    SUMMARY = "summary"  # the reader's own summary of the paper


@dataclass(frozen=True)
class Passage:
    kind: PassageKind
    page_number: int | None
    # The passage in pieces, with whether each is what was searched for.
    parts: list[tuple[str, bool]]
    meaning: Meaning | None = None
    # The highlighted sentence, when it was the note on it that matched.
    quote: str | None = None
    # The highlight or margin note it is from.
    note_id: str | None = None
    # How many of the searched terms are in it, and whether they stand together.
    terms: int = 1
    phrase: bool = False
    # What was typed in capitals is in capitals here.
    same_capitals: bool = True
    cut_start: bool = False
    cut_end: bool = False

    @property
    def text(self) -> str:
        return "".join(text for text, _ in self.parts)

    @property
    def own(self) -> bool:
        return self.kind in (PassageKind.HIGHLIGHT, PassageKind.NOTE, PassageKind.SUMMARY)


@dataclass(frozen=True)
class Page:
    number: int
    text: str
    # Whether it has every term.
    hit: bool


@dataclass
class PaperHits:
    paper_id: str
    passages: list[Passage]
    total: int


@dataclass(frozen=True)
class Scope:
    """Which papers to search. None for all of them."""

    folder_ids: Sequence[str] | None = None
    unfiled: bool = False
    status: str | None = None
    paper_id: str | None = None
    # Only what the reader wrote or marked, or only what the papers say. None for both together.
    own: bool | None = None

    def conditions(self) -> list[ColumnElement[bool]]:
        found: list[ColumnElement[bool]] = []
        if self.paper_id:
            found.append(Paper.id == self.paper_id)
        if self.folder_ids is not None:
            found.append(Paper.folder_id.in_(self.folder_ids))
        if self.unfiled:
            found.append(Paper.folder_id.is_(None))
        if self.status:
            found.append(Paper.reading_status == self.status)
        return found


@dataclass
class LibraryHits:
    papers: list[PaperHits] = field(default_factory=list)
    # Papers with a match, shown or not.
    total_papers: int = 0
    # Papers whose PDF holds no text, such as a scan, and so can't be searched.
    without_text: int = 0


async def search_library(session: AsyncSession, search: ParsedSearch, scope: Scope) -> LibraryHits:
    """The papers that have every term on one page or in the reader's notes, best first."""
    if not search.terms:
        return LibraryHits()
    finder = PassageFinder(search)
    on_page = [_has(term) for term in search.terms]
    together = _has(search.phrase) if search.phrase else on_page[0]
    pages = func.count()
    ranked = (
        []
        if scope.own
        else (
            await session.execute(
                select(PaperPage.paper_id, func.count().over())
                .join(Paper, Paper.id == PaperPage.paper_id)
                .where(*on_page, *scope.conditions())
                .group_by(PaperPage.paper_id)
                .order_by(
                    func.sum(case((together, 1), else_=0)).desc(), pages.desc(), PaperPage.paper_id
                )
                .limit(MAX_PAPERS)
            )
        ).all()
    )
    own = {} if scope.own is False else await _own_passages(session, finder, scope)
    ids = list(dict.fromkeys([*(row[0] for row in ranked), *own]))
    # Papers found by their notes alone come on top of those found by their pages.
    matched = ranked[0][1] if ranked else 0
    paged = {row[0] for row in ranked}
    if own and ranked:
        noted = select(PaperPage.paper_id).distinct().where(PaperPage.paper_id.in_(own), *on_page)
        found = set(await session.scalars(noted))
        matched -= len(found)
        paged |= found
    matched += len(own)

    texts: dict[str, list[Page]] = defaultdict(list)
    # Whole papers, as the references may start pages before a match in them.
    for row in await session.execute(
        select(
            PaperPage.paper_id, PaperPage.page_number, PaperPage.text, and_(*on_page).label("hit")
        )
        .where(PaperPage.paper_id.in_(paged))
        .order_by(PaperPage.paper_id, PaperPage.page_number)
    ):
        texts[row.paper_id].append(Page(row.page_number, row.text, row.hit))

    # Seconds of work for a common word in long books, which must not hold up everyone else.
    passages = await asyncio.to_thread(
        lambda: {
            paper_id: [*mine, *_not_highlighted(finder.in_pages(texts[paper_id]), mine)]
            for paper_id, mine in ((paper_id, own.get(paper_id, [])) for paper_id in ids)
        }
    )
    # When some sentences have every term, those with only a part of them are beside the point.
    # So is Zhe Gan when others write GAN.
    passages = _if_any(passages, lambda p: p.own or p.terms == len(search.terms))
    passages = _if_any(passages, lambda p: p.same_capitals)
    papers = [PaperHits(paper_id, found, len(found)) for paper_id, found in passages.items()]
    matched -= len(ids) - len(papers)
    papers.sort(key=_paper_rank)
    papers = papers[:MAX_PAPERS]
    for paper in papers:
        paper.passages = (
            _in_page_order(paper.passages)[:MAX_PASSAGES]
            if scope.paper_id
            else _in_page_order(sorted(paper.passages, key=_passage_rank)[:FIRST_PASSAGES])
        )
    has_text = select(PaperPage.paper_id).where(PaperPage.search_text != "")
    without_text = await session.scalar(
        select(func.count())
        .select_from(Paper)
        .where(Paper.id.not_in(has_text), *scope.conditions())
    )
    return LibraryHits(papers, matched, without_text or 0)


def _has(term: Term) -> ColumnElement[bool]:
    # The patterns hold only letters, digits and spaces, so nothing in them needs escaping.
    return or_(*(PaperPage.search_text.like(pattern) for pattern in term.patterns()))


async def _own_passages(
    session: AsyncSession, finder: "PassageFinder", scope: Scope
) -> dict[str, list[Passage]]:
    found: dict[str, list[Passage]] = defaultdict(list)
    where = scope.conditions()
    summaries = select(Paper.id, Paper.summary).where(Paper.summary != "", *where)
    for paper in await session.execute(summaries):
        found[paper.id] += finder.in_own(PassageKind.SUMMARY, None, paper.summary)
    highlights = (
        select(
            Highlight.id,
            Highlight.paper_id,
            Highlight.page_number,
            Highlight.quote,
            Highlight.note,
        )
        .join(Paper, Paper.id == Highlight.paper_id)
        .where(*where)
        .order_by(Highlight.page_number, Highlight.created_at)
    )
    for mark in await session.execute(highlights):
        note = finder.in_own(PassageKind.HIGHLIGHT, mark.page_number, mark.note, mark.quote)
        marked = note or finder.in_own(PassageKind.HIGHLIGHT, mark.page_number, mark.quote)
        found[mark.paper_id] += [replace(passage, note_id=mark.id) for passage in marked]
    notes = (
        select(MarginNote.id, MarginNote.paper_id, MarginNote.page_number, MarginNote.text)
        .join(Paper, Paper.id == MarginNote.paper_id)
        .where(*where)
        .order_by(MarginNote.page_number, MarginNote.y)
    )
    for margin in await session.execute(notes):
        written = finder.in_own(PassageKind.NOTE, margin.page_number, margin.text)
        found[margin.paper_id] += [replace(passage, note_id=margin.id) for passage in written]
    return {paper_id: passages for paper_id, passages in found.items() if passages}


def _not_highlighted(passages: Iterable[Passage], own: Sequence[Passage]) -> list[Passage]:
    """The paper's passages, less those listed already because the reader highlighted them."""

    def letters(text: str) -> str:
        return re.sub(r"[\W_]", "", fold(text))

    marked = [
        (p.page_number, letters(p.quote or p.text)) for p in own if p.kind is PassageKind.HIGHLIGHT
    ]
    return [
        p
        for p in passages
        if not any(
            page == p.page_number and (text in letters(p.text) or letters(p.text) in text)
            for page, text in marked
        )
    ]


def _if_any(
    passages: dict[str, list[Passage]], fits: Callable[[Passage], bool]
) -> dict[str, list[Passage]]:
    """Only the passages that fit and their papers, or all of them when none does."""
    fitting = {paper_id: [p for p in found if fits(p)] for paper_id, found in passages.items()}
    kept = {paper_id: found for paper_id, found in fitting.items() if found}
    return kept or {paper_id: found for paper_id, found in passages.items() if found}


def _passage_rank(passage: Passage) -> tuple[bool, bool, bool, bool, bool, int]:
    return (
        not passage.own,
        passage.kind is PassageKind.REFERENCE,
        passage.meaning is None,
        # A heading, or a piece of a table or figure.
        len(passage.text.split()) < SENTENCE_WORDS,
        not passage.phrase,
        passage.page_number or 0,
    )


def _paper_rank(paper: PaperHits) -> tuple[bool, int, bool, bool, int]:
    body = [p for p in paper.passages if p.kind is not PassageKind.REFERENCE]
    return (
        not body,
        -max(p.terms for p in paper.passages),
        not any(p.phrase for p in body),
        not any(p.meaning for p in body),
        -len(body),
    )


def _in_page_order(passages: Sequence[Passage]) -> list[Passage]:
    return sorted(passages, key=lambda p: (not p.own, p.page_number or 0))


class PassageFinder:
    def __init__(self, search: ParsedSearch) -> None:
        self._terms = search.terms
        self._each = [re.compile(term.regex) for term in search.terms]
        self._in_words = [[p.strip("%") for p in term.patterns()] for term in search.terms]
        phrase = search.phrase or search.terms[0]
        self._phrase = re.compile(phrase.regex)
        self._any = re.compile(
            "|".join(dict.fromkeys([phrase.regex, *(t.regex for t in search.terms)]))
        )
        self._defines = definition(phrase.regex)
        self._abbreviates = _abbreviation(phrase.regex)
        # Slow to look for in every sentence, and only there when the term meets a bracket.
        self._bracketed = re.compile(rf"\({phrase.regex}\)|{phrase.regex}\s+\(")

    def in_pages(self, pages: Sequence[Page]) -> list[Passage]:
        found: list[Passage] = []
        in_references = False
        # Papers added before split words were mended on upload still have them in the database.
        texts = clean_pages([page.text for page in pages])
        for page, text in zip(pages, texts, strict=True):
            starts, ends = _references_on(text, in_references)
            in_references = starts is not None and ends is None
            if not page.hit:
                continue
            shown, folded, spans = _laid_out(text)
            for start, end in spans:
                if not self._any.search(folded, start, end):
                    continue
                cited = starts is not None and start >= starts and (ends is None or start < ends)
                kind = PassageKind.REFERENCE if cited else PassageKind.TEXT
                found.append(self._passage(kind, page.number, shown, folded, start, end))
        return found

    def in_own(
        self, kind: PassageKind, page: int | None, text: str, quote: str | None = None
    ) -> list[Passage]:
        """A note of the reader's, when it has every term."""
        words = _note_words(text)
        if not all(any(written in words for written in ways) for ways in self._in_words):
            return []
        shown = shown_text(text)
        return [self._passage(kind, page, shown, fold(shown), 0, len(shown), quote)]

    def _meaning(self, shown: str, folded: str, start: int, end: int) -> Meaning | None:
        if self._defines.search(folded, start, end):
            return Meaning.DEFINITION
        # "attention (left)" is no abbreviation, and in "Vision Transformer (ViT)" the letters are
        # not those of "transformer"; "layer normalization (LN)" is one.
        if self._bracketed.search(folded, start, end) and any(
            _capitals(shown, match)
            and (match.group(1) is None or match.group(1)[0] == match.group()[0])
            for match in self._abbreviates.finditer(folded, start, end)
        ):
            return Meaning.ABBREVIATION
        return None

    def _passage(
        self,
        kind: PassageKind,
        page: int | None,
        shown: str,
        folded: str,
        start: int,
        end: int,
        quote: str | None = None,
    ) -> Passage:
        while start < end and shown[start].isspace():
            start += 1
        while end > start and shown[end - 1].isspace():
            end -= 1
        found = self._phrase.search(folded, start, end)
        first = found or self._any.search(folded, start, end)
        cut_from, cut_to = _around(shown, start, end, first.start() if first else start)
        parts: list[tuple[str, bool]] = []
        at = cut_from
        # "layer" is not worth marking in a sentence that has "layer normalization".
        marked = self._phrase if found else self._any
        for match in marked.finditer(folded, cut_from, cut_to):
            parts += [
                (shown[at : match.start()], False),
                (shown[match.start() : match.end()], True),
            ]
            at = match.end()
        parts.append((shown[at:cut_to], False))
        return Passage(
            kind=kind,
            page_number=page,
            parts=[(re.sub(r"\s+", " ", text), hit) for text, hit in parts if text],
            meaning=self._meaning(shown, folded, cut_from, cut_to)
            if kind is PassageKind.TEXT
            else None,
            same_capitals=all(
                any(_capitals(shown, match) for match in pattern.finditer(folded, start, end))
                for pattern, term in zip(self._each, self._terms, strict=True)
                if term.capitals
            ),
            quote=quote,
            terms=sum(p.search(folded, start, end) is not None for p in self._each),
            phrase=found is not None,
            cut_start=cut_from > start,
            cut_end=cut_to < end,
        )


# A search is repeated with every letter typed, mostly over the same notes and pages.
_note_words = lru_cache(maxsize=10_000)(search_text)


@lru_cache(maxsize=1500)
def _laid_out(text: str) -> tuple[str, str, tuple[tuple[int, int], ...]]:
    """A page as it is shown, the same folded, and its sentences."""
    shown = shown_text(text)
    return shown, fold(shown), tuple(sentence_spans(shown))


@lru_cache(maxsize=4000)
def _references_on(text: str, continued: bool) -> tuple[int | None, int | None]:
    return reference_list(shown_text(text), continued)


def _capitals(shown: str, match: re.Match[str]) -> bool:
    """Whether what was found, or the group in it, is written in capitals, like an abbreviation."""
    return sum(char.isupper() for char in shown[slice(*match.span(match.lastindex or 0))]) >= 2


def definition(term: str) -> re.Pattern[str]:
    """Wordings that say what a term means. Kept narrow, as a wrong label misleads."""
    the = r"(?:(?:the|a|an|this|these|it|them|our \w+)\s+){0,2}[\"'\u201c\u2018]?"
    return re.compile(
        rf"\bwe\s+(?:call|term|define|refer\s+to)\s+{the}{term}"
        rf"|\b(?:called|termed|known\s+as|referred\s+to\s+as)\s+{the}{term}"
        rf"|{term}[\"'\u201d\u2019]?\s+(?:is|are)\s+(?:defined\s+as|an?\s+(?!{_NO_MEANING}))"
        rf"|{term}[\"'\u201d\u2019]?\s+(?:refers?\s+to|means|denotes?)\b"
    )


def _abbreviation(term: str) -> re.Pattern[str]:
    """A term beside its abbreviation, whichever of the two was searched for."""
    return re.compile(
        rf"{term}\s+\(([a-z][\w\-]{{1,9}})\)|(?<!\w)(?:\w+[\s\-]+){{2,6}}\(({term})\)"
    )


def reference_list(shown: str, continued: bool) -> tuple[int | None, int | None]:
    """Where the list of references starts and ends on a page, if it is on it at all."""
    start = 0 if continued else None
    for match in _REFERENCES.finditer(shown):
        start = match.end()
    if start is None:
        return None, None
    after = _AFTER_REFERENCES.search(shown, start)
    return start, after.start() if after else None


def sentence_spans(shown: str) -> list[tuple[int, int]]:
    """Where each sentence starts and ends. A heading or a table's row, which ends without a full
    stop, is told from running text by its line being much shorter than the page's lines."""
    breaks = {0, len(shown)}
    for match in _SENTENCE_END.finditer(shown):
        if not _ABBREVIATION.search(shown[max(0, match.start() - 12) : match.start()]):
            breaks.add(match.end())
    lines = [(m.start(), m.end()) for m in re.finditer(r"[^\n]+", shown)]
    lengths = sorted(end - start for start, end in lines)
    usual = lengths[len(lengths) * 3 // 4] if lengths else 0
    for (start, end), (following, _) in zip(lines, lines[1:], strict=False):
        ends_short = end - start < 0.7 * usual
        if ends_short and (shown[following].isupper() or shown[following].isdigit()):
            breaks.add(following)
    ordered = sorted(breaks)
    return [(a, b) for a, b in zip(ordered, ordered[1:], strict=False) if shown[a:b].strip()]


def _around(shown: str, start: int, end: int, match: int) -> tuple[int, int]:
    """The sentence, cut at spaces to a readable length around the match."""
    if end - start <= MAX_CHARS:
        return start, end
    left = max(start, min(match - MAX_CHARS // 3, end - MAX_CHARS))
    right = min(end, left + MAX_CHARS)
    if left > start:
        space = re.search(r"\s", shown[left:match])
        left = left + space.end() if space else match
    if right < end:
        spaces = [m.start() for m in re.finditer(r"\s", shown[left:right])]
        right = left + spaces[-1] if spaces else right
    return left, right
