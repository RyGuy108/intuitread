"""Media: the reader's own figures, recordings and files, in the folders of their papers."""

import asyncio
from typing import Annotated

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import SessionDep, StorageDep
from app.api.routes.notebook_images import MAX_PICTURE
from app.api.schemas import MediaOut, MediaUpdate
from app.core.config import Settings
from app.db.models import Folder, NotebookImage
from app.services.media import BEGINNING, PLAYED, kind_of, name_of
from app.services.notebook_trash import discard_unused
from app.services.storage_room import check_room

router = APIRouter(tags=["media"])


async def _check_folder(session: AsyncSession, folder_id: str | None) -> None:
    if folder_id and await session.get(Folder, folder_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "folder not found")


@router.get("/media", response_model=list[MediaOut])
async def media(session: SessionDep) -> list[NotebookImage]:
    """The pictures and files that the reader keeps, the last one first."""
    query = select(NotebookImage).where(NotebookImage.kept)
    query = query.order_by(NotebookImage.created_at.desc(), NotebookImage.id)
    return list(await session.scalars(query))


@router.post("/media", response_model=MediaOut, status_code=status.HTTP_201_CREATED)
async def add_media(
    request: Request,
    session: SessionDep,
    storage: StorageDep,
    file: Annotated[UploadFile, File()],
    folder_id: Annotated[str | None, Form()] = None,
) -> NotebookImage:
    settings: Settings = request.app.state.settings
    name = name_of(file.filename)
    found = kind_of(name, await file.read(BEGINNING))
    if found is None:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"“{name or 'This file'}” can’t be added. Media takes pictures, videos, recordings "
            "and documents such as Word, PowerPoint and Excel files.",
        )
    kind, ending = found
    size = file.size or 0
    most = MAX_PICTURE if kind == "picture" else settings.max_media_bytes
    if size > most:
        raise HTTPException(
            status.HTTP_413_CONTENT_TOO_LARGE,
            f"“{name}” is larger than {most // 1024**2} MB, the most it can be.",
        )
    await _check_folder(session, folder_id)
    await check_room(session, storage, size, what="this file")
    key = await asyncio.to_thread(storage.save_from, file.file, ending)
    kept = NotebookImage(
        file_key=key, kind=kind, name=name, size=size, folder_id=folder_id, kept=True
    )
    session.add(kept)
    try:
        await session.commit()
    except Exception:
        storage.delete(key)
        raise
    return kept


@router.get("/media/{media_id}/file")
async def media_file(
    media_id: str, session: SessionDep, storage: StorageDep, download: bool = False
) -> FileResponse:
    kept = await session.get(NotebookImage, media_id)
    path = storage.path(kept.file_key) if kept else None
    if kept is None or path is None or not path.exists():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "file not found")
    played = PLAYED.get(path.suffix.removeprefix("."))
    return FileResponse(
        path,
        media_type=played or "application/octet-stream",
        filename=kept.name or f"{kept.kind}{path.suffix}",
        content_disposition_type="inline" if played and not download else "attachment",
        headers={
            # It never changes, but someone else may sign in to the browser.
            "Cache-Control": "private, max-age=604800, immutable",
            "Vary": "Cookie",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
        },
    )


@router.put("/media/{media_id}", response_model=MediaOut)
async def keep_media(media_id: str, payload: MediaUpdate, session: SessionDep) -> NotebookImage:
    """Put a notebook's picture under Media, or change what is said of a file there."""
    kept = await session.get(NotebookImage, media_id)
    if kept is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "file not found")
    if "folder_id" in payload.model_fields_set:
        await _check_folder(session, payload.folder_id)
        kept.folder_id = payload.folder_id
    if payload.caption is not None:
        kept.caption = payload.caption.strip()
    kept.kept = True
    await session.commit()
    return kept


@router.delete("/media/{media_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_media(media_id: str, session: SessionDep, storage: StorageDep) -> None:
    """Notebooks that show a picture keep it; otherwise its file is deleted too."""
    kept = await session.get(NotebookImage, media_id)
    if kept is None or not kept.kept:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "file not found")
    kept.kept = False
    await session.commit()
    await discard_unused(session, storage, {media_id})
