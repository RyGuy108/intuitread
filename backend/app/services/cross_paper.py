"""Questions across several papers, and what other papers say about a passage.

The model is shown sentences of the papers, each with a number, and cites them as "[E12]". It never
copies one out, so a citation always leads to words that are in the paper, and answers are quicker
to write. Before a cited sentence is shown to the reader it is still checked against the page, which
also completes one that a page break cut in two.
"""

import re
from collections import defaultdict
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, replace
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.base import Excerpt, SourcePaper
from app.db.models import ListMessage, Paper, PaperPage
from app.services.evidence_validator import validate_quotes
from app.services.library_search import PassageKind
from app.services.passages import Found, opening
from app.services.pdf_text import clean_pages

# How much of the papers' text goes with a question, and with a passage to connect.
QUESTION_CHARS = 30_000
CONNECT_CHARS = 14_000
# The openings of all the papers together: a large folder gets a shorter one for each.
OPENINGS_CHARS = 60_000
MIN_OPENING_CHARS = 250
MAX_LOOKUPS = 4

_CITED = re.compile(r"(\s?)\[\s*((?:[EP]\d+)(?:\s*(?:,|;|and|&|-|\u2013)\s*[EP]?\d+)*)\s*\](?!\()")
_NUMBER = re.compile(r"(-|\u2013)?\s*([EP]?)(\d+)")
# The start of a citation at the end of an answer that is still being written.
_UNFINISHED = re.compile(r"\s?\[\s*(?:[EP][\dEP,;&\s\u2013and-]*)?$")
_CITE_LINK = re.compile(r"\[([^\]]*)\]\(cite:\d+\)")
_PAPER_LINK = re.compile(r"\[([^\]]*)\]\(paper:([A-Za-z0-9]+)\)")
_MARKDOWN = re.compile(r"[\[\]()$*_`\\<>|]")


def _surname(author: str) -> str:
    """ "Vaswani, Ashish" and "Ashish Vaswani" are both Vaswani."""
    return author.split(",")[0].split()[-1] if author.split(",")[0].split() else author.strip()


@dataclass(frozen=True)
class Listed:
    """A paper that a question is asked of."""

    id: str
    title: str
    authors: Sequence[str]
    year: int | None

    @property
    def label(self) -> str:
        names = [_MARKDOWN.sub("", _surname(author)) for author in self.authors if author.strip()]
        if not names:
            words = _MARKDOWN.sub("", self.title).split()
            name = " ".join(words[:5]) + ("\u2026" if len(words) > 5 else "")
        elif len(names) > 2:
            name = f"{names[0]} et al."
        else:
            name = " and ".join(names)
        return f"{name} {self.year}" if self.year else name


@dataclass(frozen=True)
class Cited:
    """A sentence the reader is shown and can open in its paper, or a note of their own."""

    paper_id: str
    page_number: int | None
    quote: str
    kind: PassageKind = PassageKind.TEXT
    note: str = ""
    page_end: int | None = None
    # Sentences of one passage follow on from each other.
    passage: int = 0

    def saved(self) -> dict[str, Any]:
        return {
            "quote": self.quote,
            "paper_id": self.paper_id,
            "page_number": self.page_number,
            "page_end": self.page_end,
            "kind": self.kind.value,
            "note": self.note,
        }


