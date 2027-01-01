"""Adds a paper from an arXiv link, a DOI or a PDF link."""

from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Paper
from app.providers.base import PaperNotFoundError, ProviderResponseError
from app.services.details_lookup import DetailsLookup
from app.services.duplicates import find_by_link, find_copy, is_elsewhere, research_of
from app.services.importer import LinkImporter
from app.services.link_parser import UnsupportedLinkError
from app.services.paper_service import copy_paper, create_paper
from app.services.pdf_fetcher import PdfDownloadError
from app.services.pdf_text import InvalidPdfError, printed_details, read_pdf
from app.services.storage import PdfStorage
from app.services.storage_room import NoRoomError

# What can go wrong, each with a message for the reader.
ADD_FAILURES = (
    UnsupportedLinkError,
    InvalidPdfError,
    PaperNotFoundError,
    PdfDownloadError,
    ProviderResponseError,
    NoRoomError,
)


@dataclass(frozen=True)
class Added:
    paper: Paper
    # The library had it already, and nothing was added.
    already: bool = False
    # Its authors, year and venue are being looked up in the background.
    details_pending: bool = False


async def add_from_link(
    session: AsyncSession,
    storage: PdfStorage,
    importer: LinkImporter,
    details: DetailsLookup,
    link: str,
    folder_id: str | None,
    *,
    allow_duplicate: bool = False,
) -> Added:
    """A paper that only another workspace has is copied from there, without its notes."""
    near = await research_of(session, folder_id)

    async def from_library(owned: Paper) -> Added:
        if folder_id and is_elsewhere(owned, near):
            return Added(await copy_paper(session, storage, owned, folder_id))
        return Added(owned, already=True)

    if not allow_duplicate:
        owned = await find_by_link(session, link, near)
        if owned is not None:
            return await from_library(owned)
    imported = await importer.fetch(link)
    extracted = await read_pdf(imported.data)
    if not allow_duplicate:
        known = imported.metadata or printed_details(extracted)
        owned = await find_copy(session, storage, imported.data, known, near)
        if owned is not None:
            return await from_library(owned)
    paper = await create_paper(
        session,
        storage,
        imported.data,
        filename=imported.filename,
        metadata=imported.metadata,
        folder_id=folder_id,
        source_url=imported.source_url,
        extracted=extracted,
    )
    if imported.metadata is None:
        details.start(paper.id, extracted)
    return Added(paper, details_pending=imported.metadata is None)
