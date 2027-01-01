"""Notebooks the reader writes in, the notes from all their papers to write with, and the sources
from outside the library that they cite. No AI is used here."""

import asyncio
import json
import logging
from collections import Counter
from collections.abc import Sequence
from dataclasses import asdict
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Response, status
from sqlalchemy import ColumnElement, Select, String, cast, delete, func, or_, select, update
from sqlalchemy.exc import IntegrityError

from app.ai.base import Task
from app.api.deps import ImporterDep, SessionDep, WebPagesDep, load_paper
from app.api.details import correct_details, find_details
from app.api.routes.library_search import parts_out
from app.api.schemas import (
    AIUseOut,
    LinkedFromOut,
    NotebookAIUseOut,
    NotebookContent,
    NotebookCreate,
    NotebookFindIn,
    NotebookHeadingOut,
    NotebookMatchesOut,
    NotebookMatchOut,
    NotebookOut,
    NotebookPassageOut,
    NotebookPinOut,
    NotebookPlaceOut,
    NotebookSummaryOut,
    NotebookUpdate,
    NotebookUseOut,
    OutsideSourceCreate,
    OutsideSourceFields,
    OutsideSourceOut,
    PinsOut,
    ReaderNoteOut,
    SourceDetailsOut,
    SourceLookupIn,
)
from app.db.access import WITH_TRASH
from app.db.models import (
    AICall,
    Folder,
    Highlight,
    ListMessage,
    MarginNote,
    Notebook,
    NotebookPin,
    NotebookShare,
    OutsideSource,
    Paper,
)
from app.domain.search_text import parse_search
from app.services.folders import family
from app.services.library_search import PassageFinder, PassageKind
from app.services.link_parser import LinkKind, UnsupportedLinkError, parse_link
from app.services.notebook_versions import keep_before_saving
from app.services.notebooks import (
    blocks_of,
    cited_papers,
    excerpt_of,
    headings_of,
    links_to,
    own_links_to,
    plain_text,
    uses_of,
    word_count,
)
from app.services.passages import rank_texts
from app.services.pdf_fetcher import PdfDownloadError
from app.services.web_page import InvalidWebAddressError, WebPageReader, web_address

logger = logging.getLogger(__name__)

router = APIRouter(tags=["notebooks"])

# A long thesis chapter is about 100,000 characters; with its passages, well under this.
MAX_CONTENT = 3_000_000
MAX_NOTEBOOKS = 500
MAX_SOURCES = 5_000
# Passages of other notebooks that a search lists, and how many of them may be of one.
MAX_FOUND = 12
FOUND_PER_NOTEBOOK = 4
# Places with the words that were typed, in each notebook.
MAX_MATCHES = 50
EMPTY = {"type": "doc", "content": [{"type": "paragraph"}]}


@router.get("/notes", response_model=list[ReaderNoteOut])
async def list_notes(session: SessionDep) -> list[ReaderNoteOut]:
    """Every highlight and margin note in the library, newest first."""
    return await _notes(session)


@router.get("/notebooks/{notebook_id}/notes", response_model=list[ReaderNoteOut])
async def list_notebook_notes(
    notebook_id: str, session: SessionDep, own_folder: bool = False
) -> list[ReaderNoteOut]:
    """The notes to write a notebook with, newest first: those of the same research, which is all
    that is in the outermost folder around the notebook, or of its `own_folder` alone. A notebook in
    no folder has the notes of the papers that are in none."""
    folder_id = (await load_notebook(session, notebook_id)).folder_id
    if folder_id is None:
        return await _notes(session, Paper.folder_id.is_(None))
    if own_folder:
        return await _notes(session, Paper.folder_id == folder_id)
    folders = list(await session.scalars(select(Folder)))
    return await _notes(session, Paper.folder_id.in_(family(folders, folder_id)))


