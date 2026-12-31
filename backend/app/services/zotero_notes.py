"""Highlights and notes made in Zotero, as ones of ours, on the page where they were made.

Zotero gives places in the PDF's own units, from the bottom left. Ours are fractions of the page as
it is shown, from the top left, so they need the size and the turn of each page.
"""

import asyncio
import json
import re
from collections.abc import Sequence
from dataclasses import dataclass
from html.parser import HTMLParser
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Highlight, MarginNote, Paper
from app.providers.zotero import ZoteroAnnotation, ZoteroNote
from app.services.merge_papers import find_quote, page_texts
from app.services.pdf_text import PDFIUM, InvalidPdfError, open_pdf

MAX_TEXT = 20_000
MAX_RECTS = 200
# Zotero's colors, as the nearest of our four.
COLORS = {
    "#ffd400": "yellow",
    "#f19837": "yellow",
    "#aaaaaa": "yellow",
    "#5fb236": "green",
    "#2ea8e5": "blue",
    "#a28ae5": "blue",
    "#ff6666": "pink",
    "#e56eee": "pink",
}
# The note that Zotero writes itself from all the highlights of a PDF.
_MADE_FROM_HIGHLIGHTS = re.compile(r"\s*(?:<div[^>]*>\s*)?<h1>\s*Annotations\b", re.IGNORECASE)
_RICH_TEXT = re.compile(r"</?(?:b|i|sub|sup|span|u)(?:\s[^<>]*)?>", re.IGNORECASE)


@dataclass(frozen=True)
class PageBox:
    """The part of a page that is shown, in the PDF's units, and how far it is turned."""

    left: float
    bottom: float
    right: float
    top: float
    turn: int = 0

    def fraction(self, rect: Sequence[float]) -> dict[str, float] | None:
        """A rectangle of Zotero's as fractions of the page. None when it is off the page."""
        width, height = self.right - self.left, self.top - self.bottom
        if width <= 0 or height <= 0:
            return None
        x1, x2 = sorted(((rect[0] - self.left) / width, (rect[2] - self.left) / width))
        y1, y2 = sorted(((self.top - rect[1]) / height, (self.top - rect[3]) / height))
        if self.turn == 90:
            x1, x2, y1, y2 = 1 - y2, 1 - y1, x1, x2
        elif self.turn == 180:
            x1, x2, y1, y2 = 1 - x2, 1 - x1, 1 - y2, 1 - y1
        elif self.turn == 270:
            x1, x2, y1, y2 = y1, y2, 1 - x2, 1 - x1
        x1, x2, y1, y2 = (min(1.0, max(0.0, value)) for value in (x1, x2, y1, y2))
        if x2 <= x1 or y2 <= y1:
            return None
        return {"x": x1, "y": y1, "w": x2 - x1, "h": y2 - y1}


@dataclass
class Brought:
    added: int = 0
    # Boxes around figures and drawings by hand, which have no words to bring.
    left_out: int = 0


async def bring_notes(
    session: AsyncSession,
    paper: Paper,
    pdf: bytes,
    annotations: Sequence[ZoteroAnnotation],
    notes: Sequence[ZoteroNote],
    *,
    file_key: str | None,
) -> Brought:
    """Add them to the paper, but for those brought in before. ``pdf`` is the paper's own file, and
    ``file_key`` the attachment it came from: only then does a place on Zotero's page hold on ours.
    Otherwise a highlight is found again by its words. Commits."""
    brought = Brought()
    there = {
        key
        for model in (Highlight, MarginNote)
        for key in await session.scalars(
            select(model.zotero_key).where(
                model.paper_id == paper.id, model.zotero_key.is_not(None)
            )
        )
    }
    annotations = [a for a in annotations if a.key not in there]
    notes = [n for n in notes if n.key not in there]
    if not annotations and not notes:
        return brought
    boxes = await asyncio.to_thread(page_boxes, pdf)
    pages = await page_texts(session, paper.id)

    for annotation in annotations:
        made = _ours(paper, annotation, boxes, pages, placed=annotation.file_key == file_key)
        if made is None:
            brought.left_out += 1
            continue
        session.add(made)
        brought.added += 1
    # A note on the paper as a whole has no place on a page: the top of the first is the nearest.
    whole = [(note.key, text) for note in notes if (text := note_text(note.html))]
    for index, (key, text) in enumerate(whole):
        session.add(
            MarginNote(
                paper_id=paper.id,
                page_number=1,
                y=min(0.9, 0.05 + 0.08 * index),
                text=text[:MAX_TEXT],
                zotero_key=key,
            )
        )
        brought.added += 1
    await session.commit()
    return brought


