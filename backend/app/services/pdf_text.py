from dataclasses import dataclass

import pypdfium2 as pdfium


class InvalidPdfError(ValueError):
    """Raised when uploaded bytes are not a readable PDF."""


@dataclass(frozen=True)
class ExtractedPdf:
    pages: tuple[str, ...]
    title: str | None
    author: str | None


def extract_pdf(data: bytes) -> ExtractedPdf:
    if not data.startswith(b"%PDF"):
        raise InvalidPdfError("file is not a PDF")
    try:
        document = pdfium.PdfDocument(data)
    except pdfium.PdfiumError as error:
        raise InvalidPdfError("PDF could not be opened") from error
    try:
        pages: list[str] = []
        for index in range(len(document)):
            page = document[index]
            textpage = page.get_textpage()
            try:
                pages.append(textpage.get_text_bounded().replace("\r\n", "\n"))
            finally:
                textpage.close()
                page.close()
        metadata = document.get_metadata_dict(skip_empty=True)
    finally:
        document.close()
    return ExtractedPdf(
        pages=tuple(pages),
        title=_clean(metadata.get("Title")),
        author=_clean(metadata.get("Author")),
    )


def guess_title(extracted: ExtractedPdf, fallback: str) -> str:
    """Prefer PDF metadata; otherwise use the first substantial line of page one."""
    if (
        extracted.title
        and len(extracted.title) > 5
        and not extracted.title.lower().startswith(("microsoft word", "untitled"))
    ):
        return extracted.title[:500]
    if extracted.pages:
        for line in extracted.pages[0].splitlines():
            line = " ".join(line.split())
            if 12 <= len(line) <= 250 and not line.lower().startswith(("arxiv:", "preprint")):
                return line
    return fallback[:500]


def _clean(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    value = " ".join(value.split())
    return value or None
