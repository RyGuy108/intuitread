"""A draft the researcher is writing: its text, its sentences, and the papers each of them cites.

No AI is involved. Which paper a citation means is worked out from the draft itself (its reference
list, its BibTeX) and the library's own records, so that a claim is never held against a paper that
the draft does not cite.
"""

import io
import re
import zipfile
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass, field
from functools import cached_property
from operator import itemgetter
from xml.etree import ElementTree

from app.db.models import Paper, TeamPaper
from app.domain.letters import plain_letters
from app.services.cross_paper import surname
from app.services.evidence_validator import page_bodies
from app.services.library_search import sentence_spans
from app.services.pdf_text import extract_pdf, without_long_runs
from app.services.review_export import cite_key

# What a Word file may unpack to. A thesis is a few megabytes of XML.
MAX_XML_BYTES = 40 * 1024 * 1024
MIN_WORDS = 5
MIN_TITLE = 12
# A title that was shortened or got a new subtitle is still known by how it starts.
TITLE_START = 40
# How far down the title of a draft may stand, under a line on where it was submitted.
TITLE_LINES = 8


class UnreadableDraftError(ValueError):
    """The file is not one a draft can be read from."""


# Files -------------------------------------------------------------------------------------------


def read_draft(name: str, data: bytes) -> str:
    """The text of a draft: a Word file, a PDF, or a LaTeX, Markdown or text file as it is."""
    if data.startswith(b"%PDF"):
        # Raises InvalidPdfError. Without running heads, a sentence goes on over the page.
        text = "\n".join(page_bodies(extract_pdf(data).pages))
    elif data.startswith(b"PK"):
        text = _word_text(data)
    elif b"\x00" in data[:4096]:
        raise UnreadableDraftError(
            "this kind of file can't be read. Use a Word (.docx), PDF, LaTeX, Markdown or text file"
        )
    else:
        try:
            text = data.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = data.decode("cp1252", errors="replace")
    text = without_long_runs(text.replace("\r\n", "\n").replace("\r", "\n"))
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    if not text:
        raise UnreadableDraftError(f"{name} has no text to read. It may be a scan")
    return text


_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_M = "{http://schemas.openxmlformats.org/officeDocument/2006/math}"
_FALLBACK = "{http://schemas.openxmlformats.org/markup-compatibility/2006}Fallback"


def _word_text(data: bytes) -> str:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            if archive.getinfo("word/document.xml").file_size > MAX_XML_BYTES:
                raise UnreadableDraftError("this Word file is too large")
            with archive.open("word/document.xml") as document:
                xml = document.read(MAX_XML_BYTES + 1)
        if len(xml) > MAX_XML_BYTES or b"<!DOCTYPE" in xml or b"\x00" in xml[:100]:
            raise UnreadableDraftError("this Word file can't be read")
        root = ElementTree.fromstring(xml)
    except (
        KeyError,
        zipfile.BadZipFile,
        ElementTree.ParseError,
        RuntimeError,
        ValueError,
    ) as error:
        raise UnreadableDraftError("this is not a Word file (.docx) that can be read") from error
    paragraphs: list[str] = []

    def walk(node: ElementTree.Element, into: list[str]) -> None:
        for child in node:
            if child.tag == f"{_W}p":  # one inside another is a text box
                own: list[str] = []
                walk(child, own)
                paragraphs.append("".join(own).strip())
            elif child.tag in (f"{_W}t", f"{_M}t"):
                into.append(child.text or "")
            elif child.tag in (f"{_W}tab", f"{_W}br", f"{_W}cr"):
                into.append(" ")
            elif child.tag == f"{_W}noBreakHyphen":
                into.append("-")
            elif child.tag not in (_FALLBACK, f"{_W}pPr", f"{_W}rPr"):
                # Deleted text and field codes have tags of their own, so they stay out.
                walk(child, into)

    try:
        walk(root, [])
    except RecursionError as error:
        raise UnreadableDraftError("this Word file can't be read") from error
    return "\n\n".join(text for text in paragraphs if text)


# The text ----------------------------------------------------------------------------------------

