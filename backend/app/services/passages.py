"""Finds the passages of many papers that bear on a question or on a passage of another paper.

The library search (app.services.library_search) wants every word that was typed on one page. A
question or a copied sentence has many words, and no page has them all, so here the pages are ranked
by how many of its rarer words they have (BM25), and the best sentences of the best pages are taken
with the sentences around them. No AI is involved, so it takes a fraction of a second, and what it
returns is always the papers' own text.
"""

import asyncio
import math
import re
from collections import Counter, defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, replace
from functools import lru_cache

from sqlalchemy import ColumnElement, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Highlight, MarginNote, Paper, PaperPage
from app.domain.search_text import Term, fold, search_text, shown_text
from app.services.library_search import (
    PassageKind,
    Scope,
    definition,
    reference_list,
    sentence_spans,
)
from app.services.pdf_text import clean_pages

# Words looked for: a long passage is searched by its rarest ones.
MAX_WORDS = 24
# The best pages say which papers to look in: this many, and no more than so many of one paper.
MAX_PAGES = 60
PAGES_PER_PAPER = 5
# Pages of each such paper whose sentences are looked at. Its text is read whole in any case, and a
# page's place says little of its best sentence: a list of references has many of the words too.
PAGES_READ = 25
# Pages whose words are counted exactly, after a rough count of them all.
RECOUNTED = 400
PASSAGES_PER_PAGE = 2
# A passage is a matching sentence with its neighbours, up to this long.
PASSAGE_CHARS = 700
# How much of a sentence must be letters, or letters of whole words if it gives many numbers.
MIN_LETTERS = 0.65
MIN_WORD_LETTERS = 0.4
# A longer "sentence" is a table or an equation that the page's text runs together.
SENTENCE_CHARS = 500
OPENING_CHARS = 900
# A search this short is for a term, so a sentence that says what it means is worth more.
TERM_WORDS = 5
DEFINES = 1.6
# How much of the selected words a passage must have to be about the same thing. Of a term's two or
# three words, one alone says little.
MIN_SHARE = 0.25
MIN_TERM_SHARE = 0.5
WHOLE_WORDS = 8
# Each further passage of one paper counts for less, so that one paper does not crowd out the rest.
REPEAT = 0.85

_STOP = frozenset(
    re.findall(
        r"\w+",
        "a about above across after again against all also although always among an and another "
        "any are as at author authors based be because been before being below between both but "
        "by can compare compared could describe did differ difference different do does done "
        "during each either et etc even every explain fig figure folder for from further give "
        "given has have having here how however i if in instead into is it its itself just know "
        "less like made main make many may me might mine more most much must my nor not of often "
        "on one only or other others our out over own paper papers per rather read research "
        "respectively same say says section see several should show shown shows since so some "
        "study studies such table tell than that the their them then there these they this those "
        "three through thus to two under up upon us use used uses using very via was we well were "
        "what when where whether which while who why will with within without work works would "
        "yet you your",
    )
)
_SUFFIXES = (
    "izations", "ization", "izing", "ized", "izes", "ize", "ations", "ation",
    "ings", "ing", "ies", "ed", "es", "ly", "s",
)  # fmt: skip
# A footnote's number may follow the full stop, but "0.96" ends a table's row.
_ENDS = re.compile(r"[.!?:;][\"\u201d\u2019)\],\s]*$|[^\d\s][.!?]\d{1,3}$")
_WORD = re.compile(r"[^\W\d_]{3,}")
_ABSTRACT = re.compile(r"(?im)^[ \t]*abstract\b[\s.:\u2014-]*")
_INTRODUCTION = re.compile(r"(?im)^[ \t]*(?:1|I)?\.?\s*introduction[^\S\n]*$")


@dataclass(frozen=True)
class Found:
    """Sentences that stand together in a paper, or something the reader wrote about it."""

    paper_id: str
    page_number: int | None
    sentences: tuple[str, ...]
    kind: PassageKind = PassageKind.TEXT
    # Which of the sentences matched best.
    best: int = 0
    # The reader's note on a highlight.
    note: str = ""
    score: float = 0.0

    @property
    def size(self) -> int:
        return len(self.text)

    @property
    def text(self) -> str:
        return " ".join([*self.sentences, self.note]).strip()