async def _notes(
    session: SessionDep, of_papers: ColumnElement[bool] | None = None
) -> list[ReaderNoteOut]:
    # Only the columns that are listed: the places on the page are most of a highlight.
    marked = select(
        Highlight.id,
        Highlight.paper_id,
        Highlight.page_number,
        Highlight.quote,
        Highlight.note,
        Highlight.color,
        Highlight.tags,
        Highlight.created_at,
        Highlight.updated_at,
    )
    written = select(MarginNote)
    if of_papers is not None:
        papers = select(Paper.id).where(of_papers)
        marked = marked.where(Highlight.paper_id.in_(papers))
        written = written.where(MarginNote.paper_id.in_(papers))
    highlights = await session.execute(marked)
    margins = await session.scalars(written)
    notes = [
        ReaderNoteOut(
            id=row.id,
            kind="highlight",
            paper_id=row.paper_id,
            page_number=row.page_number,
            quote=row.quote,
            text=row.note,
            color=row.color,
            tags=row.tags,
            created_at=row.created_at,
            updated_at=row.updated_at,
        )
        for row in highlights
    ]
    notes += [
        ReaderNoteOut(
            id=note.id,
            kind="margin",
            paper_id=note.paper_id,
            page_number=note.page_number,
            quote="",
            text=note.text,
            color=None,
            tags=note.tags,
            created_at=note.created_at,
            updated_at=note.updated_at,
        )
        for note in margins
    ]
    return sorted(notes, key=lambda note: (note.created_at, note.id), reverse=True)


@router.post("/notebooks/{notebook_id}/find", response_model=list[NotebookPassageOut])
async def find_in_notebooks(
    notebook_id: str, payload: NotebookFindIn, session: SessionDep
) -> list[NotebookPassageOut]:
    """What the reader's other notebooks say that shares the most words with the text, the closest
    first. They are those of the same research, as for the notes. Uses no AI."""
    notebooks = await _of_research(session, notebook_id, payload.everywhere)
    parts = [
        NotebookPassageOut(notebook_id=each.id, notebook_title=each.title, **asdict(block))
        for each in notebooks
        if each.id != notebook_id
        for block in blocks_of(each.content)
    ]
    # Counting the words of many notebooks takes a moment: other requests go on meanwhile.
    texts = [part.text for part in parts]
    ranked = await asyncio.to_thread(rank_texts, payload.text, texts, only_close=True)
    taken: Counter[str] = Counter()
    found: list[NotebookPassageOut] = []
    for part in (parts[n] for n in ranked):
        if taken[part.notebook_id] < FOUND_PER_NOTEBOOK and len(found) < MAX_FOUND:
            taken[part.notebook_id] += 1
            found.append(part)
    return found


async def _of_research(
    session: SessionDep, notebook_id: str, everywhere: bool
) -> Sequence[Notebook]:
    """The notebooks of the same research as this one, itself among them, or all there are. The
    last one written in comes first."""
    folder_id = (await load_notebook(session, notebook_id)).folder_id
    wanted = select(Notebook)
    if not everywhere:
        if folder_id is None:
            wanted = wanted.where(Notebook.folder_id.is_(None))
        else:
            folders = list(await session.scalars(select(Folder)))
            wanted = wanted.where(Notebook.folder_id.in_(family(folders, folder_id)))
    return (await session.scalars(wanted.order_by(Notebook.updated_at.desc(), Notebook.id))).all()


