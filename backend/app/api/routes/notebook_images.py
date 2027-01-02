"""The reader's own pictures in their notebooks. A notebook's document names them by their id
(node "image", ``attrs.imageId``)."""

from typing import Annotated

from fastapi import APIRouter, File, HTTPException, UploadFile, status
from fastapi.responses import FileResponse

from app.api.deps import SessionDep, StorageDep
from app.api.schemas import NotebookImageOut
from app.db.models import NotebookImage
from app.services.media import name_of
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
    image = NotebookImage(
        file_key=storage.save(data, kind), name=name_of(file.filename), size=len(data)
    )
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
    path = storage.path(image.file_key) if image and image.kind == "picture" else None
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
