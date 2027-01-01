"""One notebook, for someone who has the link to it. These are the only routes that take a link, and
they take nothing else: a visitor who is signed in is a visitor here too.

The token comes in a header, so that no address, and with it no log, has it."""

from dataclasses import dataclass
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response, status
from fastapi.responses import FileResponse

from app.api.deps import SessionDep, StorageDep
from app.api.routes.accounts import visitor
from app.api.routes.notebook_images import get_image
from app.api.schemas import SharedCommentIn, SharedCommentOut, SharedNotebookOut
from app.core.viewer import set_viewer
from app.db.models import Notebook, NotebookComment
from app.services.accounts import TooManyTriesError
from app.services.notebook_comments import CommentError, add_comment, comments_on, for_visitors
from app.services.notebook_sharing import (
    VisitorLimits,
    cited_works,
    find_share,
    site_of,
    title_of,
    visitors_copy,
)
from app.services.notebooks import own_pictures

router = APIRouter(prefix="/shared-notebook", tags=["shared notebook"])

ENDED = "This link doesn’t work. It may have ended or been turned off. Ask for a new one."


@dataclass(frozen=True)
class Shared:
    notebook: Notebook
    expires_at: datetime


def _limits(request: Request) -> VisitorLimits:
    limits: VisitorLimits = request.app.state.visitor_limits
    return limits


async def open_link(
    request: Request,
    response: Response,
    session: SessionDep,
    token: Annotated[str, Header(alias="X-Share-Token", max_length=100)] = "",
) -> Shared:
    """The notebook that the link is to. Every way in which it can fail looks the same."""
    response.headers["Cache-Control"] = "no-store"
    wrong, network = _limits(request).wrong_links, visitor(request)
    try:
        wrong.check(network)
        hosted = request.app.state.settings.in_production
        found = await find_share(session, token) if token and hosted else None
        if found:
            owner, notebook_id, expires_at = found
            # For the rest of this request, which is answered by the routes below alone.
            set_viewer(owner)
            notebook = await session.get(Notebook, notebook_id)
            if notebook:
                return Shared(notebook, expires_at)
        wrong.count(network)
    except TooManyTriesError as error:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, str(error)) from None
    raise HTTPException(status.HTTP_404_NOT_FOUND, ENDED)


SharedDep = Annotated[Shared, Depends(open_link)]


@router.get("", response_model=SharedNotebookOut)
async def read(shared: SharedDep, request: Request, session: SessionDep) -> SharedNotebookOut:
    notebook = shared.notebook
    content, names = visitors_copy(notebook.content, site_of(request.app.state.settings.web_url))
    return SharedNotebookOut(
        title=title_of(notebook),
        numbered=notebook.numbered,
        content=content,
        works=await cited_works(session, names),
        comments=[
            SharedCommentOut.model_validate(each)
            for each in for_visitors(await comments_on(session, notebook.id))
        ],
        expires_at=shared.expires_at,
    )


@router.get("/pictures/{image_id}")
async def picture(
    image_id: str, shared: SharedDep, session: SessionDep, storage: StorageDep
) -> FileResponse:
    """A picture of the writer's own, if it stands in this notebook."""
    if image_id not in own_pictures(shared.notebook.content):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "picture not found")
    answer = await get_image(image_id, session, storage)
    # Not kept by the browser once the link has ended.
    answer.headers["Cache-Control"] = "no-store"
    return answer


@router.post("/comments", response_model=SharedCommentOut, status_code=status.HTTP_201_CREATED)
async def write_comment(
    payload: SharedCommentIn, shared: SharedDep, request: Request, session: SessionDep
) -> NotebookComment:
    limits = _limits(request)
    try:
        limits.on_notebook.check(shared.notebook.id)
        limits.by_network.count(visitor(request))
        limits.on_notebook.count(shared.notebook.id)
        return await add_comment(session, shared.notebook.id, payload, author=payload.name)
    except TooManyTriesError as error:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, str(error)) from None
    except CommentError as error:
        raise HTTPException(status.HTTP_409_CONFLICT, str(error)) from None