@lru_cache(maxsize=65_536)
def stem(word: str) -> str:
    """Enough of a word that "scaled", "scales" and "scaling" are one. Rough: both sides of every
    comparison go through it, so it need not leave a real word."""
    for suffix in _SUFFIXES:
        if word.endswith(suffix) and len(word) - len(suffix) >= 4:
            word = word[: -len(suffix)]
            break
    return word[:-1] if len(word) > 4 and word[-1] in "ey" else word


def query_words(text: str) -> list[str]:
    """The stems worth looking for, in the order they stand in the text."""
    words = search_text(text).split()
    return [stem(w) for w in words if w not in _STOP and (len(w) > 1 or not w.isascii())]


class _Ranker:
    """Scores pages and sentences by the searched words in them."""

    def __init__(
        self, query: str, pages: Sequence[tuple[str, int, str]], own: Sequence[str] = ()
    ) -> None:
        ordered = query_words(query)
        wanted = list(dict.fromkeys(ordered))
        having: Counter[str] = Counter()
        rough: list[tuple[str, int, str, dict[str, int]]] = []
        for paper_id, number, text in pages:
            # Every stem is the start of its word, so this finds all that have it and few others.
            # Going through the words of a large library one by one would take seconds.
            padded = f" {text}"
            counts = {w: n for w in wanted if (n := padded.count(f" {w}"))}
            if counts:
                having.update(counts.keys())
                rough.append((paper_id, number, text, counts))
        # The reader may have written a word that no paper has.
        for text in own:
            theirs = {stem(word) for word in search_text(text).split()}
            having.update(w for w in wanted if w in theirs)
        total = len(pages) + len(own)
        rarity = {
            w: math.log(1 + (total - having[w] + 0.5) / (having[w] + 0.5)) if total else 0.0
            for w in wanted
        }
        # A page of a long passage's rare words says more than one with all of its common ones.
        kept = sorted((w for w in wanted if having[w]), key=lambda w: (-rarity[w], w))[:MAX_WORDS]
        self.rarity = {w: rarity[w] for w in kept}
        self.pairs = {
            pair for pair in zip(ordered, ordered[1:], strict=False) if set(pair) <= set(kept)
        }
        # What the query itself would score: the words that no page has count too.
        # Of a long passage only its rarest words, as no one sentence says all of it.
        self.whole = sum(sorted(rarity.values(), reverse=True)[:WHOLE_WORDS])
        rough.sort(
            key=lambda page: (
                -sum(self.rarity.get(w, 0) * n / (n + 1.2) for w, n in page[3].items()),
                page[0],
                page[1],
            )
        )
        self.pages: list[tuple[str, int, dict[str, int], int]] = []
        for paper_id, number, text, _ in rough[:RECOUNTED]:
            counts, length = _count(text, set(kept))
            if counts:
                self.pages.append((paper_id, number, counts, length))
        words = tuple(search_text(query).split())
        self.is_term = len(words) <= TERM_WORDS
        term = self.is_term and "-" not in query
        self._defines = definition(Term(words).regex) if term else None
        self._usual = sum(length for *_, length in self.pages) / max(1, len(self.pages))

    @property
    def enough(self) -> float:
        """What a text must score to be about the same thing as the query."""
        return (MIN_TERM_SHARE if self.is_term else MIN_SHARE) * self.whole

    def best_pages(self) -> list[tuple[str, int]]:
        scored = [
            (self._score(counts, length, self._usual), paper_id, number)
            for paper_id, number, counts, length in self.pages
        ]
        scored.sort(key=lambda item: (-item[0], item[1], item[2]))
        by_paper: dict[str, list[int]] = defaultdict(list)
        for score, paper_id, number in scored:
            if score > 0:
                by_paper[paper_id].append(number)
        # Papers come in the order of their best page.
        chosen: list[str] = []
        left = MAX_PAGES
        taken: Counter[str] = Counter()
        for score, paper_id, _ in scored:
            if score <= 0 or left == 0:
                break
            if taken[paper_id] < PAGES_PER_PAPER:
                if not taken[paper_id]:
                    chosen.append(paper_id)
                taken[paper_id] += 1
                left -= 1
        return [(p, number) for p in chosen for number in by_paper[p][:PAGES_READ]]

    def sentence(self, text: str) -> float:
        words = [stem(w) for w in search_text(text).split()]
        counts = Counter(w for w in words if w in self.rarity)
        if not counts:
            return 0.0
        score = self._score(counts, len(words), 25)
        # "layer normalization" is worth more than "layer" here and "normalization" there.
        together = set(zip(words, words[1:], strict=False)) & self.pairs
        score += 0.5 * sum(self.rarity[a] + self.rarity[b] for a, b in together)
        if self._defines and self._defines.search(fold(shown_text(text))):
            score *= DEFINES
        return score

    def _score(self, counts: dict[str, int], length: int, usual: float) -> float:
        room = 1.2 * (0.5 + 0.5 * length / max(1.0, usual))
        return sum(
            self.rarity[w] * n * 2.2 / (n + room) for w, n in counts.items() if w in self.rarity
        )


