"""Check that every quote the AI cites really appears in the paper.

Adapted from Research Atlas, where quotes were checked against a paper's abstract. Here they
are checked against the full text extracted from the PDF, page by page, so each citation can
point the reader at the page it came from.

A sentence that runs over a page break is often quoted only up to the break, which can leave out
the very condition a claim depends on ("faster than recurrent layers when the sequence"). Such a
quote is completed from the next page, always with the paper's own words, and cites both pages.
"""

import re
import unicodedata
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass

# Hyphens inside words are ignored: the same word may be split over two lines in the PDF
# ("self-\nattention"), and which hyphens were only line breaks can't always be known. A hyphen
# between digits stays, so "3-5" never matches "35".
_WORD_HYPHEN = re.compile(r"(?<=\w)-\s*(?=[^\W\d])|(?<=[^\W\d])-\s*(?=\d)")
_DIGIT_BREAK = re.compile(r"(?<=\d)-\s+(?=\d)")
_POWER = re.compile(r"\^\{([^{}]*)\}")
_SPACE = re.compile(r"\s+")
_QUOTES = str.maketrans(
    {"\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"'}
    | dict.fromkeys(("\u2010", "\u2011", "\u2012", "\u2013", "\u2212"), "-")
)
MIN_QUOTE_CHARS = 12


# How far a quote is carried on to reach the end of its sentence, in characters. Beyond this the
# text is more likely a table or an equation than a sentence.
MAX_COMPLETION = 500
# A quote that stops this close to the end of a page stopped because of the page break.
NEAR_BREAK = 200

_ENDS = re.compile(r"[.?!][\"'\u201d\u2019)\]]*(?=\s+[\"'\u201c\u2018(\[]?[A-Z0-9]|\s*$)")
_ABBREVIATION = re.compile(
    r"(?:\b(?i:e\.g|i\.e|et al|cf|vs|figs?|eqs?|secs?|tab|refs?|no|resp|approx|dr|st)|\b[A-Z])$"
)
_FINISHED = re.compile(r"[.?!:;][\"'\u201d\u2019)\]]*$")
# What a claim depends on, when a quote stops just before it.
_CONDITION = re.compile(
    r"[\s,]*(?:when|whenever|if|unless|only|provided|providing|assuming|as long as|given that|"
    r"except|although|though|but|under the|in the case)\b",
    re.IGNORECASE,
)
_PAGE_NUMBER = re.compile(r"(?:page )?(?:#|[ivxl]+)(?: ?(?:/|of) ?#)?")
_CAPTION = re.compile(r"(?:figure|fig\.|table|algorithm)\s*\d+\s*[:.]", re.IGNORECASE)
_FOOTNOTE = re.compile(r"(?:\d{1,2}|[*\u2217\u2020\u2021\u00a7\u00b6])\s?(?:[A-Z]|https?:)")
# Lower case at the start of a line, but not a panel's label ("(a) Full attention").
_GOES_ON = re.compile(r"(?!\([a-z]\))[a-z(]")


@dataclass(frozen=True)
class Citation:
    quote: str
    page_number: int
    # The page the quote ends on, when it runs over a page break.
    page_end: int | None = None

    def as_dict(self) -> dict[str, str | int]:
        found: dict[str, str | int] = {"quote": self.quote, "page_number": self.page_number}
        return found | ({"page_end": self.page_end} if self.page_end else {})

    @property
    def pages(self) -> str:
        """ "p. 6", or "pp. 6-7" for a quote that runs over a page break."""
        if self.page_end:
            return f"pp. {self.page_number}-{self.page_end}"
        return f"p. {self.page_number}"


@dataclass(frozen=True)
class ValidatedQuotes:
    citations: tuple[Citation, ...]
    rejected: tuple[str, ...]


def comparable_text(value: str) -> str:
    """Normalize away PDF artifacts (ligatures, hyphens in words, wrapping) but nothing else."""
    value = unicodedata.normalize("NFKC", value)
    value = value.replace("\u00ad\n", "-\n").replace("\u00ad", "").translate(_QUOTES)
    # "10^-21" and "10-21" are the same words of the paper, and so are "2^{k/8}" and "2k/8" (see
    # pdf_text).
    value = _POWER.sub(r"\1", value).replace("^", "")
    value = _DIGIT_BREAK.sub("-", _WORD_HYPHEN.sub("", value))
    return _SPACE.sub(" ", value).strip().casefold()


def validate_quotes(pages: Sequence[tuple[int, str]], quotes: Sequence[str]) -> ValidatedQuotes:
    whole = [comparable_text(text) for _, text in pages]
    bodies = page_bodies([text for _, text in pages])
    citations: list[Citation] = []
    rejected: list[str] = []
    seen: set[str] = set()
    for quote in quotes:
        needle = _needle(quote)
        if len(needle) < MIN_QUOTE_CHARS:
            rejected.append(quote)
            continue
        if needle in seen:
            continue
        text = " ".join(quote.split())
        last: int | None = None
        first = next((i for i, page in enumerate(whole) if needle in page), None)
        if first is not None:
            text, first, last = _completed(bodies, first, text)
        else:
            first = next(
                (i for i in range(len(whole) - 1) if _spans(whole, bodies, i, needle)), None
            )
            last = first + 1 if first is not None else None
        if first is None:
            rejected.append(quote)
            continue
        # Two halves of one sentence, quoted apart, are completed to the same quote.
        finished = _needle(text)
        repeats = last is not None and any(finished in _needle(c.quote) for c in citations)
        if finished not in seen and not repeats:
            citations.append(
                Citation(
                    quote=text,
                    page_number=pages[first][0],
                    page_end=pages[last][0] if last is not None else None,
                )
            )
        seen |= {needle, finished}
    return ValidatedQuotes(citations=tuple(citations), rejected=tuple(rejected))


def is_cut_short(quote: str) -> bool:
    """Whether a quote stops before its sentence does."""
    return not _FINISHED.search(quote.strip())


def _needle(quote: str) -> str:
    return comparable_text(quote).strip(" .\"'")


def _spans(whole: Sequence[str], bodies: Sequence[str], index: int, needle: str) -> bool:
    """Whether the quote runs from this page onto the next, with or without the page number,
    running head or footnote that stands between the two halves."""
    if needle in f"{whole[index]} {whole[index + 1]}":
        return True
    return any(
        needle in comparable_text(f"{body}\n{following}")
        for body in _with_and_without_footnotes(bodies[index])
        for following in {bodies[index + 1], _continuation(bodies[index + 1])}
    )


def page_bodies(pages: Sequence[str]) -> list[str]:
    """Each page's text without its page number and running head or foot."""

    def key(line: str) -> str:
        return re.sub(r"\d+", "#", line.strip().lower())

    split = [[line for line in page.split("\n") if line.strip()] for page in pages]
    repeated = Counter(k for lines in split for k in {key(x) for x in (*lines[:2], *lines[-2:])})

    def is_furniture(line: str) -> bool:
        found = key(line)
        return bool(_PAGE_NUMBER.fullmatch(found)) or (len(found) > 3 and repeated[found] >= 3)

    for lines in split:
        for end in (0, -1):
            for _ in range(2):
                if lines and is_furniture(lines[end]):
                    lines.pop(end)
    return ["\n".join(lines) for lines in split]


def _with_and_without_footnotes(body: str) -> list[str]:
    """The page, and the page up to what may be a footnote at its end."""
    lines = body.split("\n")
    for index in range(max(1, len(lines) * 2 // 3), len(lines)):
        if _FOOTNOTE.match(lines[index]):
            return [body, "\n".join(lines[:index])]
    return [body]


def _continuation(body: str) -> str:
    """Where a page takes up the sentence the page before it left unfinished: at its top, or below
    the figure or table that stands there. "" when it takes up none."""
    if _GOES_ON.match(body):
        return body
    lines = body.split("\n")
    captioned = False
    for index, line in enumerate(lines[1:], 1):
        captioned = captioned or bool(_CAPTION.match(lines[index - 1]))
        before = lines[index - 1].strip()
        ended = _FINISHED.search(before) and not _ABBREVIATION.search(before.rstrip("."))
        if captioned and ended:
            if _GOES_ON.match(line):
                return "\n".join(lines[index:])
            captioned = False  # the text after this caption starts a sentence of its own
    return ""


def _completed(bodies: Sequence[str], index: int, quote: str) -> tuple[str, int, int | None]:
    """The quote, carried on to the end of its sentence where a page break or a condition it
    leaves out cut it short, with the first page and, over a page break, the last."""
    spot = _locate(bodies[index], quote)
    if spot is None:
        return quote, index, None
    first, last = index, None
    taken_up = _continuation(bodies[index])
    if index and taken_up and quote[0].islower() and len(bodies[index]) - len(taken_up) == spot[0]:
        start = _sentence_before(bodies[index - 1])
        if start:
            quote, first, last = f"{start} {quote}", index - 1, index
    if not is_cut_short(quote):
        return quote, first, last
    for body in reversed(_with_and_without_footnotes(bodies[index])):
        spot = _locate(body, quote if last is None else quote[-200:])
        if spot is None:
            continue
        rest = body[spot[1] :]
        end = _sentence_end(rest)
        if end is not None:
            if _CONDITION.match(rest) and end <= MAX_COMPLETION:
                return _join(quote, rest[:end]), first, last
            continue
        more = last is None and index + 1 < len(bodies) and len(rest) <= NEAR_BREAK
        following = _continuation(bodies[index + 1]) if more else ""
        end = _sentence_end(following)
        if end is not None and end <= MAX_COMPLETION:
            return _join(_join(quote, rest), following[:end]), index, index + 1
    return quote, first, last


def _sentence_before(page: str) -> str:
    """The sentence a page ends in the middle of, or "" when it ends with a full stop."""
    for body in reversed(_with_and_without_footnotes(page)):
        if _FINISHED.search(body.strip()):
            return ""
        start = 0
        while (end := _sentence_end(body[start:])) is not None and start + end < len(body):
            start += end
        found = " ".join(body[start:].split())
        if MIN_QUOTE_CHARS <= len(found) <= MAX_COMPLETION and found[0].isupper():
            return found
    return ""


def _sentence_end(text: str) -> int | None:
    for match in _ENDS.finditer(text):
        if not _ABBREVIATION.search(text[: match.start()][-12:]):
            return match.end()
    return None


def _join(quote: str, more: str) -> str:
    more = " ".join(more.split())
    if quote.endswith("-") and more[:1].islower():
        return quote[:-1] + more
    gap = "" if not more or more[0] in ",.;:)?!" else " "
    return f"{quote}{gap}{more}"


def _locate(text: str, quote: str) -> tuple[int, int] | None:
    """Where the quote stands in the page's own text, whatever its spacing and hyphens."""
    letters, places = _letters(text)
    wanted = _letters(quote)[0].rstrip(".\"'")
    at = letters.find(wanted)
    return (places[at], places[at + len(wanted) - 1] + 1) if wanted and at >= 0 else None


def _letters(text: str) -> tuple[str, list[int]]:
    letters: list[str] = []
    places: list[int] = []
    for index, char in enumerate(text):
        for letter in unicodedata.normalize("NFKC", char).translate(_QUOTES).casefold():
            if not letter.isspace() and letter not in "-\u00ad":
                letters.append(letter)
                places.append(index)
    return "".join(letters), places
