"""Text, title and arXiv ID from a PDF.

pdfium marks a word that was split over two lines with a control character (U+0002) where the
hyphen was. Left in, "representa\\x02tion" reaches the AI and the reader as broken text, and a
quote that spells the word normally no longer matches the paper, so its citation is thrown away.
``clean_pages`` mends those words. It is safe to run again on text that is already clean.

A PDF only draws a power higher and smaller, so plain text turns 10 to the power -21 into "10-21"
and 600 square degrees into "600 deg2". ``_with_powers`` writes those as "10^-21" and "deg^2", and
2 to the power k/48 as "2^{k/48}", which would otherwise look the same as 2^k/48.
"""

import asyncio
import ctypes
import re
import threading
import time
from collections import Counter
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from functools import cache

import pypdfium2 as pdfium
import pypdfium2.raw as pdfium_c

from app.domain.paper import PaperMetadata

# A long book takes about half a minute. A file can be made to take hours.
MAX_SECONDS = 120.0


class InvalidPdfError(ValueError):
    """Raised when uploaded bytes are not a readable PDF."""


# pdfium can only be used by one thread at a time.
PDFIUM = threading.Lock()


def looks_like_pdf(data: bytes) -> bool:
    """Whether a file is meant to be a PDF. Some have a few stray bytes before the first line, which
    every PDF viewer passes over."""
    return b"%PDF" in data[:1024]


def open_pdf(data: bytes) -> pdfium.PdfDocument:
    """Opens a PDF, saying in the reader's terms why it can't be. Hold ``PDFIUM`` meanwhile."""
    if not looks_like_pdf(data):
        raise InvalidPdfError("file is not a PDF")
    try:
        return pdfium.PdfDocument(data)
    except pdfium.PdfiumError as error:
        # The code alone can be that of an earlier file.
        if error.err_code == pdfium_c.FPDF_ERR_PASSWORD and b"/Encrypt" in data:
            raise InvalidPdfError(
                "This PDF is locked with a password. Open it in a PDF viewer, print or export it "
                "to a new PDF without one, and add that."
            ) from error
        raise InvalidPdfError(
            "This PDF could not be opened. It may be damaged or only partly downloaded."
        ) from error


@dataclass(frozen=True)
class ExtractedPdf:
    pages: tuple[str, ...]
    title: str | None
    author: str | None
    # The text set in the largest type at the top of page one: nearly always the title.
    heading: str | None = None
    # From the stamp arXiv prints in the margin of page one, not from the references.
    arxiv_id: str | None = None
    # Which version of it the stamp names, such as "v7".
    arxiv_version: str | None = None
    # DOIs printed on page one or kept in the file's own details, most likely the paper's first.
    dois: tuple[str, ...] = ()


# "arXiv:1706.03762v7 [cs.CL] 2 Aug 2023", alone on its line.
_ARXIV_STAMP = re.compile(
    r"^[ \t]*arXiv:(\d{4}\.\d{4,5}|[a-z\-]+(?:\.[A-Z]{2})?/\d{7})(v\d+)?[ \t]+"
    r"(?:\[[\w.\-]+\][ \t]+)?\d{1,2}[ \t]+[A-Z][a-z]{2}[ \t]+\d{4}[ \t]*$",
    re.MULTILINE,
)
_DOI = re.compile(r"\b10\.\d{4,9}/[-._;()/:A-Za-z0-9<>]+")
_DOI_LABEL = re.compile(r"(?i)doi(?:\.org/|:|\s)\s*$")
_SPLIT_WORD = re.compile(r"(\w+)[\x02\ufffe]\s*(\w+)(-?)")
_WORD = re.compile(r"\w+(?:-\w+)+|\w+")
_ABSTRACT = re.compile(r"(?i)^abstract\b")
# Where a power may start: a digit, or a sign and a digit, right after a letter, digit or bracket.
_MAYBE_POWER = re.compile(r"(?<=[^\W_]|[)\]])(?=[-\u2212\u2013+]?\d)")
# Where one with a letter in it may start: after a single letter, a small whole number or a bracket.
_MAYBE_LETTERS = re.compile(
    r"(?:(?<=(?<![\w.,])[^\W_])|(?<=(?<![\w.,])10)|(?<=[)\]]))(?=[-\u2212\u2013+]?[^\W_])"
)
# The end of "1st", and letters that point to a note.
_NOT_LETTERS = frozenset(("st", "nd", "rd", "th", "a", "b", "c"))
_SIGNS = "-\u2212\u2013+"
_UNITS = frozenset(
    re.findall(
        r"\w+",
        "nm mm cm km pm fm deg arcsec arcmin pc kpc Mpc Gpc ms ns min hr yr Hz eV keV MeV GeV TeV "
        "mol kg mg mL \u03bcm \u00b5m",
    )
)
# No real page has a word or a gap this long. Patterns that look for the end of either take a time
# that grows with the square of its length.
_LONGEST_RUN = 1_000
_LONG_WORD = re.compile(rf"\w{{{_LONGEST_RUN}}}(?=\w)")
_LONG_GAP = re.compile(rf"(\s{{{_LONGEST_RUN}}})\s+")
_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f\ufffe\uffff]")


