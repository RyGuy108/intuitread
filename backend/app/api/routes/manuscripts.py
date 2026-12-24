"""Drafts the reader is writing, checked claim by claim against the papers in their library."""

import asyncio
from collections import Counter
from collections.abc import Sequence
from pathlib import PurePath
from typing import Annotated

from fastapi import APIRouter, File, HTTPException, Request, Response, UploadFile, status
from sqlalchemy import select

from app.ai.base import AILimitError
from app.api.deps import ManuscriptsDep, SessionDep
from app.api.schemas import (
    MAX_DRAFT_CHARS,
    ManuscriptIn,
    ManuscriptOut,
    ManuscriptSummaryOut,
    ManuscriptText,
)
from app.db.models import Folder, ManuscriptCheck, Paper
from app.services.manuscript import UnreadableDraftError, draft_title, read_draft
from app.services.manuscript_check import CheckedClaim
from app.services.pdf_text import InvalidPdfError
from app.services.plans import allow_draft_check

router = APIRouter(tags=["drafts"])

INTERRUPTED = "The check was interrupted (the app restarted). Run it again."


async def _load(session: SessionDep, checker: ManuscriptsDep, check_id: str) -> ManuscriptCheck:
    check = await session.get(ManuscriptCheck, check_id)
    if check is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "draft not found")
    await _settle(session, checker, [check])
    return check


async def _settle(
    session: SessionDep, checker: ManuscriptsDep, checks: Sequence[ManuscriptCheck]
) -> None:
    """Marks those that nothing is working on any more."""
    for check in checks:
        if check.status == "running" and not checker.running(check.id):
            await session.refresh(check)  # it may have just finished
            if check.status == "running":
                check.status, check.error = "failed", INTERRUPTED
    await session.commit()


def _summary(check: ManuscriptCheck) -> ManuscriptSummaryOut:
    return ManuscriptSummaryOut(
        id=check.id,
        title=check.title,
        folder_id=check.folder_id,
        status=check.status,
        error=check.error,
        counts=Counter(claim["verdict"] for claim in check.claims),
        created_at=check.created_at,
    )


async def _out(
    session: SessionDep, checker: ManuscriptsDep, check: ManuscriptCheck
) -> ManuscriptOut:
    live = checker.live(check.id) if check.status == "running" else {}
    claims = [CheckedClaim.model_validate(c) for c in live.pop("claims", check.claims)]
    # A paper deleted since can't be opened any more; what was found in it still stands.
    known = set(await session.scalars(select(Paper.id)))
    for claim in claims:
        for work in claim.cites:
            work.paper_id = work.paper_id if work.paper_id in known else None
        for shown in claim.evidence:
            shown.paper_id = shown.paper_id if shown.paper_id in known else None
    return ManuscriptOut(
        **_summary(check).model_dump(), text=check.text, claims=claims, stats=check.stats | live
    )


@router.post("/manuscripts/read", response_model=ManuscriptText)
async def read_file(request: Request, file: Annotated[UploadFile, File()]) -> ManuscriptText:
    """The text of a Word, PDF, LaTeX, Markdown or text file. Nothing is saved."""
    limit = request.app.state.settings.max_pdf_bytes
    data = await file.read(limit + 1)
    if len(data) > limit:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "This file is too large.")
    name = PurePath(file.filename or "draft").name
    try:
        text = await asyncio.to_thread(read_draft, name, data)
    except (UnreadableDraftError, InvalidPdfError) as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"{error}.") from error
    if len(text) > MAX_DRAFT_CHARS:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"{name} is longer than the {MAX_DRAFT_CHARS:,} characters that can be checked at "
            "once. Paste one chapter or section at a time.",
        )
    return ManuscriptText(title=draft_title(text, PurePath(name).stem), text=text)


@router.get("/manuscripts", response_model=list[ManuscriptSummaryOut])
async def list_manuscripts(
    session: SessionDep, checker: ManuscriptsDep
) -> list[ManuscriptSummaryOut]:
    checks = await session.scalars(
        select(ManuscriptCheck).order_by(ManuscriptCheck.created_at.desc())
    )
    found = checks.all()
    await _settle(session, checker, found)
    return [_summary(check) for check in found]


@router.post("/manuscripts", response_model=ManuscriptOut, status_code=status.HTTP_202_ACCEPTED)
async def check_manuscript(
    payload: ManuscriptIn, request: Request, session: SessionDep, checker: ManuscriptsDep
) -> ManuscriptOut:
    """Start checking a draft. Read it again until ``status`` is no longer "running": its
    ``claims`` fill in meanwhile. Uses AI: one call for every 120 sentences, and one for every six
    claims."""
    try:
        await allow_draft_check(session, request.app.state.settings)
    except AILimitError as error:
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(error)) from error
    if payload.folder_id and await session.get(Folder, payload.folder_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "folder not found")
    check = ManuscriptCheck(
        title=payload.title or draft_title(payload.text),
        text=payload.text,
        folder_id=payload.folder_id,
        status="running",
        claims=[],
        stats={},
    )
    session.add(check)
    await session.commit()
    checker.start(check.id)
    return await _out(session, checker, check)


@router.get("/manuscripts/{manuscript_id}", response_model=ManuscriptOut)
async def get_manuscript(
    manuscript_id: str, session: SessionDep, checker: ManuscriptsDep
) -> ManuscriptOut:
    return await _out(session, checker, await _load(session, checker, manuscript_id))


@router.delete("/manuscripts/{manuscript_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_manuscript(
    manuscript_id: str, session: SessionDep, checker: ManuscriptsDep
) -> Response:
    check = await session.get(ManuscriptCheck, manuscript_id)
    if check is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "draft not found")
    checker.cancel(manuscript_id)
    await session.delete(check)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
