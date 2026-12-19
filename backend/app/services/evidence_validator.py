"""Check that every quote the AI cites really appears in the paper.

Adapted from Research Atlas, where quotes were checked against a paper's abstract. Here they
are checked against the full text extracted from the PDF, page by page, so each citation can
point the reader at the page it came from.
"""

import re
import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass

_HYPHEN_BREAK = re.compile(r"(\w)[\-\u00ad\u2010]\s*\n\s*(\w)")
_SPACE = re.compile(r"\s+")
_QUOTES = str.maketrans({"\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"'})
MIN_QUOTE_CHARS = 12


@dataclass(frozen=True)
class Citation:
    quote: str
    page_number: int


@dataclass(frozen=True)
class ValidatedQuotes:
    citations: tuple[Citation, ...]
    rejected: tuple[str, ...]


def comparable_text(value: str) -> str:
    """Normalize away PDF artifacts (ligatures, line-break hyphens, wrapping) but nothing else."""
    value = unicodedata.normalize("NFKC", value)
    value = _HYPHEN_BREAK.sub(r"\1\2", value)
    value = value.replace("\u00ad", "").translate(_QUOTES)
    return _SPACE.sub(" ", value).strip().casefold()


def validate_quotes(pages: Sequence[tuple[int, str]], quotes: Sequence[str]) -> ValidatedQuotes:
    normalized_pages = [(number, comparable_text(text)) for number, text in pages]
    # Quotes may straddle a page break, so also search the joined text.
    joined = " ".join(text for _, text in normalized_pages)
    citations: list[Citation] = []
    rejected: list[str] = []
    seen: set[str] = set()
    for quote in quotes:
        needle = comparable_text(quote).strip(" .\"'")
        if len(needle) < MIN_QUOTE_CHARS or needle in seen:
            if len(needle) < MIN_QUOTE_CHARS:
                rejected.append(quote)
            continue
        page = next((number for number, text in normalized_pages if needle in text), None)
        if page is None and needle in joined:
            page = _page_of_offset(normalized_pages, joined.index(needle))
        if page is None:
            rejected.append(quote)
            continue
        seen.add(needle)
        citations.append(Citation(quote=" ".join(quote.split()), page_number=page))
    return ValidatedQuotes(citations=tuple(citations), rejected=tuple(rejected))


def _page_of_offset(pages: Sequence[tuple[int, str]], offset: int) -> int:
    position = 0
    for number, text in pages:
        position += len(text) + 1
        if offset < position:
            return number
    return pages[-1][0]
