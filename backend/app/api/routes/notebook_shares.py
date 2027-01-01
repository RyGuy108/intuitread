"""The link with which others can read a notebook and comment on it, for the notebook's owner."""

from fastapi import APIRouter, HTTPException, Request, Response, status
from sqlalchemy import delete

from app.api.deps import SessionDep
from app.api.routes.notebooks import load_notebook
from app.api.schemas import NotebookShareIn, NotebookShareOut
from app.core.config import Settings
from app.db.models import NotebookShare
from app.services.notebook_sharing import ShareError, checked_end, current_share, make_link
from app.services.notebook_versions import aware

router = APIRouter(prefix="/notebooks/{notebook_id}/share", tags=["notebooks"])


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


@router.get("", response_model=NotebookShareOut)
async def get_share(
    notebook_id: str, request: Request, response: Response, session: SessionDep
) -> NotebookShareOut:
    await load_notebook(session, notebook_id)
    response.headers["Cache-Control"] = "no-store"
    share = await current_share(session, notebook_id)
    return NotebookShareOut(
        available=_settings(request).in_production,
        expires_at=aware(share.expires_at) if share else None,
    )


@router.post("", response_model=NotebookShareOut, status_code=status.HTTP_201_CREATED)
async def make_share(
    notebook_id: str,
    payload: NotebookShareIn,
    request: Request,
    response: Response,
    session: SessionDep,
) -> NotebookShareOut:
    """A new link, told this once. One that was there stops working."""
    await load_notebook(session, notebook_id)
    settings = _settings(request)
    if not settings.in_production:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Sharing needs a copy of IntuitRead that others can reach."
        )
    try:
        expires_at = checked_end(payload.expires_at)
    except ShareError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from None
    token = await make_link(session, notebook_id, expires_at)
    response.headers["Cache-Control"] = "no-store"
    # After the "#", which browsers keep to themselves, so that it is in no server's log.
    return NotebookShareOut(
        available=True, expires_at=expires_at, link=f"{settings.web_url}/shared#{token}"
    )


@router.patch("", response_model=NotebookShareOut)
async def change_end(
    notebook_id: str, payload: NotebookShareIn, session: SessionDep
) -> NotebookShareOut:
    await load_notebook(session, notebook_id)
    share = await current_share(session, notebook_id)
    if share is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This link has ended. Make a new one.")
    try:
        share.expires_at = checked_end(payload.expires_at)
    except ShareError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from None
    await session.commit()
    return NotebookShareOut(available=True, expires_at=aware(share.expires_at))


@router.delete("", status_code=status.HTTP_204_NO_CONTENT)
async def turn_off(notebook_id: str, session: SessionDep) -> Response:
    await load_notebook(session, notebook_id)
    await session.execute(delete(NotebookShare).where(NotebookShare.notebook_id == notebook_id))
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
