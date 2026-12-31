"""The reader's own pictures in their notebooks. A notebook's document names them by their id
(node "image", ``attrs.imageId``)."""

from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, File, HTTPException, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy import Text, cast, exists, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import SessionDep, StorageDep
from app.api.schemas import NotebookImageOut
from app.db.models import Notebook, NotebookImage
from app.services.pictures import MEDIA_TYPES, picture_kind
from app.services.storage import PdfStorage
from app.services.storage_room import check_room

router = APIRouter(tags=["notebooks"])

MAX_PICTURE = 10 * 1024 * 1024
# How long a picture that no notebook shows is kept, so that taking it out can be undone.
UNUSED_FOR = timedelta(days=30)


@router.post(
    "/notebook-images", response_model=NotebookImageOut, status_code=status.HTTP_201_CREATED
)
async def add_image(
    session: SessionDep, storage: StorageDep, file: Annotated[UploadFile, File()]
) -> NotebookImage:
    data = await file.read(MAX_PICTURE + 1)
    if len(data) > MAX_PICTURE:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "This picture is larger than 10 MB.")
    kind = picture_kind(data)
    if kind is None:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Only PNG, JPEG, GIF and WebP pictures can be added.",
        )
    await check_room(session, storage, len(data), what="this picture")
    image = NotebookImage(file_key=storage.save(data, kind))
    session.add(image)
    try:
        await session.commit()
    except Exception:
        storage.delete(image.file_key)
        raise
    return image


@router.get("/notebook-images/{image_id}")
async def get_image(image_id: str, session: SessionDep, storage: StorageDep) -> FileResponse:
    image = await session.get(NotebookImage, image_id)
    path = storage.path(image.file_key) if image else None
    if path is None or not path.exists():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "picture not found")
    return FileResponse(
        path,
        media_type=MEDIA_TYPES[path.suffix.removeprefix(".")],
        headers={
            # A picture never changes, but someone else may sign in to the browser.
            "Cache-Control": "private, max-age=604800, immutable",
            "Vary": "Cookie",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
        },
    )


async def discard_unused(session: AsyncSession, storage: PdfStorage, shown: set[str]) -> None:
    """Delete the pictures that no notebook has any more: those of a notebook that was just
    deleted (``shown``), and those taken out of one long ago. Commits."""
    in_a_notebook = exists().where(cast(Notebook.content, Text).contains(NotebookImage.id))
    query = select(NotebookImage).where(
        or_(
            NotebookImage.id.in_(shown),
            NotebookImage.created_at < datetime.now(UTC) - UNUSED_FOR,
        ),
        ~in_a_notebook,
    )
    unused = list((await session.scalars(query)).all())
    keys = [image.file_key for image in unused]
    for image in unused:
        await session.delete(image)
    await session.commit()
    for key in keys:
        storage.delete(key)
