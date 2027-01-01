"""Import papers from a Zotero library: stored PDFs first, then open-access copies by DOI/arXiv.

The highlights and notes made on them in Zotero come along, also for papers that were here before.
"""

from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Folder, Paper
from app.providers.base import (
    PaperNotFoundError,
    ProviderResponseError,
)
from app.providers.zotero import ZoteroAuthError, ZoteroChildren, ZoteroClient, ZoteroItem
from app.services.duplicates import find_record, is_elsewhere, research_of
from app.services.importer import LinkImporter
from app.services.link_parser import UnsupportedLinkError
from app.services.paper_service import create_paper
from app.services.pdf_fetcher import PdfDownloadError
from app.services.pdf_text import InvalidPdfError
from app.services.storage import PdfStorage
from app.services.storage_room import NoRoomError
from app.services.zotero_notes import bring_notes


@dataclass
class ZoteroImportResult:
    folder_id: str
    imported: list[Paper] = field(default_factory=list)
    skipped: list[tuple[str, str]] = field(default_factory=list)  # (title, reason)
    # Highlights and notes, on papers added now and on those that were here before.
    notes: int = 0
    noted_before: int = 0  # how many of the papers here before got some
    left_out: int = 0  # boxes around figures and drawings, which have no words
    notes_failed: list[str] = field(default_factory=list)  # titles


async def import_zotero(
    session: AsyncSession,
    storage: PdfStorage,
    zotero: ZoteroClient,
    links: LinkImporter,
    *,
    user_id: str,
    api_key: str,
    collection_key: str | None,
    collection_name: str | None,
    limit: int,
    parent_id: str | None = None,
) -> ZoteroImportResult:
    items = await zotero.items(user_id, api_key, collection_key=collection_key, limit=limit)
    """``parent_id`` is the folder that the collection's own folder goes in."""
    folder = await _folder(session, collection_name or "Zotero", parent_id)
    near = await research_of(session, folder.id) if parent_id else set()
    result = ZoteroImportResult(folder_id=folder.id)
    full = ""
    for item in items:
        title = item.metadata.title
        there = await find_record(session, item.metadata, near)
        if there is not None and not is_elsewhere(there, near):
            result.skipped.append((title, "already in your library"))
            notes = result.notes
            await _bring(session, storage, zotero, result, there, item, user_id, api_key)
            result.noted_before += result.notes > notes
            continue
        if full:  # download nothing more
            result.skipped.append((title, full))
            continue
        try:
            children = await zotero.children(user_id, api_key, item.key)
            data, file_key = None, None
            if children.stored:
                file_key = children.stored[0]
                data = await zotero.pdf(user_id, api_key, file_key)
            source = item.metadata.landing_page_url
            if data is None:
                link = _open_access_link(item)
                if link is None:
                    result.skipped.append((title, "no PDF in Zotero and no DOI or arXiv ID"))
                    continue
                fetched = await links.fetch(link)
                data, source, file_key = fetched.data, fetched.source_url, None
            paper = await create_paper(
                session,
                storage,
                data,
                filename=f"{item.key}.pdf",
                metadata=item.metadata,
                folder_id=folder.id,
                source_url=source,
            )
        except NoRoomError as error:
            full = str(error)
            result.skipped.append((title, full))
            continue
        except (
            InvalidPdfError,
            PdfDownloadError,
            PaperNotFoundError,
            ProviderResponseError,
            UnsupportedLinkError,
        ) as error:
            result.skipped.append((title, _reason(error)))
            continue
        result.imported.append(paper)
        await _bring(
            session, storage, zotero, result, paper, item, user_id, api_key, children, file_key
        )
    return result


async def _bring(
    session: AsyncSession,
    storage: PdfStorage,
    zotero: ZoteroClient,
    result: ZoteroImportResult,
    paper: Paper,
    item: ZoteroItem,
    user_id: str,
    api_key: str,
    children: ZoteroChildren | None = None,
    file_key: str | None = None,
) -> None:
    """The paper is here already, so a failure is noted and the import goes on."""
    title = item.metadata.title
    try:
        if children is None:
            children = await zotero.children(user_id, api_key, item.key)
        annotations = [
            annotation
            for pdf in children.pdfs
            for annotation in await zotero.annotations(user_id, api_key, pdf)
        ]
        if not annotations and not children.notes:
            return
        brought = await bring_notes(
            session,
            paper,
            storage.path(paper.pdf_key).read_bytes(),
            annotations,
            children.notes,
            file_key=file_key,
        )
    except (ProviderResponseError, ZoteroAuthError, OSError):
        result.notes_failed.append(title)
        return
    result.notes += brought.added
    result.left_out += brought.left_out


def _open_access_link(item: ZoteroItem) -> str | None:
    if item.metadata.arxiv_id:
        return f"arXiv:{item.metadata.arxiv_id}"
    if item.metadata.doi:
        return item.metadata.doi
    return None


def _reason(error: Exception) -> str:
    if isinstance(error, InvalidPdfError):
        return "the attached file is not a readable PDF"
    return str(error) or "the PDF could not be downloaded"


async def _folder(session: AsyncSession, name: str, parent_id: str | None) -> Folder:
    name = name.strip()[:120] or "Zotero"
    existing = await session.scalar(
        select(Folder).where(Folder.name == name, Folder.parent_id == parent_id).limit(1)
    )
    if existing:
        return existing
    folder = Folder(name=name, parent_id=parent_id)
    session.add(folder)
    await session.commit()
    return folder
