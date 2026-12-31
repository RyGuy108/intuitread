"""Brings a note that people also write in up to date, without touching a word of theirs.

A note is made of items (app.services.markdown_export.NoteItem), and it is known how each was
written there last time. An item that still stands in the note exactly like that is replaced, or
taken out when it is gone from IntuitRead. One that does not was changed or deleted by the reader:
it is left as it is from then on. New items go where they belong among the others. Everything else
in the note is the reader's.
"""

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from itertools import pairwise

from app.services.markdown_export import NoteItem

_HEADING = re.compile(r"#{1,6}\s")


@dataclass(frozen=True)
class Patched:
    text: str
    # How each item is known to have been written. One the reader changed stays as it was, so that
    # it goes on being updated should they undo that.
    known: dict[str, str]
    # Items that changed in IntuitRead, but not here because the reader had changed them too.
    left: int


@dataclass(frozen=True)
class _Edit:
    start: int
    end: int
    text: str


def new_note(items: Sequence[NoteItem]) -> Patched:
    return Patched(
        "\n\n".join(item.markdown for item in items) + "\n",
        {item.key: item.markdown for item in items},
        0,
    )


def patch_note(text: str, known: Mapping[str, str], wanted: Sequence[NoteItem]) -> Patched:
    windows = "\r\n" in text
    text = text.replace("\r\n", "\n")
    places = _places(text, known)
    now = dict(known)
    edits: list[_Edit] = []
    left = 0
    keys = {item.key for item in wanted}
    for key in known:
        if key in keys:
            continue
        del now[key]
        if key in places:
            start, end = places[key]
            # With the empty line that set it apart.
            end += len(text[end:]) - len(text[end:].lstrip("\n"))
            edits.append(_Edit(start, end, ""))
    for index, item in enumerate(wanted):
        if item.key in places:
            if item.markdown != known[item.key]:
                edits.append(_Edit(*places[item.key], item.markdown))
                now[item.key] = item.markdown
        elif item.key in known:
            left += item.markdown != known[item.key]
        else:
            at, before = _where(text, places, wanted, index)
            edits.append(_Edit(at, at, f"{item.markdown}\n\n" if before else item.markdown))
            now[item.key] = item.markdown
    text = _apply(text, edits)
    return Patched(text.replace("\n", "\r\n") if windows else text, now, left)


def stands_in(text: str, items: Sequence[NoteItem]) -> dict[str, str]:
    """The items that are in a note already, for one that is not known yet, such as from a
    .zip."""
    everything = {item.key: item.markdown for item in items}
    places = _places(text.replace("\r\n", "\n"), everything)
    return {key: written for key, written in everything.items() if key in places}


def _places(text: str, known: Mapping[str, str]) -> dict[str, tuple[int, int]]:
    """Where each item stands, as whole lines. Of two that read the same, the first is the one that
    was written first."""
    places: dict[str, tuple[int, int]] = {}
    taken: list[tuple[int, int]] = []
    # The longest first: "## Summary" with its text is not mistaken for part of something else.
    for key, written in sorted(known.items(), key=lambda pair: -len(pair[1])):
        start = -1
        while (start := text.find(written, start + 1)) >= 0:
            end = start + len(written)
            whole = (start == 0 or text[start - 1] == "\n") and text[end : end + 1] in ("", "\n")
            if whole and all(end <= a or b <= start for a, b in taken):
                places[key] = (start, end)
                taken.append((start, end))
                break
    return places


def _where(
    text: str, places: Mapping[str, tuple[int, int]], wanted: Sequence[NoteItem], index: int
) -> tuple[int, bool]:
    """Where a new item goes, and whether that is right before another."""
    for later in wanted[index + 1 :]:
        if later.key in places:
            return places[later.key][0], True
    # After the last of ours, and what the reader wrote below it, up to a heading of theirs.
    at = max((end for _, end in places.values()), default=len(text))
    while at < len(text):
        line_end = text.find("\n", at + 1)
        line = text[at + 1 : line_end if line_end >= 0 else len(text)]
        if _HEADING.match(line):
            return at + 1, True
        at = line_end if line_end >= 0 else len(text)
    return len(text), False


def _apply(text: str, edits: Sequence[_Edit]) -> str:
    # Sorting keeps the order of those that go to the same place, and puts them before a
    # replacement of what stands there.
    ordered = sorted(edits, key=lambda edit: (edit.start, edit.end))
    assert all(a.end <= b.start for a, b in pairwise(ordered))
    pieces: list[str] = []
    done = 0
    for edit in ordered:
        pieces.append(text[done : edit.start])
        if edit.text and edit.start == edit.end == len(text):
            written = "".join(pieces).rstrip("\n")
            pieces = [f"{written}\n\n" if written else "", edit.text, "\n"]
        else:
            pieces.append(edit.text)
        done = edit.end
    return "".join(pieces) + text[done:]
