from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Paper, PaperPage
from app.domain.paper import PaperMetadata
from app.services.pdf_text import extract_pdf, guess_title
from app.services.storage import PdfStorage


async def create_paper(
    session: AsyncSession,
    storage: PdfStorage,
    data: bytes,
    *,
    filename: str,
    metadata: PaperMetadata | None = None,
    folder_id: str | None = None,
    source_url: str | None = None,
) -> Paper:
    extracted = extract_pdf(data)  # raises InvalidPdfError before anything is stored
    key = storage.save(data)
    title = metadata.title if metadata else guess_title(extracted, filename.removesuffix(".pdf"))
    authors = (
        list(metadata.authors)
        if metadata and metadata.authors
        else (
            [a.strip() for a in extracted.author.replace(";", ",").split(",") if a.strip()]
            if extracted.author
            else []
        )
    )
    paper = Paper(
        title=title,
        authors=authors,
        year=metadata.year if metadata else None,
        venue=metadata.venue if metadata else None,
        abstract=metadata.abstract if metadata else None,
        doi=metadata.doi if metadata else None,
        arxiv_id=metadata.arxiv_id if metadata else None,
        source_url=source_url or (metadata.landing_page_url if metadata else None),
        published_url=metadata.published_url if metadata else None,
        volume=metadata.volume if metadata else None,
        issue=metadata.issue if metadata else None,
        page_range=metadata.page_range if metadata else None,
        publisher=metadata.publisher if metadata else None,
        entry_type=metadata.entry_type if metadata else None,
        details_source=(metadata.source if metadata else None) or "pdf",
        pdf_key=key,
        page_count=len(extracted.pages),
        folder_id=folder_id,
        summary="",
    )
    paper.pages = [
        PaperPage(page_number=index + 1, text=text) for index, text in enumerate(extracted.pages)
    ]
    session.add(paper)
    try:
        await session.commit()
    except Exception:
        storage.delete(key)
        raise
    return paper
