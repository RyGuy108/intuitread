"""Brings several copies of one paper in the library together.

A paper can be added more than once: from arXiv and again as an upload, or as a preprint and its
published version. The reader's notes, chat and progress are then split between the copies. Merging
moves all of it onto the copy the reader keeps, and only then removes the others.
"""

from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Any

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.access import WITH_TRASH
from app.db.models import (
    AICall,
    ChatMessage,
    Folder,
    Highlight,
    MarginNote,
    Notebook,
    NotebookVersion,
    NoteShare,
    Paper,
    PaperPage,
    PaperResource,
    ReadingMap,
    TeamCopy,
)
from app.services.chat_memory import ChatMemory
from app.services.duplicates import MAX_YEARS_APART, MIN_TITLE_WORDS
from app.services.evidence_validator import comparable_text, validate_quotes
from app.services.folders import outermost
from app.services.notebooks import cited_papers, with_attrs
from app.services.paper_check import normalize_title
from app.services.pdf_text import clean_pages
from app.services.prerequisites import PrereqStore
from app.services.structured_summary import SummaryStore, recite
from app.services.wikilinks import title_key

STATUS_ORDER = ("not_started", "in_progress", "read")
# Filled in from another copy when the kept one has nothing there.
DETAILS = (
    "year", "venue", "abstract", "doi", "arxiv_id", "source_url", "published_url", "volume",
    "issue", "page_range", "publisher", "entry_type", "cite_key",
)  # fmt: skip

Pages = list[tuple[int, str]]


@dataclass(frozen=True)
class Copy:
    paper: Paper
    highlights: int = 0
    margin_notes: int = 0
    messages: int = 0

    @property
    def work(self) -> tuple[int, int, float]:
        """How much of the reader's work this copy holds, to suggest the one to keep."""
        paper = self.paper
        marks = self.highlights + self.margin_notes + self.messages + 3 * bool(paper.summary)
        opened = paper.last_opened_at.timestamp() if paper.last_opened_at else 0.0
        return marks, STATUS_ORDER.index(paper.reading_status), opened


def same_paper(a: Paper, b: Paper) -> bool:
    if a.arxiv_id and b.arxiv_id:
        return a.arxiv_id.lower() == b.arxiv_id.lower()
    if a.doi and b.doi and a.doi.lower() == b.doi.lower():
        return True
    title = normalize_title(a.title)
    if len(title.split()) < MIN_TITLE_WORDS or title != normalize_title(b.title):
        return False
    return a.year is None or b.year is None or abs(a.year - b.year) <= MAX_YEARS_APART


async def find_copies(session: AsyncSession) -> list[list[Copy]]:
    """Papers a research has more than once, the copy with the most work in it first."""
    papers = list((await session.scalars(select(Paper).order_by(Paper.created_at))).all())
    folders = list((await session.scalars(select(Folder))).all())
    research = {folder.id: outermost(folders, folder.id) for folder in folders}

    def copies(a: Paper, b: Paper) -> bool:
        # One in each of two researches is meant to be there, with its own notes.
        apart = a.folder_id and b.folder_id and research[a.folder_id] != research[b.folder_id]
        return not apart and same_paper(a, b)

    # Only papers that share an ID or a title are compared, so a large library stays quick.
    buckets: dict[str, list[Paper]] = defaultdict(list)
    for paper in papers:
        title = normalize_title(paper.title)
        for key in (title, paper.doi, paper.arxiv_id):
            if key:
                buckets[key.lower()].append(paper)
    group_of: dict[str, list[Paper]] = {paper.id: [paper] for paper in papers}
    for bucket in buckets.values():
        for i, a in enumerate(bucket):
            for b in bucket[i + 1 :]:
                left, right = group_of[a.id], group_of[b.id]
                # Every copy must match every other: a record with few details would otherwise
                # tie two different papers together.
                if left is right or not all(copies(x, y) for x in left for y in right):
                    continue
                left.extend(right)
                for paper in right:
                    group_of[paper.id] = left
    groups = {id(g): g for g in group_of.values() if len(g) > 1}.values()
    ids = [paper.id for group in groups for paper in group]
    if not ids:
        return []
    highlights = await _counts(session, Highlight, ids)
    notes = await _counts(session, MarginNote, ids)
    messages = await _counts(session, ChatMessage, ids)
    return [
        sorted(
            (
                Copy(p, highlights.get(p.id, 0), notes.get(p.id, 0), messages.get(p.id, 0))
                for p in g
            ),
            key=lambda copy: copy.work,
            reverse=True,
        )
        for g in groups
    ]


