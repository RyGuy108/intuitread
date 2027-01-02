import asyncio
from collections import defaultdict
from datetime import UTC, datetime
from typing import Annotated
from urllib.parse import quote

from fastapi import (
    APIRouter,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
    status,
)
from fastapi.responses import FileResponse
from sqlalchemy import or_, select, update
from sqlalchemy.orm import defer

from app.api.deps import (
    DetailsDep,
    ImporterDep,
    SessionDep,
    StorageDep,
    load_paper,
)
from app.api.details import correct_details, find_details
from app.api.discard import discard_paper
from app.api.schemas import (
    AddedPaperOut,
    BacklinkOut,
    DetailsLookupIn,
    FolderCreate,
    FolderOut,
    FolderUpdate,
    PageTextOut,
    PaperCopyIn,
    PaperDetailsOut,
    PaperImport,
    PaperOpened,
    PaperOut,
    PaperSummaryOut,
    PaperTextOut,
    PaperTopicOut,
    PaperUpdate,
)
from app.core.config import Settings
from app.db.access import WITH_TRASH
from app.db.models import (
    Folder,
    Highlight,
    LiteratureReview,
    MarginNote,
    Notebook,
    NotebookImage,
    Paper,
    PaperPage,
    WebLink,
)
from app.providers.base import (
    PaperNotFoundError,
    ProviderResponseError,
)
from app.services.add_paper import add_from_link
from app.services.duplicates import find_copy, is_elsewhere, research_of
from app.services.folder_export import NotesApp, folder_zip
from app.services.folders import descendants, outermost, settled_folders
from app.services.link_parser import UnsupportedLinkError
from app.services.markdown_export import paper_markdown
from app.services.merge_papers import same_paper
from app.services.paper_service import copy_paper, create_paper
from app.services.pdf_fetcher import PdfDownloadError
from app.services.pdf_text import InvalidPdfError, clean_pages, printed_details, read_pdf
from app.services.research_topic import load_topic
from app.services.wikilinks import (
    LinkResolver,
    excerpt_around_link,
    rewrite_for_export,
    safe_filename,
)

router = APIRouter(tags=["library"])


# Folders ------------------------------------------------------------------------------------


@router.get("/folders", response_model=list[FolderOut])
async def list_folders(session: SessionDep) -> list[Folder]:
    return await settled_folders(session)


@router.post("/folders", response_model=FolderOut, status_code=status.HTTP_201_CREATED)
async def create_folder(payload: FolderCreate, session: SessionDep) -> Folder:
    if payload.parent_id and await session.get(Folder, payload.parent_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "parent folder not found")
    folder = Folder(name=payload.name, parent_id=payload.parent_id)
    session.add(folder)
    await session.commit()
    return folder


@router.patch("/folders/{folder_id}", response_model=FolderOut)
async def update_folder(folder_id: str, payload: FolderUpdate, session: SessionDep) -> Folder:
    folder = await session.get(Folder, folder_id)
    if folder is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "folder not found")
    if folder.team_id and (payload.name is not None and payload.name != folder.name):
        raise HTTPException(
            status.HTTP_409_CONFLICT, "This workspace has the name of its team. Rename the team."
        )
    if payload.name is not None:
        folder.name = payload.name
    if payload.move_to_root:
        folder.parent_id = None
    elif payload.parent_id is not None:
        if folder.parent_id is None:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "A workspace can’t go inside another one. Move its papers or folders instead.",
            )
        if await _would_cycle(session, folder_id, payload.parent_id):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "a folder cannot go inside itself")
        folder.parent_id = payload.parent_id
    if "topic" in payload.model_fields_set:
        folder.topic = payload.topic
    await session.commit()
    return folder