def _ours(
    paper: Paper,
    annotation: ZoteroAnnotation,
    boxes: Sequence[PageBox],
    pages: Sequence[tuple[int, str]],
    *,
    placed: bool,
) -> Highlight | MarginNote | None:
    quote = plain(annotation.text)[:MAX_TEXT]
    comment = plain(annotation.comment)[:MAX_TEXT]
    index, on_page = position(annotation.position)
    number = min(max(1, index + 1), max(1, paper.page_count))
    box = boxes[index] if 0 <= index < len(boxes) else None
    rects = [r for rect in on_page[:MAX_RECTS] if box and (r := box.fraction(rect))]
    if annotation.type in ("highlight", "underline") and quote:
        found = None if placed else _page_of(quote, pages, number)
        if placed or found is not None:
            return Highlight(
                paper_id=paper.id,
                page_number=number if found is None else found,
                rects=rects if placed else [],  # the reader then finds the words on the page
                quote=quote,
                note=comment,
                color=COLORS.get(annotation.color.lower(), "yellow"),
                zotero_key=annotation.key,
            )
        # This version of the paper words it differently: keep the passage and the note.
        comment = f"“{quote}”\n\n{comment}".strip()[:MAX_TEXT]
    if not comment:
        return None
    return MarginNote(
        paper_id=paper.id,
        page_number=number,
        y=rects[0]["y"] if rects else 0.1,
        text=comment,
        zotero_key=annotation.key,
    )


def _page_of(quote: str, pages: Sequence[tuple[int, str]], likely: int) -> int | None:
    """The page with these words, the one Zotero names first: the words may stand on several."""
    for some in ([page for page in pages if page[0] == likely], list(pages)):
        found = find_quote(some, quote)
        if found is not None:
            return found[0]
    return None


def position(raw: str) -> tuple[int, list[list[float]]]:
    """The page, from 0, and the rectangles on it. Page -1 when Zotero's place can't be read."""
    try:
        value: Any = json.loads(raw)
        index = int(value["pageIndex"])
        rects = [
            [float(number) for number in rect]
            for rect in value.get("rects") or []
            if len(rect) == 4
        ]
    except (KeyError, TypeError, ValueError):
        return -1, []
    return index, rects


def page_boxes(pdf: bytes) -> list[PageBox]:
    """How the reader's own PDF viewer sizes each page: the crop box, within the media box."""
    boxes = []
    with PDFIUM:
        try:
            document = open_pdf(pdf)
        except InvalidPdfError:
            return []
        try:
            for index in range(len(document)):
                page = document[index]
                left, bottom, right, top = page.get_mediabox()
                crop = page.get_cropbox()
                shown = (
                    max(left, crop[0]),
                    max(bottom, crop[1]),
                    min(right, crop[2]),
                    min(top, crop[3]),
                )
                if shown[0] >= shown[2] or shown[1] >= shown[3]:
                    shown = (left, bottom, right, top)
                boxes.append(PageBox(*shown, turn=page.get_rotation()))
                page.close()
        finally:
            document.close()
    return boxes


def plain(text: str) -> str:
    """Zotero keeps bold and the like in highlights and comments as HTML tags."""
    return _RICH_TEXT.sub("", text).strip()


class _Markdown(HTMLParser):
    """The few kinds of text Zotero's note editor makes, as Markdown."""

    AROUND = {"strong": "**", "b": "**", "em": "*", "i": "*", "code": "`"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.out: list[str] = []
        # The lists it is in: the number of the next item, or None for bullets.
        self.lists: list[int | None] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in self.AROUND:
            self.out.append(self.AROUND[tag])
        elif re.fullmatch(r"h[1-6]", tag):
            self.out.append(f"\n\n{'#' * int(tag[1])} ")
        elif tag in ("ul", "ol"):
            if not self.lists:
                self.out.append("\n")
            self.lists.append(1 if tag == "ol" else None)
        elif tag == "li":
            number = self.lists[-1] if self.lists else None
            indent = "  " * max(0, len(self.lists) - 1)
            self.out.append(f"\n{indent}{'-' if number is None else f'{number}.'} ")
            if number is not None:
                self.lists[-1] = number + 1
        elif tag == "br":
            self.out.append("\n")
        elif tag == "blockquote":
            self.out.append("\n\n> ")
        elif tag in ("p", "div", "pre") and not self.lists and not self._quoting():
            self.out.append("\n\n")

    def handle_endtag(self, tag: str) -> None:
        if tag in self.AROUND:
            self.out.append(self.AROUND[tag])
        elif tag in ("ul", "ol") and self.lists:
            self.lists.pop()
            if not self.lists:
                self.out.append("\n\n")

    def handle_data(self, data: str) -> None:
        self.out.append(re.sub(r"\s+", " ", data))

    def _quoting(self) -> bool:
        return bool(self.out) and self.out[-1].endswith("> ")


def note_text(source: str) -> str:
    """A note of Zotero's as Markdown. Empty for one that Zotero made from the highlights, as those
    come by themselves."""
    if "data-annotation=" in source and _MADE_FROM_HIGHLIGHTS.match(source):
        return ""
    parser = _Markdown()
    parser.feed(source)
    parser.close()
    lines = [line.rstrip() for line in "".join(parser.out).split("\n")]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()
