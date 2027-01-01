"""The reader's own pictures in their notebooks. A notebook's document names them by their id
(node "image", ``attrs.imageId``)."""

from typing import Annotated

from fastapi import APIRouter, File, HTTPException, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy import select

from app.api.deps import SessionDep, StorageDep
from app.api.schemas import NotebookImageOut, OwnFigureOut, OwnFigureUpdate
from app.db.models import Folder, NotebookImage
from app.services.notebook_trash import discard_unused
from app.services.pictures import MEDIA_TYPES, picture_kind
from app.services.storage_room import check_room

router = APIRouter(tags=["notebooks"])

MAX_PICTURE = 10 * 1024 * 1024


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


@router.get("/own-figures", response_model=list[OwnFigureOut])
async def own_figures(session: SessionDep) -> list[NotebookImage]:
    """The pictures that the reader put among their figures, the last one first."""
    query = select(NotebookImage).where(NotebookImage.kept)
    query = query.order_by(NotebookImage.created_at.desc(), NotebookImage.id)
    return list(await session.scalars(query))


@router.put("/own-figures/{image_id}", response_model=OwnFigureOut)
async def keep_figure(
    image_id: str, payload: OwnFigureUpdate, session: SessionDep
) -> NotebookImage:
    """Put a picture among the reader's figures, or change what is said of it there."""
    image = await session.get(NotebookImage, image_id)
    if image is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "picture not found")
    if "folder_id" in payload.model_fields_set:
        if payload.folder_id and await session.get(Folder, payload.folder_id) is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "folder not found")
        image.folder_id = payload.folder_id
    if payload.caption is not None:
        image.caption = payload.caption.strip()
    image.kept = True
    await session.commit()
    return image


@router.delete("/own-figures/{image_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_figure(image_id: str, session: SessionDep, storage: StorageDep) -> None:
    """Notebooks that show it keep it; otherwise its file is deleted too."""
    image = await session.get(NotebookImage, image_id)
    if image is None or not image.kept:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "figure not found")
    image.kept = False
    await session.commit()
    await discard_unused(session, storage, {image_id})