async def _counts(
    session: AsyncSession, model: type[Highlight | MarginNote | ChatMessage], ids: Sequence[str]
) -> dict[str, int]:
    rows = await session.execute(
        select(model.paper_id, func.count()).where(model.paper_id.in_(ids)).group_by(model.paper_id)
    )
    return {paper_id: count for paper_id, count in rows}


async def merge_into(
    session: AsyncSession,
    kept: Paper,
    others: Sequence[Paper],
    *,
    prereqs: PrereqStore,
    summaries: SummaryStore,
) -> None:
    """Move everything the reader made in ``others`` onto ``kept`` and delete those rows. The
    caller commits, and then removes the files of the deleted copies."""
    pages = await page_texts(session, kept.id)
    for other in others:
        same = await _move_annotations(session, kept, pages, other)
        await _move_team_copies(session, kept, other, same_pages=same)
        _add_summary(kept, other)
        _keep_why_saved(kept, other)
        _carry_progress(kept, other)
        _fill_details(kept, other)
        _carry_saved_ai(kept, pages, other, prereqs, summaries)
    await session.execute(
        update(AICall).where(AICall.paper_id.in_([p.id for p in others])).values(paper_id=kept.id)
    )
    await _move_resources(session, kept.id, [p.id for p in others])
    await _update_maps(session, kept.id, {p.id for p in others})
    await _update_links(session, kept, others)
    await _update_notebooks(session, kept.id, {p.id for p in others}, pages)
    # A paper's rows are deleted with it, so what was moved has to be saved first.
    await session.flush()
    for other in others:
        await session.delete(other)
    await session.flush()


def merged_memory_notes(memory: ChatMemory, kept: Paper, others: Iterable[Paper]) -> str:
    """The reader's notes for the assistant from every copy, each once."""
    notes = [memory.notes(paper.id) for paper in (kept, *others)]
    return "\n\n".join(dict.fromkeys(note for note in notes if note))


async def page_texts(session: AsyncSession, paper_id: str) -> Pages:
    rows = (
        await session.execute(
            select(PaperPage.page_number, PaperPage.text)
            .where(PaperPage.paper_id == paper_id)
            .order_by(PaperPage.page_number)
        )
    ).all()
    texts = clean_pages([row.text for row in rows])
    return [(row.page_number, text) for row, text in zip(rows, texts, strict=True)]


async def _move_team_copies(
    session: AsyncSession, kept: Paper, other: Paper, *, same_pages: bool
) -> None:
    """The kept copy is now the one read for a team, and what was shared stays shared."""
    for copy in await session.scalars(select(TeamCopy).where(TeamCopy.paper_id == other.id)):
        copy.paper_id = kept.id
        copy.same_file = copy.same_file and same_pages
    await session.execute(
        update(NoteShare)
        .where(NoteShare.kind == "summary", NoteShare.note_id == other.id)
        .values(note_id=kept.id)
    )


