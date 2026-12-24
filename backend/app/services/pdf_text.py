"""Text, title and arXiv ID from a PDF.

pdfium marks a word that was split over two lines with a control character (U+0002) where the
hyphen was. Left in, "representa\\x02tion" reaches the AI and the reader as broken text, and a
quote that spells the word normally no longer matches the paper, so its citation is thrown away.
``clean_pages`` mends those words. It is safe to run again on text that is already clean.
"""

import re
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass

import pypdfium2 as pdfium
import pypdfium2.raw as pdfium_c

from app.domain.paper import PaperMetadata


class InvalidPdfError(ValueError):
    """Raised when uploaded bytes are not a readable PDF."""


@dataclass(frozen=True)
class ExtractedPdf:
    pages: tuple[str, ...]
    title: str | None
    author: str | None
    # The text set in the largest type at the top of page one: nearly always the title.
    heading: str | None = None
    # From the stamp arXiv prints in the margin of page one, not from the references.
    arxiv_id: str | None = None
    # DOIs printed on page one or kept in the file's own details, most likely the paper's first.
    dois: tuple[str, ...] = ()


# "arXiv:1706.03762v7 [cs.CL] 2 Aug 2023", alone on its line.
_ARXIV_STAMP = re.compile(
    r"^[ \t]*arXiv:(\d{4}\.\d{4,5}|[a-z\-]+(?:\.[A-Z]{2})?/\d{7})(?:v\d+)?[ \t]+"
    r"(?:\[[\w.\-]+\][ \t]+)?\d{1,2}[ \t]+[A-Z][a-z]{2}[ \t]+\d{4}[ \t]*$",
    re.MULTILINE,
)
_DOI = re.compile(r"\b10\.\d{4,9}/[-._;()/:A-Za-z0-9<>]+")
_DOI_LABEL = re.compile(r"(?i)doi(?:\.org/|:|\s)\s*$")
_SPLIT_WORD = re.compile(r"(\w+)[\x02\ufffe]\s*(\w+)(-?)")
_WORD = re.compile(r"\w+(?:-\w+)+|\w+")
_ABSTRACT = re.compile(r"(?i)^abstract\b")
_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f\ufffe\uffff]")


def extract_pdf(data: bytes) -> ExtractedPdf:
    if not data.startswith(b"%PDF"):
        raise InvalidPdfError("file is not a PDF")
    try:
        document = pdfium.PdfDocument(data)
    except pdfium.PdfiumError as error:
        raise InvalidPdfError("PDF could not be opened") from error
    heading: str | None = None
    try:
        pages: list[str] = []
        for index in range(len(document)):
            page = document[index]
            textpage = page.get_textpage()
            try:
                pages.append(textpage.get_text_bounded().replace("\r\n", "\n"))
                if index == 0:
                    heading = _largest_text(textpage, page.get_height())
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


def clean_pages(pages: Sequence[str]) -> list[str]:
    """Mend words split over two lines, and drop arXiv's margin stamp and control characters."""
    words = Counter(w.lower() for page in pages for w in _WORD.findall(page))

    def mend(match: re.Match[str]) -> str:
        left, right, hyphen_follows = match.groups()
        joined, hyphenated = f"{left}{right}".lower(), f"{left}-{right}".lower()
        # The rest of the paper shows which spelling is meant ("pre-train" or "representation").
        # Failing that, a digit or a second hyphen ("English-to-German") marks a compound.
        if words[hyphenated] != words[joined]:
            keep = words[hyphenated] > words[joined]
        else:
            keep = bool(hyphen_follows) or left[-1].isdigit() or right[0].isdigit()
        return f"{left}{'-' if keep else ''}{right}{hyphen_follows}"

    cleaned: list[str] = []
    for index, page in enumerate(pages):
        text = _ARXIV_STAMP.sub("", page, count=1).rstrip("\n") if index == 0 else page
        cleaned.append(_CONTROL.sub(" ", _SPLIT_WORD.sub(mend, text)))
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


def _largest_text(textpage: pdfium.PdfTextPage, page_height: float) -> str | None:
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