@router.delete("/folders/{folder_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_folder(
    folder_id: str, session: SessionDep, move_to: str | None = None
) -> Response:
    folder = await session.get(Folder, folder_id)
    if folder is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "folder not found")
    if folder.team_id:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "This workspace is there while you are in its team."
        )
    # What is in a folder is never deleted with it: it moves to the parent, or where it is told to.
    folders = list((await session.scalars(select(Folder))).all())
    doomed = descendants(folders, folder_id) | {folder_id}
    if move_to and (move_to in doomed or all(f.id != move_to for f in folders)):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "the folder to move things to is not there")
    place = move_to or folder.parent_id
    papers = await session.scalars(select(Paper).where(Paper.folder_id.in_(doomed)))
    for paper in papers:
        paper.folder_id = place
    for link in await session.scalars(select(WebLink).where(WebLink.folder_id.in_(doomed))):
        link.folder_id = place
    figures = select(NotebookImage).where(NotebookImage.folder_id.in_(doomed))
    for figure in await session.scalars(figures):
        figure.folder_id = place
    notebooks = select(Notebook).where(Notebook.folder_id.in_(doomed))
    for notebook in await session.scalars(notebooks, execution_options=WITH_TRASH):
        notebook.folder_id = place
    reviews = select(LiteratureReview).where(LiteratureReview.folder_id.in_(doomed))
    for review in await session.scalars(reviews):
        review.folder_id = place
    for child in sorted(
        (f for f in folders if f.id in doomed), key=lambda f: -_depth(folders, f.id)
    ):
        await session.delete(child)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/folders/{folder_id}/export/{app}.zip")
async def export_folder(
    folder_id: str,
    app: NotesApp,
    request: Request,
    session: SessionDep,
    opened_at: Annotated[str | None, Query(max_length=200)] = None,
) -> Response:
    """Every paper in a folder and the folders inside it, with its notes, and the
    websites kept there, for Obsidian or Notion.
    ``opened_at`` is the address IntuitRead is open at, which page numbers link back to."""
    folders = list((await session.scalars(select(Folder))).all())
    folder = next((f for f in folders if f.id == folder_id), None)
    if folder is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "folder not found")
    inside = descendants(folders, folder_id)
    in_export = Paper.folder_id.in_({folder_id, *inside})
    # Oldest first, so that of two papers with one title the same one keeps its file name.
    papers = await session.scalars(
        select(Paper).where(in_export).order_by(Paper.created_at, Paper.id)
    )
    highlights: defaultdict[str, list[Highlight]] = defaultdict(list)
    for highlight in await session.scalars(
        select(Highlight).join(Paper).where(in_export).options(defer(Highlight.rects))
    ):
        highlights[highlight.paper_id].append(highlight)
    notes: defaultdict[str, list[MarginNote]] = defaultdict(list)
    for note in await session.scalars(select(MarginNote).join(Paper).where(in_export)):
        notes[note.paper_id].append(note)
    websites: defaultdict[str, list[WebLink]] = defaultdict(list)
    for website in await session.scalars(
        select(WebLink)
        .where(WebLink.folder_id.in_({folder_id, *inside}))
        .order_by(WebLink.created_at)
    ):
        websites[website.folder_id or ""].append(website)
    titles = {row.id: row.title for row in await session.execute(select(Paper.id, Paper.title))}
    settings: Settings = request.app.state.settings
    body = await asyncio.to_thread(
        folder_zip,
        folder,
        [f for f in folders if f.id in inside],
        papers.all(),
        highlights,
        notes,
        websites,
        titles,
        app,
        # Only an address IntuitRead is known to run at: a made-up one would end up in the files.
        (settings.links_url or opened_at) if opened_at in settings.cors_origins else None,
    )
    filename = f"{safe_filename(folder.name)} ({app.value.capitalize()}).zip"
    return Response(
        body,
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}"},
    )


async def _would_cycle(session: SessionDep, folder_id: str, parent_id: str) -> bool:
    folders = list((await session.scalars(select(Folder))).all())
    if parent_id not in {f.id for f in folders}:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "parent folder not found")
    return parent_id == folder_id or parent_id in descendants(folders, folder_id)


def _depth(folders: list[Folder], folder_id: str) -> int:
    parents = {f.id: f.parent_id for f in folders}
    depth, current = 0, parents.get(folder_id)
    while current and depth < 100:
        depth, current = depth + 1, parents.get(current)
    return depth


# Papers -------------------------------------------------------------------------------------