@router.get("/notebooks/{notebook_id}/search", response_model=list[NotebookMatchesOut])
async def search_notebooks(
    notebook_id: str,
    session: SessionDep,
    q: Annotated[str, Query(max_length=200)],
    everywhere: bool = False,
) -> list[NotebookMatchesOut]:
    """Each place in this notebook and the others that has every word of ``q``, as the search of
    the papers finds words. This notebook comes first. Uses no AI."""
    notebooks = await _of_research(session, notebook_id, everywhere)
    search = parse_search(q)
    if not search.terms:
        return []
    finder = PassageFinder(search)
    written = [(each.id, each.title, each.content) for each in notebooks]

    def look() -> list[NotebookMatchesOut]:
        found: list[NotebookMatchesOut] = []
        for id, title, content in written:
            matches = [
                NotebookMatchOut(
                    parts=parts_out(passage),
                    cut_start=passage.cut_start,
                    cut_end=passage.cut_end,
                    **asdict(block),
                )
                for block in blocks_of(content, headings=True)
                for passage in finder.in_own(PassageKind.NOTE, None, block.text)
            ]
            if matches:
                found.append(
                    NotebookMatchesOut(
                        notebook_id=id,
                        notebook_title=title,
                        matches=matches[:MAX_MATCHES],
                        total=len(matches),
                    )
                )
        return sorted(found, key=lambda each: each.notebook_id != notebook_id)

    # Reading many notebooks takes a moment: other requests go on meanwhile.
    return await asyncio.to_thread(look)


@router.get("/notebooks", response_model=list[NotebookSummaryOut])
async def list_notebooks(session: SessionDep) -> list[NotebookSummaryOut]:
    columns = [getattr(Notebook, name) for name in NotebookSummaryOut.model_fields]
    rows = await session.execute(select(*columns).order_by(Notebook.updated_at.desc()))
    return [NotebookSummaryOut.model_validate(row) for row in rows]


@router.get("/papers/{paper_id}/notebook-uses", response_model=list[NotebookUseOut])
async def list_uses(paper_id: str, session: SessionDep) -> list[NotebookUseOut]:
    """Every place in the reader's notebooks where this paper is used, the last notebook written
    in first."""
    await load_paper(session, paper_id)
    # The id is letters and digits, so it stands in the document's JSON as it is.
    query = (
        select(Notebook)
        .where(cast(Notebook.content, String).contains(paper_id))
        .order_by(Notebook.updated_at.desc(), Notebook.id)
    )
    return [
        NotebookUseOut(notebook_id=notebook.id, notebook_title=notebook.title, **asdict(use))
        for notebook in await session.scalars(query)
        for use in uses_of(notebook.content, paper_id)
    ]


@router.get("/notebook-places", response_model=list[NotebookPlaceOut])
async def list_places(session: SessionDep) -> list[NotebookPlaceOut]:
    """Every notebook with its headings, to link to, the last one written in first. Those in the
    trash are marked, so that a link to one can say so."""
    rows = await session.execute(
        select(Notebook.id, Notebook.title, Notebook.deleted_at, Notebook.content).order_by(
            Notebook.updated_at.desc(), Notebook.id
        ),
        execution_options=WITH_TRASH,
    )
    notebooks = rows.all()

    def read() -> list[NotebookPlaceOut]:
        return [
            NotebookPlaceOut(
                notebook_id=each.id,
                title=each.title,
                deleted=each.deleted_at is not None,
                headings=[NotebookHeadingOut.model_validate(h) for h in headings_of(each.content)],
            )
            for each in notebooks
        ]

    # Reading many notebooks takes a moment: other requests go on meanwhile.
    return await asyncio.to_thread(read)


@router.get("/notebooks/{notebook_id}/linked-from", response_model=list[LinkedFromOut])
async def list_linked_from(notebook_id: str, session: SessionDep) -> list[LinkedFromOut]:
    """Every sentence in the other notebooks that links to this one."""
    await load_notebook(session, notebook_id)
    query = (
        select(Notebook)
        .where(cast(Notebook.content, String).contains(notebook_id), Notebook.id != notebook_id)
        .order_by(Notebook.updated_at.desc(), Notebook.id)
    )
    return [
        LinkedFromOut(notebook_id=notebook.id, notebook_title=notebook.title, **asdict(link))
        for notebook in await session.scalars(query)
        for link in links_to(notebook.content, notebook_id)
    ]


@router.post("/notebooks", response_model=NotebookOut, status_code=status.HTTP_201_CREATED)
async def create_notebook(payload: NotebookCreate, session: SessionDep) -> Notebook:
    await check_notebook_room(session)
    await _check_folder(session, payload.folder_id)
    notebook = Notebook(title=payload.title, folder_id=payload.folder_id, content=EMPTY)
    session.add(notebook)
    await session.commit()
    return notebook