async def read_pdf(data: bytes) -> ExtractedPdf:
    """``extract_pdf`` in a thread: a long PDF takes seconds, and other requests go on meanwhile."""
    return await asyncio.to_thread(extract_pdf, data)


def time_limit(seconds: float) -> Callable[[], None]:
    """Raises once the time is up. To be called now and then while a file is read."""
    end = time.monotonic() + seconds

    def check() -> None:
        if time.monotonic() > end:
            raise InvalidPdfError("this PDF takes too long to read")

    return check


def extract_pdf(data: bytes) -> ExtractedPdf:
    with PDFIUM:
        return _extract(data, time_limit(MAX_SECONDS))


def _extract(data: bytes, in_time: Callable[[], None]) -> ExtractedPdf:
    document = open_pdf(data)
    heading: str | None = None
    try:
        pages: list[str] = []
        for index in range(len(document)):
            in_time()
            page = document[index]
            textpage = page.get_textpage()
            try:
                pages.append(_with_powers(textpage, in_time).replace("\r\n", "\n"))
                if index == 0:
                    heading = _largest_text(textpage, page.get_height(), in_time)
            finally:
                textpage.close()
                page.close()
        metadata = document.get_metadata_dict(skip_empty=True)
    finally:
        document.close()
    stamp = _ARXIV_STAMP.search(pages[0]) if pages else None
    if heading:
        heading = clean_pages([*pages, heading])[-1]
    return ExtractedPdf(
        pages=tuple(clean_pages(pages)),
        title=_clean(metadata.get("Title")),
        author=_clean(metadata.get("Author")),
        heading=heading,
        arxiv_id=stamp.group(1) if stamp else None,
        arxiv_version=stamp.group(2) if stamp else None,
        dois=find_dois(
            " ".join(str(metadata.get(key) or "") for key in ("Subject", "Keywords", "Title")),
            pages[0] if pages else "",
        ),
    )


def find_dois(details: str, first_page: str) -> tuple[str, ...]:
    """DOIs in the file's details and on page one. One that follows the word "doi" comes first:
    a publisher prints the paper's own DOI that way, while others may belong to cited work."""
    labelled: list[str] = []
    bare: list[str] = []
    for text in (details, first_page):
        for match in _DOI.finditer(text):
            doi = match.group(0).rstrip(".,;:)>").lower()
            if doi.count("(") < doi.count(")"):
                doi = doi.rstrip(")")
            target = labelled if _DOI_LABEL.search(text[: match.start()][-12:]) else bare
            if doi not in labelled and doi not in bare:
                target.append(doi)
    return tuple([*labelled, *bare][:3])


def without_long_runs(text: str) -> str:
    """The text with endless words and gaps cut short, so that searching it stays quick."""
    return _LONG_WORD.sub(r"\g<0> ", _LONG_GAP.sub(r"\1", text))


def clean_pages(pages: Sequence[str]) -> list[str]:
    """Mend words split over two lines, and drop arXiv's margin stamp and control characters."""

    @cache
    def words() -> Counter[str]:  # most papers have no split word left when they are read again
        return Counter(w.lower() for page in pages for w in _WORD.findall(page))

    def mend(match: re.Match[str]) -> str:
        left, right, hyphen_follows = match.groups()
        joined, hyphenated = f"{left}{right}".lower(), f"{left}-{right}".lower()
        # The rest of the paper shows which spelling is meant ("pre-train" or "representation").
        # Failing that, a digit or a second hyphen ("English-to-German") marks a compound.
        if words()[hyphenated] != words()[joined]:
            keep = words()[hyphenated] > words()[joined]
        else:
            keep = bool(hyphen_follows) or left[-1].isdigit() or right[0].isdigit()
        return f"{left}{'-' if keep else ''}{right}{hyphen_follows}"

    pages = [without_long_runs(page) for page in pages]
    cleaned: list[str] = []
    for index, page in enumerate(pages):
        text = _ARXIV_STAMP.sub("", page, count=1).rstrip("\n") if index == 0 else page
        if "\x02" in text or "\ufffe" in text:
            text = _SPLIT_WORD.sub(mend, text)
        cleaned.append(_CONTROL.sub(" ", text))
    return cleaned