class Sources:
    """The papers and sentences shown to the model, by the numbers it knows them by."""

    def __init__(self, papers: Sequence[Listed]) -> None:
        self.papers = list(papers)
        self._place = {paper.id: n for n, paper in enumerate(self.papers, 1)}
        self._sentences: dict[int, Cited] = {}
        self._passages = 0

    def add(self, found: Found) -> Excerpt:
        self._passages += 1
        first = len(self._sentences) + 1
        for number, text in enumerate(found.sentences, first):
            self._sentences[number] = Cited(
                found.paper_id,
                found.page_number,
                text,
                found.kind,
                found.note,
                passage=self._passages,
            )
        label = {
            PassageKind.HIGHLIGHT: "highlighted by the reader",
            PassageKind.NOTE: "the reader's own note",
            PassageKind.SUMMARY: "the reader's own summary",
        }.get(found.kind, "")
        if found.note:
            label += f", who noted: {found.note!r}"
        return Excerpt(
            self._place[found.paper_id], found.page_number, first, found.sentences, label
        )

    def sentence(self, number: int) -> Cited | None:
        return self._sentences.get(number)

    def paper(self, number: int) -> Listed | None:
        return self.papers[number - 1] if 1 <= number <= len(self.papers) else None

    def label(self, paper_id: str) -> str:
        return self.papers[self._place[paper_id] - 1].label

    def cited_in(self, text: str) -> list[int]:
        """The sentences an answer cites, in order."""
        numbers = [
            number
            for match in _CITED.finditer(text)
            for letter, number in _numbers(match.group(2))
            if letter == "E" and number in self._sentences
        ]
        return list(dict.fromkeys(numbers))

    async def check(self, session: AsyncSession, numbers: Iterable[int]) -> None:
        """Holds the cited sentences against the papers' pages. One that is not there word for word
        can no longer be cited; one cut short by a page break is completed."""
        wanted = {
            n: self._sentences[n]
            for n in numbers
            if n in self._sentences and self._sentences[n].kind is PassageKind.TEXT
        }
        pages: dict[str, list[tuple[int, str]]] = defaultdict(list)
        rows = await session.execute(
            select(PaperPage.paper_id, PaperPage.page_number, PaperPage.text)
            .where(PaperPage.paper_id.in_({c.paper_id for c in wanted.values()}))
            .order_by(PaperPage.paper_id, PaperPage.page_number)
        )
        for row in rows:
            pages[row.paper_id].append((row.page_number, row.text))
        for paper_id, found in pages.items():
            texts = clean_pages([text for _, text in found])
            pages[paper_id] = [(n, text) for (n, _), text in zip(found, texts, strict=True)]
        for number, cited in wanted.items():
            at = cited.page_number or 1
            near = [page for page in pages[cited.paper_id] if abs(page[0] - at) <= 1]
            # The page itself first, as a running title may repeat a sentence elsewhere.
            near.sort(key=lambda page: page[0])
            checked = validate_quotes(near, [cited.quote]).citations
            if checked:
                self._sentences[number] = replace(
                    cited,
                    quote=checked[0].quote,
                    page_number=checked[0].page_number,
                    page_end=checked[0].page_end,
                )
            else:
                del self._sentences[number]

    def link(self, text: str) -> tuple[str, list[Cited]]:
        """The model's text with every "[P3]" and "[E12]" as a link, and what the links to
        sentences lead to: "cite:<n>" is the nth of them, from 0."""
        cited: list[Cited] = []

        def replace_match(match: re.Match[str]) -> str:
            links: list[str] = []
            last: Cited | None = None
            for letter, number in _numbers(match.group(2)):
                if letter == "P":
                    paper = self.paper(number)
                    if paper:
                        links.append(f"[{paper.label}](paper:{paper.id})")
                    continue
                found = self.sentence(number)
                if found is None:
                    continue
                if last and _follows(last, found) and cited:
                    # Sentences that stand together are cited as one, with one link.
                    before = cited[-1]
                    if found.quote not in before.quote:
                        joined = replace(before, quote=f"{before.quote} {found.quote}")
                        cited[-1] = joined
                    last = found
                    continue
                if found not in cited:
                    cited.append(found)
                page = _page(found)
                name = f"{self.label(found.paper_id)}{page}"
                links.append(f"[{name}](cite:{cited.index(found)})")
                last = found
            if not links:
                return ""
            papers_only = all("(paper:" in link for link in links)
            joined_links = ", ".join(links) if papers_only else f"({'; '.join(links)})"
            return match.group(1) + joined_links

        return _CITED.sub(replace_match, text), cited

    def link_so_far(self, text: str) -> str:
        return self.link(_UNFINISHED.sub("", text))[0]


def _follows(last: Cited, found: Cited) -> bool:
    return last.passage == found.passage and last.page_end is None and found.page_end is None


def _page(cited: Cited) -> str:
    if cited.kind is PassageKind.SUMMARY:
        return ", your summary"
    if cited.kind is PassageKind.NOTE:
        return f", your note, p. {cited.page_number}"
    if cited.page_end:
        return f", pp. {cited.page_number}\u2013{cited.page_end}"
    return f", p. {cited.page_number}"


def _numbers(text: str) -> list[tuple[str, int]]:
    """What a citation names. "[E1, 3]" means E1 and E3, "[E4-E6]" E4, E5 and E6."""
    letter, found = "E", list[tuple[str, int]]()
    for dash, named, digits in _NUMBER.findall(text):
        letter, number = named or letter, int(digits)
        if dash and found and found[-1][0] == letter and 0 < number - found[-1][1] <= 5:
            found += [(letter, n) for n in range(found[-1][1] + 1, number)]
        found.append((letter, number))
    return list(dict.fromkeys(found))


async def load_openings(
    session: AsyncSession, sources: Sources
) -> tuple[list[SourcePaper], set[tuple[str, str]]]:
    """Every paper with how it begins, always in the same order and with the same numbers so that
    the model can keep them in its cache. Also the sentences shown, not to show them twice."""
    size = max(MIN_OPENING_CHARS, min(900, OPENINGS_CHARS // max(1, len(sources.papers))))
    rows = await session.execute(
        select(PaperPage.paper_id, PaperPage.text).where(
            PaperPage.paper_id.in_([p.id for p in sources.papers]), PaperPage.page_number == 1
        )
    )
    first_pages = {row.paper_id: row.text for row in rows}
    papers: list[SourcePaper] = []
    shown: set[tuple[str, str]] = set()
    for paper in sources.papers:
        sentences = opening(first_pages.get(paper.id, ""), size)
        excerpt = sources.add(Found(paper.id, 1, sentences)) if sentences else None
        shown |= {(paper.id, sentence) for sentence in sentences}
        papers.append(SourcePaper(paper.title, paper.authors, paper.year, excerpt))
    return papers, shown


def listed(paper: Paper) -> Listed:
    return Listed(paper.id, paper.title, list(paper.authors), paper.year)


def conversation(messages: Sequence[ListMessage]) -> str:
    """The chat so far, with its links as plain names: numbers change from question to question."""

    def plain(text: str) -> str:
        return _PAPER_LINK.sub(r"\1", _CITE_LINK.sub(r"\1", text)).strip()

    return "\n\n".join(
        f"{'Reader' if m.role == 'user' else 'You'}: {plain(m.content)}" for m in messages
    )


def clean_lookups(wanted: Sequence[str]) -> list[str]:
    found = [" ".join(text.split())[:200] for text in wanted]
    return list(dict.fromkeys(text for text in found if text))[:MAX_LOOKUPS]


def linking_watcher(
    on_text: Callable[[str], None] | None, sources: Sources
) -> Callable[[str], None] | None:
    if on_text is None:
        return None
    return lambda answer: on_text(sources.link_so_far(answer))