@router.get("/notebooks/{notebook_id}", response_model=NotebookOut)
async def get_notebook(notebook_id: str, session: SessionDep) -> Notebook:
    return await load_notebook(session, notebook_id)


@router.get("/notebooks/{notebook_id}/ai-use", response_model=NotebookAIUseOut)
async def ai_use(notebook_id: str, session: SessionDep) -> NotebookAIUseOut:
    """What AI was used for on the papers a notebook cites, and beside it."""
    notebook = await load_notebook(session, notebook_id)
    calls = await session.execute(
        select(AICall.paper_id, AICall.task, AICall.model, AICall.created_at)
        .where(
            or_(
                AICall.paper_id.is_not(None),
                (AICall.task != Task.NOTEBOOK) & (AICall.created_at >= notebook.created_at),
            )
        )
        .order_by(AICall.created_at)
    )
    cited = cited_papers(notebook.content)
    papers: list[tuple[str, str, datetime]] = []
    elsewhere: list[tuple[str, str, datetime]] = []
    for paper_id, task, model, made in calls:
        if paper_id is None:
            elsewhere.append((task, model, made))
        elif paper_id in cited:
            papers.append((task, model, made))
    asked = (
        await session.execute(
            select(
                func.count(), func.min(ListMessage.created_at), func.max(ListMessage.created_at)
            ).where(ListMessage.notebook_id == notebook_id, ListMessage.role == "user")
        )
    ).one()
    return NotebookAIUseOut(
        papers=_by_task(papers),
        elsewhere=_by_task(elsewhere),
        questions=asked[0],
        first_question=asked[1],
        last_question=asked[2],
    )


def _by_task(calls: list[tuple[str, str, datetime]]) -> list[AIUseOut]:
    """Calls in the order they were made, together by what they were for."""
    tasks: dict[str, list[tuple[str, datetime]]] = {}
    for task, model, made in calls:
        tasks.setdefault(task, []).append((model, made))
    return [
        AIUseOut(
            task=task,
            times=len(made),
            models=sorted({model for model, _ in made}),
            first=made[0][1],
            last=made[-1][1],
        )
        for task, made in tasks.items()
    ]


@router.patch("/notebooks/{notebook_id}", response_model=NotebookSummaryOut)
async def update_notebook(
    notebook_id: str, payload: NotebookUpdate, session: SessionDep
) -> Notebook:
    notebook = await load_notebook(session, notebook_id)
    if payload.title is not None:
        notebook.title = payload.title
    if "folder_id" in payload.model_fields_set:
        await _check_folder(session, payload.folder_id)
        notebook.folder_id = payload.folder_id
    if payload.pin_question is not None:
        notebook.pin_question = payload.pin_question
    if payload.numbered is not None:
        notebook.numbered = payload.numbered
    await session.commit()
    return notebook


@router.put("/notebooks/{notebook_id}/content", response_model=NotebookSummaryOut)
async def save_content(notebook_id: str, payload: NotebookContent, session: SessionDep) -> Notebook:
    """Save what was written over ``revision``. When the notebook was changed elsewhere since,
    nothing is saved and the answer is 409."""
    if payload.content.get("type") != "doc":
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "This is not a notebook.")
    if len(json.dumps(payload.content)) > MAX_CONTENT:
        raise HTTPException(
            status.HTTP_413_CONTENT_TOO_LARGE,
            "This notebook is too long to save. Continue in a new one.",
        )
    before = await load_notebook(session, notebook_id)
    text = plain_text(payload.content)
    unwritten = payload.unwritten and plain_text(before.content) == text
    written_at = before.updated_at if unwritten else datetime.now(UTC)
    if not unwritten:
        await keep_before_saving(session, before, payload.content)
    # In one statement, so that of two windows saving at once only one can win.
    saved = await session.scalar(
        update(Notebook)
        .where(Notebook.id == notebook_id, Notebook.revision == payload.revision)
        .values(
            content=payload.content,
            excerpt=excerpt_of(text),
            words=word_count(text),
            revision=payload.revision + 1,
            updated_at=written_at,
        )
        .returning(Notebook.id)
        .execution_options(synchronize_session=False)
    )
    if saved is None:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "This notebook was changed in another window."
        )
    await session.commit()
    return await load_notebook(session, notebook_id)