@router.get("/papers", response_model=list[PaperSummaryOut])
async def list_papers(
    session: SessionDep,
    folder_id: str | None = None,
    q: Annotated[str | None, Query(max_length=200)] = None,
) -> list[Paper]:
    query = select(Paper).order_by(Paper.updated_at.desc())
    if folder_id:
        query = query.where(Paper.folder_id == folder_id)
    if q:
        like = f"%{q.strip()}%"
        query = query.where(or_(Paper.title.ilike(like), Paper.summary.ilike(like)))
    return list((await session.scalars(query)).all())


@router.post("/papers/upload", response_model=AddedPaperOut, status_code=status.HTTP_201_CREATED)
async def upload_paper(
    request: Request,
    response: Response,
    session: SessionDep,
    storage: StorageDep,
    details: DetailsDep,
    file: Annotated[UploadFile, File()],
    folder_id: Annotated[str | None, Form()] = None,
    allow_duplicate: Annotated[bool, Form()] = False,
) -> AddedPaperOut:
    """Add a PDF. When the library has the paper already, that copy is returned with status 200
    and ``already_in_library``, and nothing is added unless ``allow_duplicate`` is set. A
    paper that only another workspace has is added: each workspace has its own copy and notes.

    Answers as soon as the paper is saved. Its details are looked up in the background. No AI is
    used until the reader asks for something."""
    settings: Settings = request.app.state.settings
    data = await file.read(settings.max_pdf_bytes + 1)
    if len(data) > settings.max_pdf_bytes:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "PDF is larger than the limit")
    await _check_folder(session, folder_id)
    try:
        extracted = await read_pdf(data)
        if not allow_duplicate:
            near = await research_of(session, folder_id)
            owned = await find_copy(session, storage, data, printed_details(extracted), near)
            if owned is not None and folder_id and is_elsewhere(owned, near):
                return AddedPaperOut.model_validate(
                    await copy_paper(session, storage, owned, folder_id)
                )
            if owned is not None:
                return _already_in_library(owned, response)
        paper = await create_paper(
            session,
            storage,
            data,
            filename=file.filename or "paper.pdf",
            folder_id=folder_id,
            extracted=extracted,
        )
    except InvalidPdfError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    details.start(paper.id, extracted)
    return AddedPaperOut.model_validate(paper).model_copy(update={"details_pending": True})


@router.post("/papers/import", response_model=AddedPaperOut, status_code=status.HTTP_201_CREATED)
async def import_paper(
    payload: PaperImport,
    response: Response,
    session: SessionDep,
    storage: StorageDep,
    importer: ImporterDep,
    details: DetailsDep,
) -> AddedPaperOut:
    """Add a paper from an arXiv link, a DOI or a PDF link. A paper the library has already is
    treated as in an upload."""
    await _check_folder(session, payload.folder_id)
    try:
        added = await add_from_link(
            session,
            storage,
            importer,
            details,
            payload.link,
            payload.folder_id,
            allow_duplicate=payload.allow_duplicate,
        )
    except (UnsupportedLinkError, InvalidPdfError) as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    except PaperNotFoundError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(error)) from error
    except (PdfDownloadError, ProviderResponseError) as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    if added.already:
        return _already_in_library(added.paper, response)
    return AddedPaperOut.model_validate(added.paper).model_copy(
        update={"details_pending": added.details_pending}
    )


@router.post(
    "/papers/{paper_id}/copies", response_model=AddedPaperOut, status_code=status.HTTP_201_CREATED
)
async def copy_to_folder(
    paper_id: str,
    payload: PaperCopyIn,
    response: Response,
    session: SessionDep,
    storage: StorageDep,
) -> AddedPaperOut:
    """Put a paper in another research too. The copy starts without notes and keeps its own. A
    research that has the paper already gets no second one: that one is returned."""
    paper = await load_paper(session, paper_id)
    await _check_folder(session, payload.folder_id)
    near = await research_of(session, payload.folder_id)
    for other in await session.scalars(select(Paper).where(Paper.folder_id.in_(near))):
        if other.id == paper.id or same_paper(paper, other):
            return _already_in_library(other, response)
    return AddedPaperOut.model_validate(
        await copy_paper(session, storage, paper, payload.folder_id)
    )