def guess_title(extracted: ExtractedPdf, fallback: str) -> str:
    """Prefer PDF metadata, then the largest text on page one, then its first real line."""
    if (
        extracted.title
        and len(extracted.title) > 5
        and not extracted.title.lower().startswith(("microsoft word", "untitled", "arxiv:"))
    ):
        return extracted.title[:500]
    if extracted.heading:
        return extracted.heading[:500]
    if extracted.pages:
        for line in extracted.pages[0].splitlines():
            line = " ".join(line.split())
            if 12 <= len(line) <= 250 and not line.lower().startswith(("arxiv:", "preprint")):
                return line
    return fallback[:500]


def printed_details(extracted: ExtractedPdf) -> PaperMetadata | None:
    """What page one alone says a paper is: enough to find a copy of it in the library without
    asking any service. DOIs are left out, as one printed there may be of a cited paper."""
    title = guess_title(extracted, "")
    return PaperMetadata(title=title, arxiv_id=extracted.arxiv_id) if title else None


def _with_powers(textpage: pdfium.PdfTextPage, in_time: Callable[[], None]) -> str:
    """The page's text, with "^" before each number that is set as a power.

    Raised numbers that point to a note or a reference stay as they are, as far as that can be
    told: those follow a whole word or a year, and a power follows a number, a symbol or a unit.
    """
    text: str = textpage.get_text_bounded()
    chars = "".join(
        chr(pdfium_c.FPDFText_GetUnicode(textpage, index))
        for index in range(textpage.count_chars())
    )
    marks: list[tuple[int, str]] = []
    for match in _MAYBE_POWER.finditer(chars):
        in_time()
        start = match.start()
        end = _raised_until(textpage, chars, start)
        if end and _is_power(chars[:start][-20:], chars[start:end]):
            found = _same_place(chars, text, start, end)
            if found is not None:
                marks.append((found, "^"))
    usual = _usual_height(textpage, chars)
    for match in _MAYBE_LETTERS.finditer(chars):
        in_time()
        start = match.start()
        end = _raised_letters(textpage, chars, start, usual)
        if end:
            found = _same_place(chars, text, start, end)
            if found is not None and text[found : found + end - start] == chars[start:end]:
                # In brackets, too, when the next word follows without a space.
                stop = found + end - start
                alone = text[found:stop].isalnum() and not text[stop : stop + 1].isalnum()
                marks.append((found, "^" if alone else "^{"))
                if not alone:
                    marks.append((stop, "}"))
    for place, mark in sorted(set(marks), reverse=True):
        in_time()
        text = f"{text[:place]}{mark}{text[place:]}"
    return text