def _count(text: str, wanted: set[str]) -> tuple[dict[str, int], int]:
    words = text.split()
    counts: dict[str, int] = {}
    for word, n in Counter(words).items():
        root = stem(word)
        if root in wanted:
            counts[root] = counts.get(root, 0) + n
    return counts, len(words)


async def find_passages(
    session: AsyncSession,
    query: str,
    scope: Scope,
    *,
    without: str | None = None,
    max_chars: int,
    only_close: bool = False,
) -> list[Found]:
    """The passages that share the most with ``query``, best first, and the reader's own notes and
    highlights that do. ``without`` leaves one paper out. ``only_close`` leaves
    out those that share so few of its words that they are about something else."""
    if not query_words(query):
        return []
    where = scope.conditions()
    if without:
        where.append(Paper.id != without)
    pages = await _pages(session, where)
    notes = await own_notes(session, scope, without=without)
    # Counting the words of a large library takes a moment: other requests go on meanwhile.
    ranker = await asyncio.to_thread(_Ranker, query, pages, [note.text for note in notes])
    best = ranker.best_pages()
    texts = await _texts(session, {paper_id for paper_id, _ in best})
    own = [replace(note, score=ranker.sentence(note.text)) for note in notes]
    cut = await asyncio.to_thread(_cut, ranker, best, texts)
    enough = ranker.enough if only_close else 0
    return _spread([f for f in [*cut, *own] if f.score > 0 and f.score >= enough], max_chars)


async def _pages(
    session: AsyncSession, where: Sequence[ColumnElement[bool]]
) -> list[tuple[str, int, str]]:
    rows = await session.execute(
        select(PaperPage.paper_id, PaperPage.page_number, PaperPage.search_text)
        .join(Paper, Paper.id == PaperPage.paper_id)
        .where(PaperPage.search_text != "", *where)
    )
    return [(row.paper_id, row.page_number, row.search_text) for row in rows]


async def _texts(session: AsyncSession, paper_ids: set[str]) -> dict[str, list[tuple[int, str]]]:
    """Whole papers, as the references may start pages before a match in them."""
    texts: dict[str, list[tuple[int, str]]] = defaultdict(list)
    for row in await session.execute(
        select(PaperPage.paper_id, PaperPage.page_number, PaperPage.text)
        .where(PaperPage.paper_id.in_(paper_ids))
        .order_by(PaperPage.paper_id, PaperPage.page_number)
    ):
        texts[row.paper_id].append((row.page_number, row.text))
    return texts


class PassageSearch:
    """Many searches of the same papers, one after another: their pages are read once. Finds the
    papers' own words only, not the reader's notes."""

    def __init__(self, pages: Sequence[tuple[str, int, str]]) -> None:
        self._pages: dict[str, list[tuple[str, int, str]]] = defaultdict(list)
        for page in pages:
            self._pages[page[0]].append(page)
        self._texts: dict[str, list[tuple[int, str]]] = {}

    @classmethod
    async def load(cls, session: AsyncSession) -> "PassageSearch":
        return cls(await _pages(session, []))

    @property
    def readable(self) -> set[str]:
        """The papers with any text to look in: a scan has none."""
        return set(self._pages)

    async def find(
        self,
        session: AsyncSession,
        query: str,
        papers: Iterable[str],
        *,
        max_chars: int,
    ) -> list[Found]:
        """As ``find_passages``, in these papers."""
        pages = [page for paper_id in papers for page in self._pages.get(paper_id, [])]
        if not pages or not query_words(query):
            return []
        ranker = await asyncio.to_thread(_Ranker, query, pages)
        best = ranker.best_pages()
        if missing := {paper_id for paper_id, _ in best} - self._texts.keys():
            self._texts |= await _texts(session, missing)
        found = await asyncio.to_thread(_cut, ranker, best, self._texts)
        return _spread([f for f in found if f.score > 0], max_chars)

    async def opening(self, session: AsyncSession, paper_id: str, max_chars: int) -> Found | None:
        """How the paper begins."""
        if paper_id not in self._texts:
            self._texts |= await _texts(session, {paper_id})
        pages = self._texts.get(paper_id)
        sentences = opening(pages[0][1], max_chars) if pages else ()
        return Found(paper_id, pages[0][0], sentences) if pages and sentences else None


