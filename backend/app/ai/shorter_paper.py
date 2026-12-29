"""Saving.COMPLETE: the text of a paper in fewer tokens."""

import re
from collections.abc import Sequence
from functools import lru_cache

from app.services.library_search import reference_list
from app.services.references import parse_reference, split_references

# A longer one may have the start of an appendix in it.
MAX_REFERENCE = 700
_PROSE = re.compile(r"[a-z]{2,}")


def shorter(pages: Sequence[tuple[int, str]]) -> list[tuple[int, str]]:
    """See ``_shorter``. A paper is read again with every question about it, so a few are kept."""
    return list(_shorter(tuple((number, text) for number, text in pages)))


@lru_cache(maxsize=16)
def _shorter(pages: tuple[tuple[int, str], ...]) -> tuple[tuple[int, str], ...]:
    """The paper with nothing left out but the journals, pages, links and further authors in its
    list of references, and with its running text no longer broken into lines."""
    texts = [text for _, text in pages]
    regions: dict[int, tuple[int, int]] = {}
    continued = False
    for n, text in enumerate(texts):
        start, end = reference_list(text, continued)
        if start is not None:
            if not (continued and start == 0):
                regions = {}  # a later heading: the first was in the contents, or of one chapter
            regions[n] = (start, len(text) if end is None else end)
        continued = start is not None and end is None
    lines = [line.strip() for n, (a, b) in regions.items() for line in texts[n][a:b].splitlines()]
    entries = [_short_entry(text, key) for text, key in split_references([x for x in lines if x])]
    found = []
    for n, (number, text) in enumerate(pages):
        if n in regions:
            start, end = regions[n]
            listed = "\n".join(entries) if n == min(regions) else ""
            text = f"{_unbroken(text[:start])}\n{listed}\n{_unbroken(text[end:])}".strip()
        else:
            text = _unbroken(text)
        found.append((number, text))
    return tuple(found)


def _short_entry(text: str, key: str | None) -> str:
    entry = parse_reference(text, key)
    label = f"[{key}] " if key else ""
    if len(text) > MAX_REFERENCE or not (entry.year and entry.byline and len(entry.title) >= 12):
        return label + text
    return f"{label}{entry.byline} {entry.year}. {entry.title}"


def _unbroken(text: str) -> str:
    """Lines of running text joined; tables, formulas and headings keep their lines."""
    lines = [line.rstrip() for line in text.splitlines()]
    lengths = sorted(len(line) for line in lines if line.strip())
    usual = lengths[len(lengths) * 3 // 4] if lengths else 0
    joined = ""
    for n, line in enumerate(lines):
        joined += line
        if n + 1 < len(lines):
            goes_on = len(line) >= 0.7 * usual and _is_prose(line) and _is_prose(lines[n + 1])
            joined += " " if goes_on else "\n"
    return joined


def _is_prose(line: str) -> bool:
    words = line.split()
    return bool(words) and len(_PROSE.findall(line)) >= max(1, 0.6 * len(words))