def _already_in_library(paper: Paper, response: Response) -> AddedPaperOut:
    response.status_code = status.HTTP_200_OK
    return AddedPaperOut.model_validate(paper).model_copy(update={"already_in_library": True})


@router.get("/papers/{paper_id}", response_model=PaperOut)
async def get_paper(paper_id: str, session: SessionDep) -> Paper:
    return await load_paper(session, paper_id)


@router.get("/papers/{paper_id}/text", response_model=PaperTextOut)
async def get_paper_text(
    paper_id: str,
    session: SessionDep,
    start_page: Annotated[int, Query(ge=1)] = 1,
    end_page: Annotated[int | None, Query(ge=1)] = None,
) -> PaperTextOut:
    """The extracted text of a range of pages, for agents and other tools that read the paper."""
    paper = await load_paper(session, paper_id)
    last = min(end_page or paper.page_count, paper.page_count)
    query = (
        select(PaperPage)
        .where(
            PaperPage.paper_id == paper_id,
            PaperPage.page_number >= start_page,
            PaperPage.page_number <= last,
        )
        .order_by(PaperPage.page_number)
    )
    pages = (await session.scalars(query)).all()
    return PaperTextOut(
        paper_id=paper_id,
        page_count=paper.page_count,
        pages=[
            PageTextOut(page_number=p.page_number, text=text)
            for p, text in zip(pages, clean_pages([p.text for p in pages]), strict=True)
        ],
    )


@router.patch("/papers/{paper_id}", response_model=PaperOut)
async def update_paper(paper_id: str, payload: PaperUpdate, session: SessionDep) -> Paper:
    paper = await load_paper(session, paper_id)
    correct_details(paper, payload)
    if payload.summary is not None:
        if payload.summary_over is None:
            paper.summary = payload.summary
        else:
            # Checked and saved in one statement, so of two windows saving at once one is told.
            saved = await session.scalar(
                update(Paper)
                .where(
                    Paper.id == paper_id,
                    Paper.summary.in_([*payload.summary_over, payload.summary]),
                )
                .values(summary=payload.summary)
                .returning(Paper.id)
            )
            if saved is None:
                raise HTTPException(409, "This summary was changed in another window.")
    if payload.saved_note is not None:
        paper.saved_note = payload.saved_note
    if payload.reading_status is not None:
        paper.reading_status = payload.reading_status
    if payload.move_to_root:
        paper.folder_id = None
    elif payload.folder_id is not None:
        await _check_folder(session, payload.folder_id)
        paper.folder_id = payload.folder_id
    await session.commit()
    await session.refresh(paper)
    return paper


@router.get("/papers/{paper_id}/topic", response_model=PaperTopicOut)
async def paper_topic(paper_id: str, session: SessionDep) -> PaperTopicOut:
    """The reader's topic, which the Guide and summary are written for."""
    return PaperTopicOut(topic=await load_topic(session, await load_paper(session, paper_id)))


@router.post("/papers/{paper_id}/details/lookup", response_model=PaperDetailsOut)
async def lookup_details(
    paper_id: str,
    payload: DetailsLookupIn,
    session: SessionDep,
    storage: StorageDep,
    importer: ImporterDep,
) -> PaperDetailsOut:
    """Find a paper's bibliographic record without saving it: by the DOI, arXiv ID or title the
    reader gives, or from the PDF itself when they give nothing. The reader checks it first."""
    paper = await load_paper(session, paper_id)
    return await find_details(importer, payload.query, storage.path(paper.pdf_key))


@router.post("/papers/{paper_id}/opened", response_model=PaperOut)
async def paper_opened(paper_id: str, payload: PaperOpened, session: SessionDep) -> Paper:
    """Remember when and where the reader last was, for Continue reading. Opening a paper that
    was not started marks it in progress."""
    paper = await load_paper(session, paper_id)
    paper.last_opened_at = datetime.now(UTC)
    paper.last_page = min(payload.page, max(1, paper.page_count))
    if paper.reading_status == "not_started":
        paper.reading_status = "in_progress"
    await session.commit()
    await session.refresh(paper)
    return paper


