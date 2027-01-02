"""The works a paper cites, read from the reference list in its text.

Used to tell which citations the reader already has, which works several of their papers cite, and
which work a sentence takes its claim from. No AI and no web request is involved. Reference lists
come in many styles, so an entry that can't be read is left out rather than guessed at: a count of
papers that cite a work can be too low, but it does not name a work that no list has.
"""

import asyncio
import re
from collections import Counter, OrderedDict, defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from functools import cached_property

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import PaperPage
from app.domain.search_text import shown_text
from app.services.evidence_validator import page_bodies
from app.services.library_copies import ARXIV, DOI, TITLE_START, Shelf, squash
from app.services.library_search import reference_list
from app.services.pdf_text import clean_pages

# Fewer letters than this are not enough to know a work by its title in another list.
MIN_SHARED_TITLE = 15
# A title this long is not shared by two works; a shorter one needs its author beside it.
SURE_TITLE = 32
MAX_ENTRY = 1_500
MAX_ENTRIES = 1_200
PAPERS_AT_ONCE = 50

_NUMBER = re.compile(r"^\s*(?:\[(\d{1,4})\]|(\d{1,4})\.)\s+(?=\S)")
_LABEL = re.compile(r"^\s*\[([^\W\d_][^\]\s]{0,11})\]\s+(?=\S)")
_YEAR = re.compile(r"(?<![\d.:/\u2013-])((?:19|20)\d{2})[a-z]?(?![\d\u2013]|-\d|\.\d)")
_QUOTED = re.compile(r"[\"\u201c](.{8,300}?)[,.?!]?[\"\u201d]")
# "(2011)." or ". 2015." after the authors, before the title.
_YEAR_FIRST = re.compile(
    r"^(?P<authors>.{3,900}?)(?:\s*\((?:19|20)\d{2}[a-z]?(?:,[^)]{1,20})?\)|[.,]\s*(?:19|20)\d{2}[a-z]?)"
    r"\s*[.,:]?\s+(?=[\"\u201c\w])"
)
_STOPS = re.compile(r"(?<=[^\s.])[.?!]\s+")
_PARTICLES = frozenset(
    re.findall(
        r"\S+",
        "van von de der den del della di da dos du la le el al ter ten bin ibn and et & y e",
    )
)
_NOT_NAMES = frozenset(
    re.findall(
        r"\S+",
        "in proceedings advances journal conference transactions association international "
        "annual arxiv corr abs preprint springer university technical report pages "
        "volume vol the a an ieee acm neurips nips icml iclr acl emnlp naacl cvpr iccv eccv "
        "url http https workshop learning linguistics research",
    )
)
_WORDS = re.compile(r"[^\W\d_][\w'\u2019.\-]*|&")
# "[3]", "[3, 7]" and "[3-5]"; "[Vas17]".
_CITED_NUMBERS = re.compile(r"\[(\d{1,4}(?:\s*[,;\u2013-]\s*\d{1,4})*)\]")
_CITED_LABELS = re.compile(r"\[([^\W\d_][^\][]{0,80})\]")
_CITED_NAMES = re.compile(
    r"(?P<first>[^\W\d_a-z][\w'\u2019\-]{1,40})"
    r"(?:\s+et\s+al\.?|(?:,\s*[^\W\d_a-z][\w'\u2019\-]{1,40}){0,15},?\s+(?:and|&)\s+[^\W\d_a-z][\w'\u2019\-]{1,40})?"
    r",?\s*[(\[]?\s*(?P<year>(?:19|20)\d{2})[a-z]?\b"
)


@dataclass(frozen=True)
class Reference:
    """One entry of a reference list."""

    text: str
    title: str
    # The first author's, in plain letters.
    surname: str
    year: int | None
    # What the paper cites it by, in a numbered or lettered list.
    key: str | None = None

    @cached_property
    def squashed_title(self) -> str:
        return squash(self.title)

    @cached_property
    def byline(self) -> str:
        """Who wrote it, as short as a citation: "Bahdanau et al."."""
        at = self.text.find(self.title) if self.title else -1
        names = self.text[:at] if at > 0 else self.text
        written = next(
            (
                w
                for w in re.findall(r"[^\W\d_][\w'\u2019\-]*", names)
                if self.surname and squash(w) == self.surname
            ),
            "",
        )
        if not written:
            return ""
        several = re.search(r"\s(?:and|&)\s|\bet al\b|\bothers\b", names) or names.count(",") > 3
        return f"{written} et al." if several else written


