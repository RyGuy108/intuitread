"""Websites kept in the library's folders, beside the papers."""

import logging
from dataclasses import asdict

from fastapi import APIRouter, HTTPException, Response, status
from sqlalchemy import select

from app.api.deps import SessionDep, WebPagesDep
from app.api.schemas import SavedWebLinkOut, WebLinkCreate, WebLinkOut, WebLinkUpdate
from app.db.models import Folder, WebLink
from app.services.pdf_fetcher import PdfDownloadError
from app.services.web_page import InvalidWebAddressError, same_page_key, web_address

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/web-links", tags=["web links"])


@router.get("", response_model=list[WebLinkOut])
async def list_web_links(session: SessionDep) -> list[WebLink]:
    return list((await session.scalars(select(WebLink).order_by(WebLink.created_at.desc()))).all())


@router.post("", response_model=SavedWebLinkOut, status_code=status.HTTP_201_CREATED)
async def save_web_link(
    payload: WebLinkCreate, response: Response, session: SessionDep
) -> SavedWebLinkOut:
    """Save a page's address. Its title and the papers on it come from ``read`` afterwards, so
    that a slow site holds nothing up. A page the folder has already is returned with status 200
    and ``already_saved``; the same page can be kept in several folders."""
    try:
        url = web_address(payload.url)
    except InvalidWebAddressError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    await _check_folder(session, payload.folder_id)
    here = await session.scalars(select(WebLink).where(WebLink.folder_id == payload.folder_id))
    for owned in here:
        if same_page_key(owned.url) == same_page_key(url):
            response.status_code = status.HTTP_200_OK
            return SavedWebLinkOut.model_validate(owned).model_copy(update={"already_saved": True})
    link = WebLink(url=url, folder_id=payload.folder_id, note=payload.note)
    session.add(link)
    await session.commit()
    return SavedWebLinkOut.model_validate(link)


@router.post("/{link_id}/read", response_model=WebLinkOut)
async def read_web_link(link_id: str, session: SessionDep, pages: WebPagesDep) -> WebLink:
    """Fill in the title, description and linked papers from the page. A title the reader gave
    it stays. When the page can't be read, the link is kept with the status "failed"."""
    url = (await _load(session, link_id)).url
    await session.commit()  # hold no database connection while the site answers
    try:
        page = await pages.read(url)
    except PdfDownloadError as error:
        logger.info("web_link.read_failed", extra={"reason": str(error)})
        page = None
    link = await _load(session, link_id)  # it may have been changed or deleted meanwhile
    if page is None:
        link.status = "failed"
    else:
        link.title = link.title or page.title
        link.site = page.site
        link.description = page.description
        link.papers = [asdict(paper) for paper in page.papers]
        link.status = "read"
    await session.commit()
    return link


@router.patch("/{link_id}", response_model=WebLinkOut)
async def update_web_link(link_id: str, payload: WebLinkUpdate, session: SessionDep) -> WebLink:
    link = await _load(session, link_id)
    if payload.title is not None:
        link.title = payload.title
    if payload.note is not None:
        link.note = payload.note
    if payload.move_to_root:
        link.folder_id = None
    elif payload.folder_id is not None:
        await _check_folder(session, payload.folder_id)
        link.folder_id = payload.folder_id
    await session.commit()
    return link


@router.delete("/{link_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_web_link(link_id: str, session: SessionDep) -> Response:
    await session.delete(await _load(session, link_id))
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


async def _load(session: SessionDep, link_id: str) -> WebLink:
    link = await session.get(WebLink, link_id, populate_existing=True)
    if link is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "website not found")
    return link


async def _check_folder(session: SessionDep, folder_id: str | None) -> None:
    if folder_id and await session.get(Folder, folder_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "folder not found")
