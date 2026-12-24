"""Correcting a paper's citation details, in one's library or in a team's folder."""

import re
from pathlib import Path

from fastapi import HTTPException, status

from app.api.schemas import DETAIL_FIELDS, DetailsUpdate, PaperDetailsOut
from app.db.models import Reference
from app.providers.base import PaperNotFoundError, ProviderResponseError
from app.providers.openalex import normalize_doi
from app.services.importer import LinkImporter


def correct_details(paper: Reference, payload: DetailsUpdate) -> None:
    if payload.title is not None:
        paper.title = payload.title
    if payload.authors is not None:
        paper.authors = [a for a in payload.authors if a]
    details = payload.model_fields_set & set(DETAIL_FIELDS)
    for field in details:
        value = getattr(payload, field)
        if field == "doi" and value:
            value = normalize_doi(value.removeprefix("doi:").strip())
        if field == "arxiv_id" and value:
            value = re.sub(r"(?i)^arxiv:\s*|v\d+$", "", value)
        setattr(paper, field, value if value not in ("", None) else None)
    if payload.details_source is not None:
        paper.details_source = payload.details_source
    elif details - {"cite_key"} or payload.authors is not None:
        paper.details_source = "manual"


async def find_details(importer: LinkImporter, query: str, pdf: Path | None) -> PaperDetailsOut:
    """The record of the DOI, arXiv ID or title asked for or, without any, of the PDF."""
    try:
        if query:
            found = await importer.lookup(query)
        elif pdf is None or not pdf.exists():
            raise HTTPException(status.HTTP_404_NOT_FOUND, "PDF file is missing")
        else:
            found = await importer.identify(pdf.read_bytes())
    except PaperNotFoundError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(error)) from error
    except ProviderResponseError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    if found is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            "No record found. Paste the paper's DOI or arXiv ID, or fill in the details by hand."
            if not query
            else "No record matches that. Check the DOI or arXiv ID, or try the full title.",
        )
    return PaperDetailsOut(
        title=found.title,
        authors=list(found.authors),
        year=found.year,
        venue=found.venue,
        doi=found.doi,
        arxiv_id=found.arxiv_id,
        published_url=found.published_url,
        volume=found.volume,
        issue=found.issue,
        page_range=found.page_range,
        publisher=found.publisher,
        entry_type=found.entry_type,
        source=found.source,
    )