@dataclass(frozen=True)
class ReferenceList:
    entries: tuple[Reference, ...] = ()
    # The whole list, to look for a title in: an entry that was split wrongly is still found.
    squashed: str = ""

    @cached_property
    def by_key(self) -> dict[str, Reference]:
        return {entry.key: entry for entry in self.entries if entry.key}

    @cached_property
    def _titles(self) -> dict[str, set[str]]:
        """The first authors of the works under each title."""
        found: dict[str, set[str]] = defaultdict(set)
        for entry in self.entries:
            found[entry.squashed_title].add(entry.surname)
        return dict(found)

    def has(self, title: str, surname: str = "") -> bool:
        """Whether the list names a work with this title (both in squashed letters)."""
        if len(title) < MIN_SHARED_TITLE:
            return False
        if len(title) < SURE_TITLE:
            # "Statistical machine translation" also ends other works' titles.
            surnames = self._titles.get(title, set())
            return surname in surnames if surname else bool(surnames)
        return title[:TITLE_START] in self.squashed


@dataclass
class _Entry:
    lines: list[str] = field(default_factory=list)
    key: str | None = None

    @property
    def text(self) -> str:
        return _joined(self.lines)


def read_references(pages: Sequence[str]) -> ReferenceList:
    """The reference list of a paper, from the text of its pages."""
    listed: list[str] = []
    continued = False
    for body in page_bodies(pages):
        shown = shown_text(body)
        start, end = reference_list(shown, continued)
        if start is not None and not (continued and start == 0):
            listed = []  # a later heading: the first was in the contents, or of one chapter
        continued = start is not None and end is None
        if start is not None:
            listed += [line.strip() for line in shown[start:end].splitlines()]
    lines = [line for line in listed if line and not re.fullmatch(r"[\d\s|]{1,8}", line)]
    entries = [
        parse_reference(entry.text[:MAX_ENTRY], entry.key) for entry in _split(lines)[:MAX_ENTRIES]
    ]
    return ReferenceList(tuple(e for e in entries if e.year or e.key), squash(_joined(lines)))


def _joined(lines: Sequence[str]) -> str:
    text = ""
    for line in lines:
        if text.endswith("-") and text[-2:-1].islower() and line[:1].islower():
            text = text[:-1] + line
        else:
            text = f"{text} {line}" if text else line
    return " ".join(text.split())


def _split(lines: Sequence[str]) -> list[_Entry]:
    entries: list[_Entry] = []
    first = lines[0] if lines else ""
    if _NUMBER.match(first):
        for line in lines:
            match = _NUMBER.match(line)
            # Only the next number starts an entry: "2017. In Proceedings" does not.
            if match and int(match[1] or match[2]) == len(entries) + 1:
                entries.append(_Entry([line[match.end() :]], str(len(entries) + 1)))
            elif entries:
                entries[-1].lines.append(line)
        return entries
    if _LABEL.match(first):
        for line in lines:
            if match := _LABEL.match(line):
                entries.append(_Entry([line[match.end() :]], match[1]))
            elif entries:
                entries[-1].lines.append(line)
        return entries
    for line in lines:
        before = entries[-1] if entries else None
        if before is None or (
            re.search(r"[.)\]]$|\d$|https?:\S+$|/\S+$", before.lines[-1])
            and _starts_with_names(line)
            and len(text := before.text) >= 40
            and _YEAR.search(text)
        ):
            entries.append(_Entry([line]))
        else:
            before.lines.append(line)
    return entries


def split_references(lines: Sequence[str]) -> list[tuple[str, str | None]]:
    """The entries of a reference list, each with the number or label it is cited by."""
    return [(entry.text, entry.key) for entry in _split(lines)]


def _starts_with_names(line: str) -> bool:
    """Whether a line opens the way an entry does: "Vaswani, A.", "Ashish Vaswani, Noam"."""
    head = re.split(r",|\s(?:and|&)\s|\.\s|\s\(|\s(?:19|20)\d{2}", line, maxsplit=1)[0]
    return len(head) < len(line) and len(head) >= 2 and _is_names(head) and len(head.split()) <= 5