@router.post(
    "/notebooks/{notebook_id}/duplicate",
    response_model=NotebookSummaryOut,
    status_code=status.HTTP_201_CREATED,
)
async def duplicate_notebook(notebook_id: str, session: SessionDep) -> Notebook:
    await check_notebook_room(session)
    original = await load_notebook(session, notebook_id)
    copy = Notebook(
        title=f"{original.title or 'Untitled notebook'} (copy)"[:300],
        folder_id=original.folder_id,
        pin_question=original.pin_question,
        numbered=original.numbered,
        content=original.content,
        excerpt=original.excerpt,
        words=original.words,
    )
    session.add(copy)
    await session.flush()
    copy.content = own_links_to(original.content, original.id, copy.id)
    for note_id in (await _pins(session, original.id)).note_ids:
        session.add(NotebookPin(notebook_id=copy.id, note_id=note_id))
    await session.commit()
    return copy


@router.get("/notebook-pins", response_model=list[NotebookPinOut])
async def list_all_pins(session: SessionDep) -> list[NotebookPin]:
    """Of every notebook at once, for a note to say which of them it is pinned to."""
    return list(await session.scalars(_all_pins()))


@router.get("/notebooks/{notebook_id}/pins", response_model=PinsOut)
async def list_pins(notebook_id: str, session: SessionDep) -> PinsOut:
    await load_notebook(session, notebook_id)
    return await _pins(session, notebook_id)


@router.put("/notebooks/{notebook_id}/pins/{note_id}", response_model=PinsOut)
async def pin_note(notebook_id: str, note_id: str, session: SessionDep) -> PinsOut:
    await load_notebook(session, notebook_id)
    if (
        await session.get(Highlight, note_id) is None
        and await session.get(MarginNote, note_id) is None
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "note not found")
    if await session.get(NotebookPin, (notebook_id, note_id)) is None:
        session.add(NotebookPin(notebook_id=notebook_id, note_id=note_id))
        try:
            await session.commit()
        except IntegrityError:  # pinned in another window just now
            await session.rollback()
    return await _pins(session, notebook_id)


@router.delete("/notebooks/{notebook_id}/pins/{note_id}", response_model=PinsOut)
async def unpin_note(notebook_id: str, note_id: str, session: SessionDep) -> PinsOut:
    await load_notebook(session, notebook_id)
    pin = await session.get(NotebookPin, (notebook_id, note_id))
    if pin is not None:
        await session.delete(pin)
        await session.commit()
    return await _pins(session, notebook_id)


@router.delete("/notebooks/{notebook_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_notebook(notebook_id: str, session: SessionDep) -> Response:
    """To the trash (app.api.routes.notebook_trash). A link to it ends, also if it is recovered."""
    (await load_notebook(session, notebook_id)).deleted_at = datetime.now(UTC)
    await session.execute(delete(NotebookShare).where(NotebookShare.notebook_id == notebook_id))
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/outside-sources", response_model=list[OutsideSourceOut])
async def list_sources(session: SessionDep) -> list[OutsideSource]:
    query = select(OutsideSource).order_by(OutsideSource.created_at.desc())
    return list((await session.scalars(query)).all())


@router.post(
    "/outside-sources", response_model=OutsideSourceOut, status_code=status.HTTP_201_CREATED
)
async def add_source(payload: OutsideSourceCreate, session: SessionDep) -> OutsideSource:
    count = await session.scalar(select(func.count()).select_from(OutsideSource))
    if (count or 0) >= MAX_SOURCES:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "You have as many outside sources as can be kept."
        )
    source = OutsideSource(title=payload.title, authors=[])
    _set(source, payload)
    session.add(source)
    await session.commit()
    return source