def paper_passages(
    pages: Sequence[tuple[int, str]], query: str, *, max_chars: int
) -> list[tuple[int, str]]:
    """The passages of one paper that speak of a term, best first, as (page, text)."""
    if not query_words(query):
        return []
    ranker = _Ranker(query, [("", number, search_text(text)) for number, text in pages])
    found = _cut(ranker, ranker.best_pages(), {"": list(pages)})
    enough = MIN_TERM_SHARE * ranker.whole
    close = [f for f in found if f.score > 0 and f.score >= enough]
    return [(f.page_number or 0, f.text) for f in _spread(close, max_chars)]


def question_passages(
    pages: Sequence[tuple[int, str]], question: str, *, max_chars: int, least: float = 0.0
) -> list[tuple[int, str]]:
    """The passages of one paper that are closest to a question, best first, as (page, text).

    A question has words of its own that no paper answers it with ("work out", "convince"), so,
    unlike for a term, only the words that the paper has count. ``least``: how much of the rarest
    of those a passage must have."""
    if not query_words(question):
        return []
    ranker = _Ranker(question, [("", number, search_text(text)) for number, text in pages])
    found = _cut(ranker, ranker.best_pages(), {"": list(pages)})
    enough = least * sum(sorted(ranker.rarity.values(), reverse=True)[:WHOLE_WORDS])
    close = [f for f in found if f.score > 0 and f.score >= enough]
    return [(f.page_number or 0, f.text) for f in _spread(close, max_chars)]


def rank_texts(query: str, texts: Sequence[str], *, only_close: bool = False) -> list[int]:
    """Which of the texts share words with the query, the closest first, by their place.
    ``only_close`` is as for ``find_passages``."""
    if not query_words(query):
        return []
    ranker = _Ranker(query, [], texts)
    scores = [ranker.sentence(text) for text in texts]
    enough = ranker.enough if only_close else 0
    close = (n for n, score in enumerate(scores) if score > 0 and score >= enough)
    return sorted(close, key=lambda n: -scores[n])


def _cut(
    ranker: _Ranker, best: Iterable[tuple[str, int]], texts: dict[str, list[tuple[int, str]]]
) -> list[Found]:
    wanted: dict[str, set[int]] = defaultdict(set)
    for paper_id, number in best:
        wanted[paper_id].add(number)
    found: list[Found] = []
    for paper_id, numbers in wanted.items():
        for number, sentences in _body(texts[paper_id], numbers):
            found += _page_passages(ranker, paper_id, number, sentences)
    return found


def _body(pages: Sequence[tuple[int, str]], wanted: set[int]) -> list[tuple[int, list[str]]]:
    """The sentences of the wanted pages, without the list of references."""
    # Papers added before split words were mended on upload still have them in the database.
    texts = clean_pages([text for _, text in pages])
    found: list[tuple[int, list[str]]] = []
    in_references = False
    for (number, _), text in zip(pages, texts, strict=True):
        shown = shown_text(text)
        starts, ends = reference_list(shown, in_references)
        in_references = starts is not None and ends is None
        if number in wanted:
            found.append((number, readable_sentences(shown, starts, ends)))
    return found


def readable_sentences(
    shown: str, skip_from: int | None = None, skip_to: int | None = None
) -> list[str]:
    """Whole sentences of running text: no headings, table rows or strings of symbols."""
    found: list[str] = []
    spans = sentence_spans(shown)
    for start, end in spans:
        if skip_from is not None and start >= skip_from and (skip_to is None or start < skip_to):
            continue
        text = " ".join(shown[start:end].split())
        # Only the page's last sentence may stop halfway: it goes on over the page.
        if not _ENDS.search(text) and (start, end) != spans[-1]:
            continue
        if len(text.split()) < 5 or not _is_prose(text):
            continue
        if len(text) > SENTENCE_CHARS:
            text = text[:SENTENCE_CHARS].rsplit(" ", 1)[0]
        found.append(text)
    return found