def _is_names(text: str) -> bool:
    words = _WORDS.findall(text)
    if not words or re.search(r"\d|:", text):
        return False
    return all(
        word.lower() in _PARTICLES
        or re.fullmatch(r"[A-Z]\.?", word)
        or (word[0].isupper() and word.lower().strip(".") not in _NOT_NAMES)
        for word in words
    )


def parse_reference(text: str, key: str | None = None) -> Reference:
    """What an entry of a reference list, in any of the usual styles, is the entry of."""
    text = " ".join(shown_text(text).split())
    for opener in (_NUMBER, _LABEL):
        if match := opener.match(text):
            key = key or next(group for group in match.groups() if group)
            text = text[match.end() :]
            break
    years = [int(m[1]) for m in _YEAR.finditer(text)]
    title, named_year = _title(text)
    title = re.sub(r",?\s*(?:19|20)\d{2}\.?$", "", title).strip() or title
    return Reference(text, title, _first_surname(text), named_year or max(years, default=None), key)


def _title(text: str) -> tuple[str, int | None]:
    if match := _QUOTED.search(text):
        return match[1].strip(" ,."), None
    if (match := _YEAR_FIRST.match(text)) and _mostly_names(match["authors"]):
        years = re.findall(r"(?:19|20)\d{2}", text[match.end("authors") : match.end()])
        return _sentence(text[match.end() :]), int(years[0])
    at, ended = 0, False
    stops = [*((m.start(), m.end()) for m in _STOPS.finditer(text)), (len(text), len(text))]
    for stop, following in stops:
        part = text[at:stop].strip()
        words = part.split()
        last = words[-1] if words else ""
        if words and (ended or not _is_names(part)):
            return _after_names(part), None
        # "G. Zweig." ends the authors; "and G." does not.
        ended = len(last.rstrip(".")) > 1 and not re.fullmatch(r"(?:[A-Z][.-]*)+|Jr|Sr", last)
        at = following
    return "", None


