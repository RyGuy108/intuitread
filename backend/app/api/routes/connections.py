"""Connecting Obsidian and Notion, which then keep the reader's notes (app.services.notes_sync)."""

from collections.abc import AsyncIterator
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, HTTPException, Request, status
from pydantic import BaseModel, ConfigDict, Field, SecretStr, StringConstraints

from app.api.security import READ_METHODS
from app.services.folder_export import NotesApp
from app.services.notes_sync import ConnectionProblem, ConnectionState, NotesSync

router = APIRouter(prefix="/connections", tags=["connections"])

NOT_CONNECTED = "it is not connected"


class VaultOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    name: str
    path: str


class ConnectionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    app: NotesApp
    available: bool
    connected: bool
    name: str
    url: str | None
    notes: int
    # Changes that stayed out because the reader had changed the same part there.
    left: int
    # Notes that the reader deleted there.
    gone: int
    problem: str | None
    synced_at: datetime | None
    syncing: bool
    vaults: list[VaultOut]
    any_folder: bool


class ObsidianIn(BaseModel):
    vault: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]


class NotionIn(BaseModel):
    token: Annotated[SecretStr, Field(min_length=8, max_length=500)]


def _sync(request: Request) -> NotesSync:
    sync: NotesSync = request.app.state.notes_sync
    return sync


async def note_changes(request: Request) -> AsyncIterator[None]:
    """For every request that changes something in a library, once it has: one that takes long would
    otherwise be looked at before anything is saved."""
    try:
        yield
    finally:
        if request.method not in READ_METHODS:
            _sync(request).changed()


@router.get("", response_model=list[ConnectionOut])
async def connections(request: Request) -> list[ConnectionState]:
    return await _sync(request).states()


@router.put("/obsidian", response_model=list[ConnectionOut])
async def connect_obsidian(payload: ObsidianIn, request: Request) -> list[ConnectionState]:
    try:
        await _sync(request).connect_obsidian(payload.vault)
    except ConnectionProblem as problem:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(problem)) from problem
    return await _sync(request).states()


@router.put("/notion", response_model=list[ConnectionOut])
async def connect_notion(payload: NotionIn, request: Request) -> list[ConnectionState]:
    try:
        await _sync(request).connect_notion(payload.token.get_secret_value())
    except ConnectionProblem as problem:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(problem)) from problem
    return await _sync(request).states()


@router.post("/sync", response_model=list[ConnectionOut])
async def sync_now(request: Request) -> list[ConnectionState]:
    """Without waiting for it: `syncing` tells when it is done."""
    _sync(request).start_all()
    return await _sync(request).states()


@router.post("/{app}/bring-back", response_model=list[ConnectionOut])
async def bring_back(app: NotesApp, request: Request) -> list[ConnectionState]:
    if not await _sync(request).bring_back(app):
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_CONNECTED)
    return await _sync(request).states()


@router.delete("/{app}", response_model=list[ConnectionOut])
async def disconnect(app: NotesApp, request: Request) -> list[ConnectionState]:
    if not await _sync(request).disconnect(app):
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_CONNECTED)
    return await _sync(request).states()
