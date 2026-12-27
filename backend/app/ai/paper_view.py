"""The text of a paper as the savings have the model read it (app.ai.savings): without a long
appendix, or with its sentences numbered so that they can be cited without being copied out."""

import re
from collections.abc import Container, Sequence
from dataclasses import dataclass, field

from app.services.library_search import reference_list, sentence_spans

Pages = list[tuple[int, str]]

# A shorter appendix costs less to keep than being asked for it now and then.
LONG_APPENDIX = 15_000
CONTENTS_LINES = 40
_HEADING = re.compile(
    r"(?m)^\s*((?:(?i:appendix|appendices|supplementary|supplemental)\b|[A-Z](?:\.\d+)*\.?\s+[A-Z]"
    r"|(?:Table|Figure|Fig\.|Algorithm|Theorem|Lemma|Proposition|Proof of)\s+[A-Z]?\.?\d*).{3,90})$"
)
_OPENS = re.compile(
    r"(?m)^\s*(?:(?i:appendix|appendices|supplementary|supplemental)\b.{0,70}"
    r"|A\.?\s+[A-Z][A-Za-z]+\b(?!,|\.).{0,70})$"
)
# Set before a sentence's number. Papers use [12] and § for things of their own.
MARK = "\u00b6"
_CITED = re.compile(rf"{MARK}\s*(\d+)(?:\s*[-\u2013]\s*{MARK}?\s*(\d+))?")
_IN_ANSWER = re.compile(rf"\s*[\[(]?{MARK}\s*\d+(?:\s*(?:[-\u2013,;]|and)\s*{MARK}?\s*\d+)*[\])]?")
_PIECE = re.compile(rf"(?={MARK}\d+ )")
# The most sentences in a row that one citation may stand for.
LONGEST = 6


@dataclass(frozen=True)
class PaperView:
    pages: Pages
    # What was left out of ``pages``, and a line for each part of it.
    appendix: Pages = field(default_factory=list)
    contents: str = ""
    # The numbered sentences. Empty when the model copies its quotes.
    sentences: dict[int, str] = field(default_factory=dict)

    def quotes(self, cited: Sequence[str]) -> list[str]:
        """The paper's words for the numbers in ``cited``. What holds no number is left as it is:
        the check against the paper, which every quote goes through, then decides."""
        if not self.sentences:
            return list(cited)
        found: list[str] = []
        for quote in cited:
            spans = list(_CITED.finditer(quote))
            if not spans:
                found.append(quote)
            for span in spans:
                first = int(span[1])
                last = min(int(span[2] or first), first + LONGEST - 1)
                words = [self.sentences[n] for n in range(first, last + 1) if n in self.sentences]
                found.append(" ".join(words) or quote)
        return list(dict.fromkeys(found))

    def answer(self, text: str) -> str:
        """An answer without the numbers, which mean nothing to a reader."""
        return _IN_ANSWER.sub("", text) if self.sentences else text


def view(pages: Sequence[tuple[int, str]], *, appendix_apart: bool, numbered: bool) -> PaperView:
    body, appendix = split_appendix(pages) if appendix_apart else (list(pages), [])
    contents = _contents(appendix)
    sentences: dict[int, str] = {}
    if numbered:
        body = _number(body, sentences)
        appendix = _number(appendix, sentences)
    return PaperView(body, appendix, contents, sentences)


def excerpt(marked: Pages, wanted: Container[int]) -> Pages:
    """The numbered sentences in ``wanted``, on their pages and in the paper's order."""
    found: Pages = []
    for page, text in marked:
        parts: list[str] = []
        gap = False
        for piece in _PIECE.split(text):
            number = re.match(rf"{MARK}(\d+) ", piece)
            if number is None or int(number[1]) not in wanted:
                gap = gap or bool(piece.strip())
                continue
            if gap:
                parts.append("[...] ")
            gap = False
            parts.append(piece)
        if parts:
            found.append((page, "".join(parts) + ("[...]" if gap else "")))
    return found


def split_appendix(pages: Sequence[tuple[int, str]]) -> tuple[Pages, Pages]:
    """The paper up to the end of its references, and a long appendix after them. The page they
    meet on is in both, each with its own part."""
    in_references = False
    for at, (number, text) in enumerate(pages):
        starts, _ = reference_list(text, in_references)
        ends = None if starts is None else _first_heading(text, starts)
        in_references = starts is not None and ends is None
        if ends is not None:
            appendix = [(number, text[ends:]), *pages[at + 1 :]]
            if sum(len(part) for _, part in appendix) < LONG_APPENDIX:
                break
            return [*pages[:at], (number, text[:ends])], appendix
    return list(pages), []


def _first_heading(text: str, after: int) -> int | None:
    """Where the first heading of an appendix stands. A line of a reference can look like one, but
    names several people or a year; a cut among the references would hide what "[12]" is."""
    for found in _OPENS.finditer(text, after):
        line = found[0].strip()
        if "," not in line and not re.search(r"\b(?:19|20)\d\d\b|\.$|\band\b\s*$", line):
            return found.start()
    return None


def _contents(appendix: Pages) -> str:
    lines = [
        f"p. {number}: {' '.join(found[1].split())}"
        for number, text in appendix
        for found in _HEADING.finditer(text)
        if found[1].count(",") < 2
    ]
    # Of a long list, some from all over it.
    step = max(1, -(-len(lines) // CONTENTS_LINES))
    return "\n".join(lines[::step])


def _number(pages: Pages, sentences: dict[int, str]) -> Pages:
    marked: Pages = []
    for page, text in pages:
        parts: list[str] = []
        done = 0
        for start, end in sentence_spans(text):
            number = len(sentences) + 1
            sentences[number] = " ".join(text[start:end].split())
            parts.append(f"{text[done:start]}{MARK}{number} {text[start:end].lstrip()}")
            done = end
        marked.append((page, "".join(parts) + text[done:]))
    return marked