def _usual_height(textpage: pdfium.PdfTextPage, chars: str) -> float:
    """How tall most of the page's text is, from about a hundred of its letters."""
    letters = [index for index, char in enumerate(chars) if char.isalpha()]
    heights = sorted(_char_height(textpage, i) for i in letters[:: max(1, len(letters) // 100)])
    return heights[len(heights) // 2] if heights else 0.0


def _raised_letters(
    textpage: pdfium.PdfTextPage, chars: str, start: int, usual: float
) -> int | None:
    """Where the power that starts here ends, if it is one and has a letter in it."""
    line, level = _baseline(textpage, start - 1), _baseline(textpage, start)
    if level - line < 1:  # nearly always, and the rest takes longer
        return None
    base = _char_height(textpage, start - 1)
    # A paragraph may open with one large letter, which the rest of the word stands higher than.
    if base > 1.3 * usual or not 0.15 * base < level - line < 0.7 * base:
        return None
    if abs(pdfium_c.FPDFText_GetCharAngle(textpage, start)) > 0.01:
        return None
    end = start
    while end < len(chars) and not chars[end].isspace():
        if abs(_baseline(textpage, end) - level) > 0.3:
            # Something raised or lowered within the power: where it ends can't be told.
            if abs(_baseline(textpage, end) - line) > 0.3:
                return None
            break
        if _char_height(textpage, end) > 0.85 * base and chars[end].isalnum():
            return None
        end += 1
    after = end
    while after < len(chars) and chars[after] in " \u00a0":
        after += 1
    goes_on = end < after < len(chars) and not chars[after].isspace()
    if goes_on and abs(_baseline(textpage, after) - level) <= 0.3:  # it has a space in it
        return None
    # The heading of a column with a note, such as "(3)" or "(#)".
    if re.search(r"\([\d#]{1,2}\)$", chars[max(0, start - 4) : start]):
        return None
    raised = chars[start:end]
    if not re.fullmatch(r"[-\u2212\u2013+]?[^\W_]+(?:[-\u2212\u2013+/][^\W_]+)*", raised):
        return None
    letters = re.findall(r"[^\W\d_]+", raised)
    if not letters or len(raised) > 12 or raised in _NOT_LETTERS:
        return None
    return end


def _raised_until(textpage: pdfium.PdfTextPage, chars: str, start: int) -> int | None:
    """Where the small number that starts here above the line ends, if there is one."""
    if abs(pdfium_c.FPDFText_GetCharAngle(textpage, start)) > 0.01:
        return None
    base, line = _char_height(textpage, start - 1), _baseline(textpage, start - 1)
    level = _baseline(textpage, start)
    if not 0.15 * base < level - line < 0.7 * base:
        return None
    digits = start + (chars[start] in _SIGNS)
    # A minus sign often comes from another font, whose box says nothing about its size.
    if _char_height(textpage, digits) > 0.85 * base:
        return None
    end = digits
    while end < len(chars) and not chars[end].isspace():
        if abs(_baseline(textpage, end) - level) > 0.3:
            break
        # A list of references ("57,58"), a charge ("2+") or a longer exponent ("2k").
        if not chars[end].isdecimal():
            return None
        end += 1
    return end


def _is_power(before: str, raised: str) -> bool:
    word = re.search(r"[^\W_]*$", before)
    base = word.group() if word else ""
    signed = raised[0] in _SIGNS
    digits = raised.lstrip(_SIGNS)
    # Some fonts keep the prime of x' where a 0 would be.
    if len(digits) > 3 or digits == "0":
        return False
    if signed:
        return True
    if not base:
        return digits in ("2", "3")
    if base.isdecimal():
        return base == "10" or len(base) <= 3 and digits in ("2", "3")
    return (len(base) == 1 and digits in tuple("23456")) or (
        base in _UNITS and digits in ("2", "3")
    )


def _same_place(chars: str, text: str, start: int, end: int) -> int | None:
    """Where the character at ``start`` is in ``text``, which leaves a few characters out."""
    begin = max(chars.rfind("\n", 0, start) + 1, start - 12)
    around = chars[begin:end]
    if chars.count(around) != text.count(around):
        return None
    place = -1
    for _ in range(chars.count(around, 0, end)):
        place = text.find(around, place + 1)
    return place + start - begin if place >= 0 else None


def _baseline(textpage: pdfium.PdfTextPage, index: int) -> float:
    x, y = ctypes.c_double(), ctypes.c_double()
    pdfium_c.FPDFText_GetCharOrigin(textpage, index, x, y)
    return y.value


def _largest_text(
    textpage: pdfium.PdfTextPage, page_height: float, in_time: Callable[[], None]
) -> str | None:
    """The lines set in the largest upright type in the top half of the page, joined."""
    lines: list[tuple[float, str]] = []
    text: list[str] = []
    sizes: list[float] = []

    def end_line() -> None:
        line = " ".join("".join(text).split())
        if line and sizes and not _ARXIV_STAMP.match(line):
            lines.append((sorted(sizes)[len(sizes) // 2], line))
        text.clear()
        sizes.clear()

    for index in range(textpage.count_chars()):
        in_time()
        code = pdfium_c.FPDFText_GetUnicode(textpage, index)
        char = chr(code)
        if char in "\r\n":
            end_line()
            continue
        text.append(char)
        if char.isspace():
            continue
        upright = abs(pdfium_c.FPDFText_GetCharAngle(textpage, index)) < 0.01
        _, bottom, _, _ = textpage.get_charbox(index, loose=True)
        # Rotated text (arXiv's stamp is larger than most titles) and the lower half are out.
        if upright and bottom > page_height / 2:
            sizes.append(_char_height(textpage, index))
        else:
            text.pop()
    end_line()
    # The title comes before the abstract, whose own heading can be the largest type there is.
    abstract = next((i for i, (_, line) in enumerate(lines) if _ABSTRACT.match(line)), len(lines))
    lines = lines[:abstract]
    if not lines:
        return None
    largest = max(size for size, _ in lines)
    start = next(i for i, (size, _) in enumerate(lines) if size >= largest * 0.97)
    title: list[str] = []
    for size, line in lines[start:]:
        if size < largest * 0.97:
            break
        title.append(line)
    # With no difference in size there is no heading to find.
    if len(title) == len(lines) and len(lines) > 1:
        return None
    found = " ".join(title)
    return found if 8 <= len(found) <= 300 else None


def _char_height(textpage: pdfium.PdfTextPage, index: int) -> float:
    # The loose box is as tall as the font, whatever the letter, and includes any scaling that
    # the raw font size leaves out.
    _, bottom, _, top = textpage.get_charbox(index, loose=True)
    return float(top - bottom)


def _clean(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    value = " ".join(value.split())
    return value or None