@router.delete("/papers/{paper_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_paper(paper_id: str, request: Request, session: SessionDep) -> Response:
    await discard_paper(request.app.state, session, await load_paper(session, paper_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/papers/{paper_id}/pdf")
async def get_pdf(paper_id: str, session: SessionDep, storage: StorageDep) -> FileResponse:
    paper = await load_paper(session, paper_id)
    path = storage.path(paper.pdf_key)
    if not path.exists():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "PDF file is missing")
    # A paper's PDF never changes, so a browser that has it need not ask again.
    return FileResponse(
        path,
        media_type="application/pdf",
        # Someone else signing in to the browser does.
        headers={"Cache-Control": "private, max-age=604800, immutable", "Vary": "Cookie"},
    )


@router.get("/papers/{paper_id}/backlinks", response_model=list[BacklinkOut])
async def backlinks(paper_id: str, session: SessionDep) -> list[BacklinkOut]:
    await load_paper(session, paper_id)
    query = select(Paper.id, Paper.title, Paper.summary, Paper.folder_id)
    papers = list((await session.execute(query)).all())
    folders = list((await session.scalars(select(Folder))).all())
    research = {row.id: row.folder_id and outermost(folders, row.folder_id) for row in papers}
    resolvers: dict[str | None, LinkResolver] = {}

    def resolver_in(source: str) -> LinkResolver:
        """A title leads to the copy in the same research as the note, if there are several."""
        own = research.get(source)
        if own not in resolvers:
            near = sorted(papers, key=lambda row: research[row.id] != own)
            resolvers[own] = LinkResolver((row.id, row.title) for row in near)
        return resolvers[own]

    titles = {row.id: row.title for row in papers}
    found: list[BacklinkOut] = []
    for row in papers:
        if row.id == paper_id or "[[" not in row.summary:
            continue
        resolver = resolver_in(row.id)
        if resolver.links_to(row.summary, paper_id):
            found.append(
                BacklinkOut(
                    source_paper_id=row.id,
                    source_paper_title=row.title,
                    kind="summary",
                    note_id=None,
                    page_number=None,
                    excerpt=excerpt_around_link(row.summary, resolver, paper_id),
                )
            )
    highlights = await session.scalars(select(Highlight).where(Highlight.note.contains("[[")))
    for highlight in highlights:
        resolver = resolver_in(highlight.paper_id)
        if resolver.links_to(highlight.note, paper_id):
            found.append(
                BacklinkOut(
                    source_paper_id=highlight.paper_id,
                    source_paper_title=titles.get(highlight.paper_id, ""),
                    kind="highlight",
                    note_id=highlight.id,
                    page_number=highlight.page_number,
                    excerpt=excerpt_around_link(highlight.note, resolver, paper_id),
                )
            )
    notes = await session.scalars(select(MarginNote).where(MarginNote.text.contains("[[")))
    for note in notes:
        resolver = resolver_in(note.paper_id)
        if resolver.links_to(note.text, paper_id):
            found.append(
                BacklinkOut(
                    source_paper_id=note.paper_id,
                    source_paper_title=titles.get(note.paper_id, ""),
                    kind="margin_note",
                    note_id=note.id,
                    page_number=note.page_number,
                    excerpt=excerpt_around_link(note.text, resolver, paper_id),
                )
            )
    return found


@router.get("/papers/{paper_id}/export.md")
async def export_paper(paper_id: str, session: SessionDep) -> Response:
    paper = await load_paper(session, paper_id)
    highlights = list(
        (await session.scalars(select(Highlight).where(Highlight.paper_id == paper_id))).all()
    )
    notes = list(
        (await session.scalars(select(MarginNote).where(MarginNote.paper_id == paper_id))).all()
    )
    titles = {row.id: row.title for row in await session.execute(select(Paper.id, Paper.title))}
    body = paper_markdown(paper, highlights, notes, lambda text: rewrite_for_export(text, titles))
    filename = safe_filename(paper.title).encode("ascii", "ignore").decode() or "paper"
    return Response(
        body,
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}.md"'},
    )


async def _check_folder(session: SessionDep, folder_id: str | None) -> None:
    if folder_id and await session.get(Folder, folder_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "folder not found")