_BIB_ENTRY = re.compile(r"(?m)^[ \t]*@(?!comment|string|preamble)[A-Za-z]+\s*\{\s*([^,\s{}]+)\s*,")
_BIB_ITEM = re.compile(r"\\bibitem\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}")
_BIB_TITLE = re.compile(r"(?is)\btitle\s*=\s*[{\"](.+?)[}\"]\s*(?:,\s*\n|\n|\}|$)")
_LIST_HEADING = re.compile(
    r"(?im)^[ \t]*(?:#+[ \t]*|\\(?:section|chapter)\*?\{)?(?:\d+\.?[ \t]+)?"
    r"(?:references|bibliography|works cited|literature cited|reference list)\}?"
    r"[ \t]*:?[ \t]*$"
)
_AFTER_LIST = re.compile(
    r"(?im)^[ \t]*(?:#+[ \t]*|\\(?:section|chapter)\*?\{)?"
    r"(?:appendix|appendices|supplementary|supplemental|acknowledge?ments?)\b"
)
_NUMBERED = re.compile(r"(?m)^[ \t]*\[?(\d{1,3})(?:\]|[.)])[ \t]+(?=\S)")
DOI = re.compile(r"10\.\d{4,9}/[^\s\"{}<>]+")
ARXIV = re.compile(r"\b(\d{4}\.\d{4,5})(?:v\d+)?\b")

_COMMENT = re.compile(r"(?m)(?<!\\)%.*$")
_LEFT_OUT = re.compile(
    r"\\begin\{(equation|align|gather|multline|eqnarray|displaymath|tabular|tabularx|tikzpicture|"
    r"algorithm|algorithmic|lstlisting|verbatim|minted)(\*?)\}.*?\\end\{\1\2\}",
    re.DOTALL,
)
_HEADING = re.compile(
    r"^\s*(?:#{1,6}\s+(?P<md>.+)|\\(?:chapter|(?:sub)*section|(?:sub)?paragraph)\*?\{(?P<tex>[^{}]+)\}.*)$"
)
# As in "\paragraph{Models.} We train two": the text goes on in the heading's line.
_TEX_HEADING_THEN_TEXT = re.compile(
    r"(?m)^([ \t]*\\(?:chapter|(?:sub)*section|(?:sub)?paragraph)\*?\{[^{}]+\}"
    r"(?:[ \t]*\\label\{[^{}]*\})?)[ \t]*(?=\S)"
)
_NUMBERED_HEADING = re.compile(r"^\s*(?:\d+(?:\.\d+)*\.?|[IVX]+\.)\s+([A-Z][^.?!]{2,70})$")
_KNOWN_HEADING = re.compile(
    r"^\s*(?:abstract|introduction|background|related works?|methods?|methodology|results|"
    r"discussion|conclusions?|limitations|experiments|(?:literature|theoretical) \w+)\s*$",
    re.IGNORECASE,
)
_MARKUP_LINE = re.compile(r"^\s*\\(?!\w*cite)\w+\*?(?:\[[^\]]*\])?(?:\{[^{}]*\})*\s*$")
_ENDS = re.compile(r"[.?!][\"'\u201d\u2019)\]}]*$")


@dataclass(frozen=True)
class Cite:
    """One paper that a sentence cites: as the draft names it, and which it is in the library."""

    label: str
    paper_id: str | None = None


@dataclass(frozen=True)
class DraftSentence:
    text: str
    section: str
    cites: tuple[Cite, ...] = ()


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


@dataclass
class Draft:
    """A draft taken apart: what it says, and the works its reference list names."""

    sentences: list[DraftSentence]
    # Numbers are cited but there is no list to say what they stand for.
    list_missing: bool = False


@dataclass
class _References:
    text: str = ""
    # By number, and by BibTeX key.
    numbered: dict[int, str] = field(default_factory=dict)
    keyed: dict[str, str] = field(default_factory=dict)

    @cached_property
    def squashed(self) -> str:
        return squash(self.text)


def _take_out(text: str, pattern: re.Pattern[str], ends: re.Pattern[str]) -> tuple[str, list[str]]:
    """The text without the entries that start at each match, and those entries."""
    starts = [m.start() for m in pattern.finditer(text)]
    if not starts:
        return text, []
    entries: list[str] = []
    kept, at = [text[: starts[0]]], 0
    for start, following in zip(starts, [*starts[1:], len(text)], strict=True):
        end = ends.search(text, start, following)
        at = end.end() if end else following
        entries.append(text[start:at])
        kept.append(text[at:following])
    return "".join(kept), entries


