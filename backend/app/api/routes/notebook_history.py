"""The earlier versions of a notebook, and the notebooks in the trash."""

from datetime import UTC, datetime

from fastapi import APIRouter, HTTPException, Response, status
from sqlalchemy import select, update

from app.api.deps import SessionDep, StorageDep
from app.api.routes.notebooks import check_notebook_room, load_notebook
from app.api.schemas import (
    NotebookOut,
    NotebookSummaryOut,
    NotebookVersionContentOut,
    NotebookVersionName,
    NotebookVersionOut,
    TrashedNotebookOut,
)
from app.db.models import Notebook, NotebookVersion
from app.services.notebook_trash import KEPT_FOR, delete_for_good, trashed
from app.services.notebook_versions import aware, keep_version
from app.services.notebooks import excerpt_of, plain_text

router = APIRouter(tags=["notebooks"])


@router.get("/notebooks/{notebook_id}/versions", response_model=list[NotebookVersionOut])
async def list_versions(notebook_id: str, session: SessionDep) -> list[NotebookVersionOut]:
    """The last one first. The writing as it is now is not one of them."""
    await load_notebook(session, notebook_id)
    columns = [getattr(NotebookVersion, name) for name in NotebookVersionOut.model_fields]
    rows = await session.execute(
        select(*columns)
        .where(NotebookVersion.notebook_id == notebook_id)
        .order_by(NotebookVersion.written_at.desc(), NotebookVersion.revision.desc())
    )
    return [NotebookVersionOut.model_validate(row) for row in rows]


@router.post(
    "/notebooks/{notebook_id}/versions",
    response_model=NotebookVersionOut,
    status_code=status.HTTP_201_CREATED,
)
async def name_this_version(
    notebook_id: str, payload: NotebookVersionName, session: SessionDep
) -> NotebookVersion:
    """Keep the writing as it is now, under a name."""
    if not payload.name:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Give the version a name.")
    version = await keep_version(session, await load_notebook(session, notebook_id), payload.name)
    assert version is not None  # with a name, one is always kept
    await session.commit()
    return version


@router.get(
    "/notebooks/{notebook_id}/versions/{version_id}", response_model=NotebookVersionContentOut
)
async def get_version(notebook_id: str, version_id: str, session: SessionDep) -> NotebookVersion:
    return await _version(session, notebook_id, version_id)


@router.patch("/notebooks/{notebook_id}/versions/{version_id}", response_model=NotebookVersionOut)
async def rename_version(
    notebook_id: str, version_id: str, payload: NotebookVersionName, session: SessionDep
) -> NotebookVersion:
    version = await _version(session, notebook_id, version_id)
    version.name = payload.name
    await session.commit()
    return version


@router.post("/notebooks/{notebook_id}/versions/{version_id}/restore", response_model=NotebookOut)
async def restore_version(
    notebook_id: str, version_id: str, revision: int, session: SessionDep
) -> Notebook:
    """Put the writing back as it was. What is there now becomes a version first. ``revision`` is
    of the writing that the reader saw: changed elsewhere since, nothing is done (409)."""
    version = await _version(session, notebook_id, version_id)
    await keep_version(session, await load_notebook(session, notebook_id))
    # Thinning never takes this one: it was read above, and is only copied from here on.
    restored = await session.scalar(
        update(Notebook)
        .where(Notebook.id == notebook_id, Notebook.revision == revision)
        .values(
            content=version.content,
            excerpt=excerpt_of(plain_text(version.content)),
            words=version.words,
            revision=revision + 1,
            updated_at=datetime.now(UTC),
        )
        .returning(Notebook.id)
        .execution_options(synchronize_session=False)
    )
    if restored is None:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "This notebook was changed in another window."
        )
    await session.commit()
    return await load_notebook(session, notebook_id)


@router.get("/notebook-trash", response_model=list[TrashedNotebookOut])
async def list_trash(session: SessionDep) -> list[TrashedNotebookOut]:
    """The last one deleted first."""
    return [
        TrashedNotebookOut(
            **NotebookSummaryOut.model_validate(each).model_dump(),
            deleted_at=each.deleted_at,
            ends_at=aware(each.deleted_at) + KEPT_FOR,
        )
        for each in await trashed(session)
        if each.deleted_at
    ]


@router.post("/notebook-trash/{notebook_id}/recover", response_model=NotebookSummaryOut)
async def recover(notebook_id: str, session: SessionDep) -> Notebook:
    """Back to where it was. Its folder may be gone since; then it is in none."""
    notebook = await _in_trash(session, notebook_id)
    await check_notebook_room(session)
    notebook.deleted_at = None
    await session.commit()
    return notebook


@router.delete("/notebook-trash/{notebook_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_now(notebook_id: str, session: SessionDep, storage: StorageDep) -> Response:
    await delete_for_good(session, storage, [await _in_trash(session, notebook_id)])
    return Response(status_code=status.HTTP_204_NO_CONTENT)


async def _in_trash(session: SessionDep, notebook_id: str) -> Notebook:
    found = await trashed(session, notebook_id)
    if not found:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "notebook not found")
    return found[0]


async def _version(session: SessionDep, notebook_id: str, version_id: str) -> NotebookVersion:
    await load_notebook(session, notebook_id)
    version = await session.get(NotebookVersion, version_id)
    if version is None or version.notebook_id != notebook_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "version not found")
    return version