async def _move_annotations(session: AsyncSession, kept: Paper, pages: Pages, other: Paper) -> bool:
    """Whether both have the same words on the same pages."""
    ours = dict(pages)
    theirs = dict(await page_texts(session, other.id))
    # A page with the same words is laid out the same way, so marks keep their exact place.
    same = {
        number
        for number, text in theirs.items()
        if number in ours and comparable_text(text) == comparable_text(ours[number])
    }
    last_page = max(1, kept.page_count)

    for highlight in await session.scalars(select(Highlight).where(Highlight.paper_id == other.id)):
        if highlight.page_number in same:
            highlight.paper_id = kept.id
            continue
        found = find_quote(pages, highlight.quote)
        if found is not None:
            highlight.paper_id = kept.id
            highlight.page_number = found[0]
            highlight.rects = []  # the reader then finds the words on the page
            continue
        # This version words it differently: keep the passage and the note in the margin.
        note = f"“{highlight.quote.strip()}”\n\n{highlight.note}".strip()
        session.add(
            MarginNote(
                id=highlight.id,  # so that a notebook it is pinned to or used in still knows it
                paper_id=kept.id,
                page_number=min(highlight.page_number, last_page),
                y=highlight.rects[0]["y"] if highlight.rects else 0.1,
                text=note,
                tags=highlight.tags,
                created_at=highlight.created_at,
            )
        )

    for margin_note in await session.scalars(
        select(MarginNote).where(MarginNote.paper_id == other.id)
    ):
        margin_note.paper_id = kept.id
        margin_note.page_number = min(margin_note.page_number, last_page)

    all_same = len(same) == len(theirs) == len(ours)
    for message in await session.scalars(
        select(ChatMessage).where(ChatMessage.paper_id == other.id)
    ):
        message.paper_id = kept.id
        if message.citations and not all_same:
            message.citations = [_relocated(pages, c) for c in message.citations]
    return all_same


def find_quote(pages: Pages, quote: str) -> tuple[int, int | None] | None:
    citations = validate_quotes(pages, [quote]).citations
    return (citations[0].page_number, citations[0].page_end) if citations else None


def _relocated(pages: Pages, citation: dict[str, object]) -> dict[str, object]:
    """A chat citation with its page in the kept copy, or as it was when the words differ."""
    found = find_quote(pages, str(citation.get("quote", "")))
    if found is None:
        return citation
    moved = {k: v for k, v in citation.items() if k != "page_end"} | {"page_number": found[0]}
    return moved | ({"page_end": found[1]} if found[1] else {})


def _add_summary(kept: Paper, other: Paper) -> None:
    text = other.summary.strip()
    if text and text not in kept.summary:
        kept.summary = f"{kept.summary.rstrip()}\n\n{text}".strip()


def _keep_why_saved(kept: Paper, other: Paper) -> None:
    """The reader first saved the paper when they added the older copy."""
    kept.created_at = min(kept.created_at, other.created_at)
    note = other.saved_note.strip()
    if note and note not in kept.saved_note:
        kept.saved_note = f"{kept.saved_note.strip()} / {note}" if kept.saved_note else note


def _carry_progress(kept: Paper, other: Paper) -> None:
    kept.reading_status = max(kept.reading_status, other.reading_status, key=STATUS_ORDER.index)
    opened = [p for p in (kept, other) if p.last_opened_at is not None]
    if opened:
        latest = max(opened, key=lambda p: p.last_opened_at.timestamp() if p.last_opened_at else 0)
        kept.last_opened_at = latest.last_opened_at
        kept.last_page = min(latest.last_page or 1, max(1, kept.page_count))
    if kept.folder_id is None:
        kept.folder_id = other.folder_id


def _fill_details(kept: Paper, other: Paper) -> None:
    if kept.details_source == "pdf" and other.details_source not in (None, "pdf"):
        # Read off the file, so incomplete: the other copy has a real record.
        for field in ("title", "authors", *DETAILS, "details_source"):
            if getattr(other, field):
                setattr(kept, field, getattr(other, field))
    for field in DETAILS:
        if getattr(kept, field) in (None, ""):
            setattr(kept, field, getattr(other, field))
    if not kept.authors:
        kept.authors = list(other.authors)