def _mostly_names(authors: str) -> bool:
    words = [w for w in _WORDS.findall(authors) if len(w) > 1]
    lower = [w for w in words if w[0].islower() and w.lower() not in _PARTICLES | {"others"}]
    return len(lower) <= max(1, len(words) // 8)


def _sentence(text: str) -> str:
    match = re.search(r"[.?!](?:\s|$)", text)
    return text[: match.start()].strip() if match else text.strip()


def _after_names(part: str) -> str:
    """The title in "S. Hochreiter, J. Schmidhuber, Long short-term memory, Neural Comput"."""
    chunks = [chunk.strip() for chunk in part.split(",")]
    names = 0
    while names < len(chunks) - 1 and _is_names(chunks[names]):
        names += 1
    # "DistilBERT, a distilled version of BERT" begins with no one's name.
    initials = any(re.search(r"\b[A-Z]\b", chunk) for chunk in chunks[:names])
    return chunks[names] if initials else part


def _first_surname(text: str) -> str:
    first = re.split(r",|\s(?:and|&)\s|;|\set\sal|\s\(", text, maxsplit=1)[0]
    # "Sepp Hochreiter. Long ..." has no comma to end the name at.
    for stop in _STOPS.finditer(first):
        if re.search(r"[^\W\d_]{2,}$", first[: stop.start()]):
            first = first[: stop.start()]
            break
    words = [w for w in first.split() if not re.fullmatch(r"(?:[A-Z]\.?-?){1,3}", w)]
    words = words or first.split()
    return squash(words[-1]) if words else ""


def ids_in(text: str) -> tuple[str | None, str | None]:
    """The arXiv ID and the DOI that an entry prints."""
    arxiv, doi = ARXIV.search(text), DOI.search(text)
    # "1409.0473" alone could be pages.
    named = arxiv and re.search(r"(?i)arxiv|corr|abs/", text)
    return arxiv[1] if arxiv and named else None, doi[0].rstrip(".,;)") if doi else None


def cited_in(text: str, references: ReferenceList) -> list[Reference]:
    """The entries that a sentence of the paper cites, in order."""
    found: list[Reference | None] = []
    keyed = references.by_key
    if keyed:
        for match in _CITED_NUMBERS.finditer(text):
            numbers: list[int] = []
            for dash, digits in re.findall(r"([\u2013-])?\s*(\d+)", match[1]):
                if dash and numbers and 0 < int(digits) - numbers[-1] <= 12:
                    numbers += range(numbers[-1] + 1, int(digits))
                numbers.append(int(digits))
            found += [keyed.get(str(number)) for number in numbers]
        for match in _CITED_LABELS.finditer(text):
            found += [keyed.get(label) for label in re.split(r"\s*[,;]\s*", match[1])]
    else:
        for match in _CITED_NAMES.finditer(text):
            surname, year = squash(match["first"]), int(match["year"])
            found.append(
                next(
                    (e for e in references.entries if e.surname == surname and e.year == year), None
                )
            )
    return list(dict.fromkeys(entry for entry in found if entry))


def without_citations(text: str) -> str:
    """A sentence without its citations, to search with: the names are not what it is about."""
    text = _CITED_NUMBERS.sub(" ", text)
    text = re.sub(r"\([^()]{0,500}\b(?:19|20)\d{2}[a-z]?\)", " ", text)
    return " ".join(_CITED_NAMES.sub(" ", text).split())


@dataclass(frozen=True)
class Wanted:
    """A work that several papers cite and the library does not have."""

    reference: Reference
    cited_by: tuple[str, ...]


def often_cited(
    lists: Mapping[str, ReferenceList], library: Shelf, *, least: int = 2
) -> list[Wanted]:
    """The works that at least ``least`` of the papers cite, most cited first, without those in the
    library."""
    # How each work is written, over all the lists: the spelling most of them agree on is shown.
    written: dict[str, list[Reference]] = defaultdict(list)
    for references in lists.values():
        for entry in references.entries:
            # A list of authors that was taken for a title is no work.
            named = "," in entry.title and _is_names(entry.title)
            if len(entry.squashed_title) >= MIN_SHARED_TITLE and not named:
                written[entry.squashed_title[:TITLE_START]].append(entry)
    found: list[Wanted] = []
    for start, entries in written.items():
        surname = Counter(e.surname for e in entries).most_common(1)[0][0]
        cited_by = tuple(name for name, each in lists.items() if each.has(start, surname))
        if len(cited_by) < least or any(
            map(library.copy_of, dict.fromkeys(e.text for e in entries))
        ):
            continue
        best = Counter(e.title for e in entries if e.surname == surname).most_common(1)[0][0]
        shown = next(e for e in entries if e.title == best and e.surname == surname)
        year = Counter(e.year for e in entries if e.year).most_common(1)
        found.append(Wanted(replace(shown, year=year[0][0] if year else None), cited_by))
    found.sort(key=lambda w: (-len(w.cited_by), -(w.reference.year or 0), w.reference.title))
    return found


class ReferenceLists:
    """The reference lists of the papers in the library, each read from its pages once. A paper's
    text never changes, so they are kept in memory."""

    def __init__(self, keep: int = 2_000) -> None:
        self._lists: OrderedDict[str, ReferenceList] = OrderedDict()
        self._keep = keep

    async def of(self, session: AsyncSession, paper_ids: Iterable[str]) -> dict[str, ReferenceList]:
        wanted = list(dict.fromkeys(paper_ids))
        found = {name: self._lists[name] for name in wanted if name in self._lists}
        missing = [name for name in wanted if name not in found]
        for at in range(0, len(missing), PAPERS_AT_ONCE):
            some = missing[at : at + PAPERS_AT_ONCE]
            pages: dict[str, list[str]] = {name: [] for name in some}
            rows = await session.execute(
                select(PaperPage.paper_id, PaperPage.text)
                .where(PaperPage.paper_id.in_(some))
                .order_by(PaperPage.paper_id, PaperPage.page_number)
            )
            for row in rows:
                pages[row.paper_id].append(row.text)
            # Reading a long list takes some milliseconds: other requests go on meanwhile.
            read = await asyncio.to_thread(_read_all, pages)
            found |= read
            self._lists.update(read)
        for name in wanted:
            self._lists.move_to_end(name)
        while len(self._lists) > self._keep:
            self._lists.popitem(last=False)
        return found


def _read_all(papers: Mapping[str, Sequence[str]]) -> dict[str, ReferenceList]:
    return {name: read_references(clean_pages(pages)) for name, pages in papers.items()}
