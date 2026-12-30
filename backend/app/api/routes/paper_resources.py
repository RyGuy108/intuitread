"""The code, datasets and models that go with a paper."""

import asyncio
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import func, select

from app.api.deps import SessionDep, StorageDep, load_paper
from app.api.schemas import PaperResourceIn, PaperResourceOut
from app.db.models import Paper, PaperResource
from app.services.paper_links import Kind, PaperLink, Resource, find_links, resource_at
from app.services.pdf_text import InvalidPdfError
from app.services.storage import PdfStorage
from app.services.web_page import InvalidWebAddressError, web_address

router = APIRouter(prefix="/papers/{paper_id}/resources", tags=["paper resources"])


@router.get("", response_model=list[PaperResourceOut])
async def list_resources(
    paper_id: str, session: SessionDep, storage: StorageDep
) -> list[PaperResourceOut]:
    """Those the reader added, then those the PDF links to. Uses no AI and asks no website."""
    return await listed_resources(session, storage, await load_paper(session, paper_id))


@router.post("", response_model=list[PaperResourceOut])
async def add_resource(
    paper_id: str, payload: PaperResourceIn, session: SessionDep, storage: StorageDep
) -> list[PaperResourceOut]:
    """Add a link, or put back one that was removed. Answers with the new list."""
    paper = await load_paper(session, paper_id)
    try:
        resource = _named(web_address(payload.url))
    except InvalidWebAddressError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    row = await _row(session, paper_id, resource.url)
    if row is None:
        session.add(PaperResource(paper_id=paper_id, url=resource.url))
    else:
        row.hidden = False
    await session.commit()
    return await listed_resources(session, storage, paper)


@router.delete("", response_model=list[PaperResourceOut])
async def remove_resource(
    paper_id: str, url: str, session: SessionDep, storage: StorageDep
) -> list[PaperResourceOut]:
    """Take a link off the list. One found in the PDF stays off."""
    paper = await load_paper(session, paper_id)
    row = await _row(session, paper_id, url)
    in_pdf = any(link.resource.url.lower() == url.lower() for link in await _found(storage, paper))
    if in_pdf:
        if row is None:
            session.add(PaperResource(paper_id=paper_id, url=url[:1000], hidden=True))
        else:
            row.hidden = True
    elif row is not None:
        await session.delete(row)
    await session.commit()
    return await listed_resources(session, storage, paper)


async def _row(session: SessionDep, paper_id: str, url: str) -> PaperResource | None:
    query = select(PaperResource).where(
        PaperResource.paper_id == paper_id, func.lower(PaperResource.url) == url.lower()
    )
    return (await session.scalars(query)).first()


async def listed_resources(
    session: SessionDep, storage: PdfStorage, paper: Paper
) -> list[PaperResourceOut]:
    rows = (
        await session.scalars(
            select(PaperResource)
            .where(PaperResource.paper_id == paper.id)
            .order_by(PaperResource.created_at)
        )
    ).all()
    hidden = {row.url.lower() for row in rows if row.hidden}
    found = await _found(storage, paper)
    in_pdf = {link.resource.url.lower() for link in found}
    added = [_named(r.url) for r in rows if not r.hidden and r.url.lower() not in in_pdf]
    return [
        *(
            PaperResourceOut(url=r.url, name=r.name, kind=r.kind.value, site=r.site, role="added")
            for r in added
        ),
        *(
            PaperResourceOut(
                url=link.resource.url,
                name=link.resource.name,
                kind=link.resource.kind.value,
                site=link.resource.site,
                role=link.role.value,
                page_number=link.page_number,
                quote=link.quote,
            )
            for link in found
            if link.resource.url.lower() not in hidden
        ),
    ]


def _named(url: str) -> Resource:
    known = resource_at(url)
    if known is not None:
        return known
    parsed = urlsplit(url)
    site = parsed.netloc.removeprefix("www.")
    return Resource(url, f"{site}{parsed.path.rstrip('/')}", Kind.OTHER, site)


async def _found(storage: PdfStorage, paper: Paper) -> tuple[PaperLink, ...]:
    path = storage.path(paper.pdf_key)
    return await asyncio.to_thread(_read, path) if path.exists() else ()


@lru_cache(maxsize=64)
def _read(path: Path) -> tuple[PaperLink, ...]:
    # A stored PDF never changes, so neither does what it links to.
    try:
        return tuple(find_links(path.read_bytes()))
    except InvalidPdfError:
        return ()