def _is_prose(text: str) -> bool:
    """Not a table's row or an equation. A sentence that reports results, "(F(1, 32) = 5.89,
    p = 0.021)", has few letters but still says it in words."""
    if sum(char.isalpha() for char in text) >= MIN_LETTERS * len(text):
        return True
    return sum(map(len, _WORD.findall(text))) >= MIN_WORD_LETTERS * len(text)


def _page_passages(
    ranker: _Ranker, paper_id: str, number: int, sentences: Sequence[str]
) -> list[Found]:
    scores = [ranker.sentence(text) for text in sentences]
    used: set[int] = set()
    found: list[Found] = []
    for at in sorted(range(len(sentences)), key=lambda i: (-scores[i], i)):
        if len(found) == PASSAGES_PER_PAGE or scores[at] <= 0:
            break
        if at in used:
            continue
        first = last = at
        # What comes before a sentence says what it is about; what comes after, what it depends on.
        for near in (at + 1, at - 1):
            size = sum(len(text) for text in sentences[first : last + 1])
            if (
                0 <= near < len(sentences)
                and near not in used
                and size + len(sentences[near]) <= PASSAGE_CHARS
            ):
                first, last = min(first, near), max(last, near)
        used.update(range(first, last + 1))
        found.append(
            Found(
                paper_id,
                number,
                tuple(sentences[first : last + 1]),
                best=at - first,
                score=scores[at],
            )
        )
    return found


def _spread(found: Sequence[Found], max_chars: int) -> list[Found]:
    """The best passages that fit, spread over the papers."""
    waiting: dict[str, list[Found]] = defaultdict(list)
    for passage in sorted(found, key=lambda p: (-p.score, p.paper_id, p.page_number or 0)):
        waiting[passage.paper_id].append(passage)
    weight = dict.fromkeys(waiting, 1.0)
    chosen: list[Found] = []
    left = max_chars
    while waiting:
        paper_id = max(waiting, key=lambda p: waiting[p][0].score * weight[p])
        passage = waiting[paper_id].pop(0)
        if not waiting[paper_id]:
            del waiting[paper_id]
        if passage.size > left:
            break
        weight[paper_id] *= REPEAT
        left -= passage.size
        chosen.append(passage)
    return chosen


async def own_notes(
    session: AsyncSession, scope: Scope, *, without: str | None = None
) -> list[Found]:
    """What the reader wrote and highlighted in the papers."""
    where = scope.conditions()
    if without:
        where.append(Paper.id != without)
    found: list[Found] = []
    marks = await session.execute(
        select(Highlight.paper_id, Highlight.page_number, Highlight.quote, Highlight.note)
        .join(Paper, Paper.id == Highlight.paper_id)
        .where(*where)
        .order_by(Highlight.paper_id, Highlight.page_number, Highlight.created_at)
    )
    for mark in marks:
        quote = " ".join(mark.quote.split())
        if quote:
            found.append(
                Found(
                    mark.paper_id,
                    mark.page_number,
                    (quote,),
                    PassageKind.HIGHLIGHT,
                    note=mark.note.strip(),
                )
            )
    notes = await session.execute(
        select(MarginNote.paper_id, MarginNote.page_number, MarginNote.text)
        .join(Paper, Paper.id == MarginNote.paper_id)
        .where(*where)
        .order_by(MarginNote.paper_id, MarginNote.page_number, MarginNote.y)
    )
    found += [
        Found(n.paper_id, n.page_number, (n.text.strip(),), PassageKind.NOTE)
        for n in notes
        if n.text.strip()
    ]
    summaries = await session.execute(
        select(Paper.id, Paper.summary).where(Paper.summary != "", *where)
    )
    found += [
        Found(s.id, None, (s.summary.strip(),), PassageKind.SUMMARY)
        for s in summaries
        if s.summary.strip()
    ]
    return found


def opening(first_page: str, max_chars: int = OPENING_CHARS) -> tuple[str, ...]:
    """The abstract as the paper prints it, or else how its first page begins."""
    shown = shown_text(clean_pages([first_page])[0])
    heading = _ABSTRACT.search(shown)
    if heading:
        shown = shown[heading.end() :]
    ends = _INTRODUCTION.search(shown)
    if ends and ends.start() > 200:
        shown = shown[: ends.start()]
    found: list[str] = []
    left = max_chars
    for text in readable_sentences(shown):
        if len(text) > left:
            break
        found.append(text)
        left -= len(text)
    return tuple(found)
