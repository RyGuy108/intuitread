from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Paper, PaperPage, Reference
from app.domain.paper import PaperMetadata
from app.domain.search_text import search_text
from app.services.pdf_text import ExtractedPdf, guess_title, read_pdf
from app.services.storage import PdfStorage
from app.services.storage_room import check_room


async def create_paper(
    session: AsyncSession,
    storage: PdfStorage,
    data: bytes,
    *,
    filename: str,
    metadata: PaperMetadata | None = None,
    folder_id: str | None = None,
    source_url: str | None = None,
    extracted: ExtractedPdf | None = None,
) -> Paper:
    """Raises NoRoomError when the viewer has used up their space."""
    if extracted is None:
        extracted = await read_pdf(data)  # raises InvalidPdfError before anything is stored
    await check_room(session, storage, len(data))
    key = storage.save(data)
    authors = (extracted.author or "").replace(";", ",").split(",")
    paper = Paper(
        title=guess_title(extracted, filename.removesuffix(".pdf")),
        authors=[a.strip() for a in authors if a.strip()],
        source_url=source_url,
        details_source="pdf",
        pdf_key=key,
        page_count=len(extracted.pages),
        folder_id=folder_id,
        summary="",
    )
    if metadata is not None:
        paper.set_details(metadata)
    paper.pages = [
        PaperPage(page_number=index + 1, text=text, search_text=search_text(text))
        for index, text in enumerate(extracted.pages)
    ]
    session.add(paper)
    try:
        await session.commit()
    except Exception:
        storage.delete(key)
        raise
    return paper


async def copy_paper(
    session: AsyncSession, storage: PdfStorage, paper: Paper, folder_id: str
) -> Paper:
    """The same paper once more, for another research: its PDF, text and details, without anything
    the reader or the AI wrote about it. Raises NoRoomError as ``create_paper`` does."""
    path = storage.path(paper.pdf_key)
    await check_room(session, storage, path.stat().st_size)
    key = storage.copy(paper.pdf_key)
    made = Paper(pdf_key=key, page_count=paper.page_count, folder_id=folder_id, summary="")
    for column in Reference.__annotations__:
        setattr(made, column, getattr(paper, column))
    pages = await session.execute(
        select(PaperPage.page_number, PaperPage.text, PaperPage.search_text).where(
            PaperPage.paper_id == paper.id
        )
    )
    made.pages = [PaperPage(**row._mapping) for row in pages]
    session.add(made)
    try:
        await session.commit()
    except Exception:
        storage.delete(key)
        raise
    return made