@router.post("/outside-sources/lookup", response_model=SourceDetailsOut)
async def look_up_source(
    payload: SourceLookupIn, importer: ImporterDep, pages: WebPagesDep
) -> SourceDetailsOut:
    """The details of a web page, or of the DOI, arXiv ID or title given. Nothing is saved."""
    address = _web_page(payload.query)
    if address is None:
        found = await find_details(importer, payload.query, None)
        return SourceDetailsOut(**found.model_dump())
    return await _page_details(pages, address)


@router.patch("/outside-sources/{source_id}", response_model=OutsideSourceOut)
async def update_source(
    source_id: str, payload: OutsideSourceFields, session: SessionDep
) -> OutsideSource:
    source = await _load_source(session, source_id)
    _set(source, payload)
    await session.commit()
    return source


@router.delete("/outside-sources/{source_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_source(source_id: str, session: SessionDep) -> Response:
    await session.delete(await _load_source(session, source_id))
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _set(source: OutsideSource, payload: OutsideSourceFields) -> None:
    correct_details(source, payload)
    if "source_url" in payload.model_fields_set:
        source.source_url = payload.source_url or None


def _web_page(query: str) -> str | None:
    """The address asked for, unless it leads to a record that says more, or is no address."""
    try:
        parsed = parse_link(query)
    except UnsupportedLinkError:
        parsed = None
    if parsed is not None and parsed.kind is not LinkKind.PDF_URL:
        return None
    if " " in query:
        return None
    try:
        return web_address(query)
    except InvalidWebAddressError:
        return None


async def _page_details(pages: WebPageReader, address: str) -> SourceDetailsOut:
    try:
        page = await pages.read(address)
    except PdfDownloadError as error:
        logger.info("source.read_failed", extra={"reason": str(error)})
        page = None
    return SourceDetailsOut(
        title=(page.title if page else None) or "",
        authors=page.authors if page else [],
        year=page.year if page else None,
        venue=page.site if page else None,
        doi=None,
        arxiv_id=None,
        published_url=None,
        volume=None,
        issue=None,
        page_range=None,
        publisher=None,
        entry_type="webpage",
        source=None,
        source_url=address,
    )


async def _pins(session: SessionDep, notebook_id: str) -> PinsOut:
    query = _all_pins().where(NotebookPin.notebook_id == notebook_id)
    return PinsOut(note_ids=[pin.note_id for pin in await session.scalars(query)])


def _all_pins() -> Select[NotebookPin]:
    """The last one first, without those whose note is gone."""
    return (
        select(NotebookPin)
        .where(
            NotebookPin.notebook_id.in_(select(Notebook.id)),
            or_(
                NotebookPin.note_id.in_(select(Highlight.id)),
                NotebookPin.note_id.in_(select(MarginNote.id)),
            ),
        )
        .order_by(NotebookPin.created_at.desc(), NotebookPin.note_id)
    )


async def load_notebook(session: SessionDep, notebook_id: str) -> Notebook:
    notebook = await session.get(Notebook, notebook_id, populate_existing=True)
    if notebook is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "notebook not found")
    return notebook


async def _load_source(session: SessionDep, source_id: str) -> OutsideSource:
    source = await session.get(OutsideSource, source_id)
    if source is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "source not found")
    return source


async def _check_folder(session: SessionDep, folder_id: str | None) -> None:
    if folder_id and await session.get(Folder, folder_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "folder not found")


async def check_notebook_room(session: SessionDep) -> None:
    count = await session.scalar(select(func.count(Notebook.id)))
    if (count or 0) >= MAX_NOTEBOOKS:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"You have {MAX_NOTEBOOKS} notebooks, which is as many as can be kept. "
            "Delete one to make room.",
        )