_BIB_END = re.compile(r"(?m)^[ \t]*\}[ \t]*$|\}\}[ \t]*$")
_NEVER = re.compile(r"(?!)")
_ITEM_END = re.compile(r"(?=\\end\{thebibliography\})")


def _split(text: str) -> tuple[str, _References]:
    """The draft's own words, and its references."""
    found = _References()
    text, entries = _take_out(text, _BIB_ENTRY, _BIB_END)
    for entry in entries:
        if match := _BIB_ENTRY.search(entry):
            found.keyed[match.group(1).lower()] = entry
    text, items = _take_out(text, _BIB_ITEM, _ITEM_END)
    for item in items:
        if match := _BIB_ITEM.search(item):
            found.keyed[match.group(1).strip().lower()] = item
    headings = list(_LIST_HEADING.finditer(text))
    listed = ""
    if headings:
        start = headings[-1]
        after = _AFTER_LIST.search(text, start.end())
        end = after.start() if after else len(text)
        listed = text[start.end() : end]
        text = text[: start.start()] + "\n\n" + text[end:]
    found.numbered = _numbered(listed)
    _, lettered = _take_out(listed, _ALPHA_ENTRY, _NEVER)
    for entry in lettered:
        if match := _ALPHA_ENTRY.search(entry):
            found.keyed[match.group(1).lower()] = entry
    found.text = "\n".join([listed, *entries, *items])
    return text, found


def _numbered(listed: str) -> dict[int, str]:
    # A year or a page at the start of a line is no entry's number: they count up by one.
    starts: list[re.Match[str]] = []
    for match in _NUMBERED.finditer(listed):
        if int(match.group(1)) == len(starts) + 1:
            starts.append(match)
    if len(starts) > 1 or (starts and len(listed) < 600):
        ends = [m.start() for m in starts[1:]] + [len(listed)]
        return {
            n: listed[match.end() : end]
            for n, (match, end) in enumerate(zip(starts, ends, strict=True), 1)
        }
    # Word numbers a list without writing the numbers down.
    entries = [entry for entry in re.split(r"\n\s*\n", listed) if entry.strip()]
    return dict(enumerate(entries, 1)) if len(entries) > 1 else {}


# Citations ---------------------------------------------------------------------------------------

_TEX_CITE = re.compile(
    r"\\(?!nocite)[A-Za-z]{0,20}cite[A-Za-z]{0,20}\*?(?:\[[^\]]{0,500}\]){0,2}\{([^{}]+)\}"
)
_MD_CITE = re.compile(r"(?:^|(?<=[\s\[(;,-]))@([A-Za-z][\w:.\-]*\w)")
# LaTeX's "alpha" style: [VSP+17], from the authors' initials and the year.
_ALPHA = r"[A-Z][A-Za-z]{0,4}\+?\d{2}[a-z]?"
_ALPHAS = re.compile(rf"\[({_ALPHA}(?:\s*[,;]\s*{_ALPHA})*)\]")
_ALPHA_ENTRY = re.compile(rf"(?m)^[ \t]*\[({_ALPHA})\]")
_NUMBERS = re.compile(r"\[(\d{1,3}(?:\s*[,;\u2013-]\s*\d{1,3})*)\]")
_PARTICLE = r"(?:(?:van|von|de|der|den|del|della|di|da|dos|du|la|le|el|al|ter|ten)\s+){0,4}"
_NAME = rf"{_PARTICLE}[^\W\d_a-z][\w'\u2019\-]{{1,40}}"
_AUTHOR_YEAR = re.compile(
    rf"(?P<first>{_NAME})"
    rf"(?P<more>(?:,\s*{_NAME}){{0,15}},?\s+(?:and|&)\s+(?P<last>{_NAME})|,?\s+et\s+al\.?)?"
    r"(?:'s|\u2019s)?(?P<gap>,?\s*[(\[]?\s*)(?P<year>(?:19|20)\d{2})[a-z]?\b"
)


