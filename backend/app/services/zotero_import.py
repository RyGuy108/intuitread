"""Import papers from a Zotero library: stored PDFs first, then open-access copies by DOI/arXiv."""

from dataclasses import dataclass, field

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Folder, Paper
from app.providers.base import (
    PaperNotFoundError,
    ProviderConfigurationError,
    ProviderResponseError,
)
from app.providers.zotero import ZoteroClient, ZoteroItem
from app.services.importer import LinkImporter
from app.services.link_parser import UnsupportedLinkError
from app.services.paper_service import create_paper
from app.services.pdf_fetcher import PdfDownloadError
from app.services.pdf_text import InvalidPdfError
from app.services.storage import PdfStorage


@dataclass
class ZoteroImportResult:
    folder_id: str
    imported: list[Paper] = field(default_factory=list)
    skipped: list[tuple[str, str]] = field(default_factory=list)  # (title, reason)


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
) -> ZoteroImportResult:
    items = await zotero.items(user_id, api_key, collection_key=collection_key, limit=limit)
    folder = await _folder(session, collection_name or "Zotero")
    result = ZoteroImportResult(folder_id=folder.id)
    for item in items:
        title = item.metadata.title
        if await _already_in_library(session, item):
            result.skipped.append((title, "already in your library"))
            continue
        try:
            data = await zotero.pdf(user_id, api_key, item.key)
            source = item.metadata.landing_page_url
            if data is None:
                link = _open_access_link(item)
                if link is None:
                    result.skipped.append((title, "no PDF in Zotero and no DOI or arXiv ID"))
                    continue
                fetched = await links.fetch(link)
                data, source = fetched.data, fetched.source_url
            paper = await create_paper(
                session,
                storage,
                data,
                filename=f"{item.key}.pdf",
                metadata=item.metadata,
                folder_id=folder.id,
                source_url=source,
            )
        except (
            InvalidPdfError,
            PdfDownloadError,
            PaperNotFoundError,
            ProviderConfigurationError,
            ProviderResponseError,
            UnsupportedLinkError,
        ) as error:
            result.skipped.append((title, _reason(error)))
            continue
        result.imported.append(paper)
    return result


def _open_access_link(item: ZoteroItem) -> str | None:
    if item.metadata.arxiv_id:
        return f"arXiv:{item.metadata.arxiv_id}"
    if item.metadata.doi:
        return item.metadata.doi
    return None


def _reason(error: Exception) -> str:
    if isinstance(error, ProviderConfigurationError):
        return "no PDF in Zotero, and DOI lookup needs OPENALEX_API_KEY"
    if isinstance(error, InvalidPdfError):
        return "the attached file is not a readable PDF"
    return str(error) or "the PDF could not be downloaded"


async def _already_in_library(session: AsyncSession, item: ZoteroItem) -> bool:
    meta = item.metadata
    conditions = [func.lower(Paper.title) == meta.title.lower()]
    if meta.doi:
        conditions.append(func.lower(Paper.doi) == meta.doi.lower())
    if meta.arxiv_id:
        conditions.append(Paper.arxiv_id == meta.arxiv_id)
    found = await session.scalar(select(Paper.id).where(or_(*conditions)).limit(1))
    return found is not None


async def _folder(session: AsyncSession, name: str) -> Folder:
    name = name.strip()[:120] or "Zotero"
    existing = await session.scalar(
        select(Folder).where(Folder.name == name, Folder.parent_id.is_(None)).limit(1)
    )
    if existing:
        return existing
    folder = Folder(name=name)
    session.add(folder)
    await session.commit()
    return folder
