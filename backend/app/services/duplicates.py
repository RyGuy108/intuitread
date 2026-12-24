"""Finds the paper a reader is about to add when it is already in the library."""

from sqlalchemy import ColumnElement, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Paper
from app.domain.paper import PaperMetadata
from app.services.link_parser import LinkKind, UnsupportedLinkError, parse_link
from app.services.paper_check import normalize_title
from app.services.storage import PdfStorage

# A shorter title ("Introduction", "Deep learning") is shared by different papers.
MIN_TITLE_WORDS = 3
# A preprint and its journal version are a few years apart at most; a yearly report is not.
MAX_YEARS_APART = 3


async def find_by_link(session: AsyncSession, link: str) -> Paper | None:
    """The library's copy of what a pasted link points to, found without downloading anything."""
    try:
        parsed = parse_link(link)
    except UnsupportedLinkError:
        return None
    if parsed.kind is LinkKind.ARXIV:
        return await _first(session, func.lower(Paper.arxiv_id) == parsed.value.lower())
    if parsed.kind is LinkKind.DOI:
        return await _first(session, func.lower(Paper.doi) == parsed.value)
    return await _first(session, Paper.source_url == parsed.value)


async def find_copy(
    session: AsyncSession, storage: PdfStorage, data: bytes, metadata: PaperMetadata | None
) -> Paper | None:
    """The library's copy of a PDF: the same paper going by its details, or the same file."""
    if metadata is not None:
        found = await find_record(session, metadata)
        if found is not None:
            return found
    rows = await session.execute(select(Paper.id, Paper.pdf_key).order_by(Paper.created_at))
    for row in rows.all():
        if storage.holds(row.pdf_key, data):
            return await session.get(Paper, row.id)
    return None


async def find_record(session: AsyncSession, metadata: PaperMetadata) -> Paper | None:
    """The library's copy of a paper, by arXiv ID, DOI, or title and year."""
    if metadata.arxiv_id:
        found = await _first(session, func.lower(Paper.arxiv_id) == metadata.arxiv_id.lower())
        if found is not None:
            return found
    if metadata.doi:
        found = await _first(session, func.lower(Paper.doi) == metadata.doi.lower())
        if found is not None:
            return found
    title = normalize_title(metadata.title)
    if len(title.split()) < MIN_TITLE_WORDS:
        return None
    rows = await session.execute(
        select(Paper.id, Paper.title, Paper.year).order_by(Paper.created_at)
    )
    for row in rows.all():
        if normalize_title(row.title) == title and (
            metadata.year is None
            or row.year is None
            or abs(metadata.year - row.year) <= MAX_YEARS_APART
        ):
            return await session.get(Paper, row.id)
    return None


async def _first(session: AsyncSession, condition: ColumnElement[bool]) -> Paper | None:
    found: Paper | None = await session.scalar(
        select(Paper).where(condition).order_by(Paper.created_at).limit(1)
    )
    return found