class _Citations:
    """Finds what each sentence cites."""

    def __init__(self, references: _References, library: Sequence[Record]) -> None:
        self._references = references
        self._library = [record for record in library if record.title.strip()]
        self._shelf = Shelf(self._library)
        self._keys = {
            key.lower(): record
            for record in reversed(self._library)
            for key in (record.key, record.cite_key or record.key)
        }
        self.list_missing = False

    def of(self, text: str) -> tuple[Cite, ...]:
        found = [*self._by_key(text), *self._by_number(text), *self._by_name(text)]
        # The same paper may be named and cited: "Vaswani et al. [12]".
        seen: dict[str, Cite] = {}
        for cite in found:
            seen.setdefault(cite.paper_id or cite.label, cite)
        return tuple(seen.values())

    def _by_key(self, text: str) -> list[Cite]:
        keys = [k.strip() for m in _TEX_CITE.finditer(text) for k in m.group(1).split(",")]
        keys += [m.group(1) for m in _MD_CITE.finditer(text)]
        lettered = [k for m in _ALPHAS.finditer(text) for k in re.split(r"\s*[,;]\s*", m.group(1))]
        # "[GPT24]" is a citation only where the reference list has it.
        keys += [k for k in lettered if k.lower() in self._references.keyed]
        return [self._keyed(key) for key in keys if key]

    def _keyed(self, key: str) -> Cite:
        entry = self._references.keyed.get(key.lower())
        # What the entry says goes before what its key looks like.
        if entry is not None:
            record = self._entry(entry)
            return Cite(_named(entry) or key, record.id if record else None)
        record = self._keys.get(key.lower()) or self._like_key(key)
        return Cite(key, record.id if record else None)

    def _like_key(self, key: str) -> Record | None:
        """ "vaswani2017" or "Vaswani17", when only one paper fits."""
        plain = squash(key)
        fits = [
            r
            for r in self._library
            if r.surnames
            and r.year
            and len(r.surnames[0]) > 2
            and re.match(rf"{r.surnames[0]}(?:etal)?(?:{r.year}|{r.year % 100:02d})(?!\d)", plain)
        ]
        return fits[0] if len(fits) == 1 else None

    def _by_number(self, text: str) -> list[Cite]:
        found: list[Cite] = []
        entries = self._references.numbered
        for match in _NUMBERS.finditer(text):
            numbers: list[int] = []
            for dash, digits in re.findall(r"([\u2013-])?\s*(\d+)", match.group(1)):
                number = int(digits)
                if dash and numbers and 0 < number - numbers[-1] <= 12:
                    numbers += range(numbers[-1] + 1, number)
                numbers.append(number)
            if 0 in numbers or (entries and max(numbers) > len(entries)):
                continue  # an interval, such as [0, 1]
            for number in numbers:
                if not entries:
                    self.list_missing = True
                    found.append(Cite(f"[{number}]"))
                    continue
                entry = entries[number]
                record = self._entry(entry)
                found.append(Cite(f"[{number}] {_short(entry)}", record.id if record else None))
        return found

    def _entry(self, entry: str) -> Record | None:
        return self._shelf.copy_of(entry)

    def _by_name(self, text: str) -> list[Cite]:
        found: list[Cite] = []
        for match in _AUTHOR_YEAR.finditer(text):
            first, year = _last_word(match["first"]), int(match["year"])
            last = _last_word(match["last"]) if match["last"] else None
            label = " ".join(f"{match['first']}{match['more'] or ''} {year}".split())
            fits = [
                r
                for r in self._library
                if r.year
                and abs(r.year - year) <= 1
                and r.surnames[:1] == (first,)
                and (last is None or last in r.surnames)
            ]
            listed = self._references.squashed
            if listed:
                fits = [r for r in fits if _titled(r, listed)]
            # A preprint and its published version are often a year apart.
            fits = [r for r in fits if r.year == year] or fits
            if fits:
                found += [Cite(label, r.id) for r in fits]
            elif self._is_citation(match, text, first):
                found.append(Cite(label))
        return found

    def _is_citation(self, match: re.Match[str], text: str, first: str) -> bool:
        """Whether a name with a year that the library does not know is a work at all: "ImageNet
        2012" and "In June 2020" are not."""
        inside = text.count("(", 0, match.start()) > text.count(")", 0, match.start())
        if not inside and "(" not in match["gap"] and "[" not in match["gap"]:
            return False
        if match["first"].isupper() and not match["more"] and "," not in match["gap"]:
            return False  # a venue: "(NIPS 2017)"
        if self._references.squashed:
            return first in self._references.squashed
        return bool(match["more"]) or ("," in match["gap"] and inside)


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