def _carry_saved_ai(
    kept: Paper, pages: Pages, other: Paper, prereqs: PrereqStore, summaries: SummaryStore
) -> None:
    """Keep a summary or Guide that was paid for, when the kept copy has none."""
    if summaries.read(kept.id) is None and (summary := summaries.read(other.id)) is not None:
        checked = recite(pages, summary)
        if checked.points:
            summaries.write(kept.id, checked)
    if prereqs.read(kept.id) is None and (guide := prereqs.read(other.id)) is not None:
        prereqs.write(kept.id, guide)


async def _move_resources(session: AsyncSession, kept_id: str, gone: Sequence[str]) -> None:
    """Carry over the code and data links the reader added or removed."""
    ours = select(PaperResource.url).where(PaperResource.paper_id == kept_id)
    known = {url.lower() for url in await session.scalars(ours)}
    for link in await session.scalars(
        select(PaperResource).where(PaperResource.paper_id.in_(gone))
    ):
        if link.url.lower() not in known:
            known.add(link.url.lower())
            session.add(PaperResource(paper_id=kept_id, url=link.url, hidden=link.hidden))


async def _update_maps(session: AsyncSession, kept_id: str, gone: set[str]) -> None:
    # Locked, so that two merges at once cannot each write back a list without the other's change.
    maps = select(ReadingMap).order_by(ReadingMap.id).with_for_update()
    for reading_map in await session.scalars(maps):
        if not any(item["paper_id"] in gone for item in reading_map.items):
            continue
        items: dict[str, dict[str, object]] = {}
        for item in reading_map.items:
            paper_id = kept_id if item["paper_id"] in gone else item["paper_id"]
            items.setdefault(paper_id, {**item, "paper_id": paper_id})
        reading_map.items = list(items.values())  # a new list, so the JSON column sees it


async def _update_notebooks(
    session: AsyncSession, kept_id: str, gone: set[str], pages: Pages
) -> None:
    """Point the citations in the reader's notebooks at the kept copy, on its own pages."""

    def moved(attrs: dict[str, Any]) -> dict[str, Any]:
        found = find_quote(pages, attrs["quote"]) if attrs.get("quote") else None
        return {**attrs, "paperId": kept_id} | ({"page": found[0]} if found else {})

    notebooks = await session.scalars(
        select(Notebook).with_for_update(), execution_options=WITH_TRASH
    )
    for notebook in notebooks:
        if gone.isdisjoint(cited_papers(notebook.content)):
            continue
        notebook.content = with_attrs(
            notebook.content, lambda a: moved(a) if a.get("paperId") in gone else a
        )
        notebook.revision += 1
    for version in await session.scalars(select(NotebookVersion)):
        if not gone.isdisjoint(cited_papers(version.content)):
            version.content = with_attrs(
                version.content, lambda a: moved(a) if a.get("paperId") in gone else a
            )


async def _update_links(session: AsyncSession, kept: Paper, others: Sequence[Paper]) -> None:
    """Point [[links]] in the reader's notes at the kept copy."""
    swaps = [(f"[[paper:{p.id}", f"[[paper:{kept.id}") for p in others]
    swaps += [
        (f"[[{p.title}{end}", f"[[{kept.title}{end}")
        for p in others
        if title_key(p.title) != title_key(kept.title)
        for end in ("]]", "|", "#")
    ]

    def swapped(text: str) -> str:
        for old, new in swaps:
            text = text.replace(old, new)
        return text

    for paper in await session.scalars(select(Paper).where(Paper.summary.contains("[["))):
        paper.summary = swapped(paper.summary)
    for highlight in await session.scalars(select(Highlight).where(Highlight.note.contains("[["))):
        highlight.note = swapped(highlight.note)
    for note in await session.scalars(select(MarginNote).where(MarginNote.text.contains("[["))):
        note.text = swapped(note.text)