def _named(entry: str) -> str:
    """What an entry of the reference list calls its work: a key says little by itself."""
    if match := _BIB_TITLE.search(entry):
        return _short(match.group(1))
    return "" if _BIB_ENTRY.search(entry) else _short(_BIB_ITEM.sub("", entry))


def _short(entry: str) -> str:
    text = " ".join(re.sub(r"[{}\\]", "", entry).split())
    return text if len(text) <= 90 else text[:90].rsplit(" ", 1)[0] + "\u2026"


# Sentences ---------------------------------------------------------------------------------------


def take_apart(text: str, library: Sequence[Record]) -> Draft:
    text = without_long_runs(text.replace("\r\n", "\n"))
    if "\\begin{document}" in text or _TEX_CITE.search(text) or "\\section" in text:
        text = _COMMENT.sub("", text)
        before, begins, after = text.partition("\\begin{document}")
        if begins:
            # A .bib file pasted above the document still counts.
            entries = "".join(_take_out(before, _BIB_ENTRY, _BIB_END)[1])
            body, _, rest = after.partition("\\end{document}")
            text = f"{body}\n\n{entries}\n\n{rest}"
        text = _LEFT_OUT.sub(" ", text)
    body, references = _split(text)
    citations = _Citations(references, library)
    sentences: list[DraftSentence] = []
    section = ""
    for block in re.split(r"\n[ \t]*\n", _spaced_headings(body)):
        for start, end in sentence_spans(block):
            raw = block[start:end].strip()
            if heading := _heading(raw):
                section = heading
                continue
            words = " ".join(raw.split())
            if len(words.split()) < MIN_WORDS or not _ENDS.search(words):
                continue  # a title, a table's row or a list of names
            sentences.append(DraftSentence(words, section, citations.of(words)))
    return Draft(sentences, citations.list_missing)


def _spaced_headings(body: str) -> str:
    """A heading or a line of markup is a block of its own, whatever stands under it."""
    body = _TEX_HEADING_THEN_TEXT.sub(r"\1\n", body)
    lines = [
        f"\n{line}\n" if _heading(line) or _MARKUP_LINE.match(line) else line
        for line in body.split("\n")
    ]
    return "\n".join(lines)


def _heading(line: str) -> str:
    line = line.strip()
    if "\n" in line or len(line) > 160:
        return ""
    if match := _HEADING.match(line):
        return " ".join((match["md"] or match["tex"]).split()).strip("#* ")
    if match := _NUMBERED_HEADING.match(line):
        return " ".join(match.group(1).split())
    return line if _KNOWN_HEADING.match(line) else ""


_TEX_TITLE = re.compile(r"\\title\{([^{}]+)\}")


def is_own_copy(record: Record, text: str) -> bool:
    """Whether a paper in the library is the draft itself: the draft has its title. A paper that is
    only named near the top, or listed under a short draft, is not."""
    if len(record.squashed) < MIN_TITLE:
        return False
    if match := _TEX_TITLE.search(text):
        return squash(match.group(1)) == record.squashed
    lines = [squash(line) for line in text[:3000].splitlines()]
    top = [line for line in lines if line][:TITLE_LINES]
    # A PDF breaks a long title into lines.
    return any(
        "".join(top[start:end]) == record.squashed
        for start in range(len(top))
        for end in range(start + 1, min(start + 4, len(top)) + 1)
    )


def draft_title(text: str, filename: str = "") -> str:
    """A name for a draft: its LaTeX title, its file's name, or how it begins."""
    if match := _TEX_TITLE.search(text):
        return " ".join(match.group(1).split())[:300]
    if filename:
        return filename[:300]
    first = next((line.strip("#*\\ \t") for line in text.splitlines() if line.strip()), "Draft")
    return first if len(first) <= 80 else first[:80].rsplit(" ", 1)[0] + "\u2026"
