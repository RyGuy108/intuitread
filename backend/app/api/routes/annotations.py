from typing import Any

from fastapi import APIRouter, HTTPException, Response, status
from sqlalchemy import select

from app.api.deps import SessionDep, load_paper
from app.api.schemas import (
    HighlightCreate,
    HighlightOut,
    HighlightUpdate,
    MarginNoteCreate,
    MarginNoteOut,
    MarginNoteUpdate,
    NoteTags,
)
from app.core.viewer import viewer_id
from app.db.models import Highlight, MarginNote, User

router = APIRouter(tags=["annotations"])


@router.get("/note-tags", response_model=NoteTags)
async def list_note_tags(session: SessionDep) -> NoteTags:
    return NoteTags(tags=(await session.get_one(User, viewer_id())).note_tags)


@router.put("/note-tags", response_model=NoteTags)
async def set_note_tags(payload: NoteTags, session: SessionDep) -> NoteTags:
    """Only what is offered: the notes keep the tags they have."""
    user = await session.get_one(User, viewer_id())
    user.note_tags = payload.tags
    await session.commit()
    return payload


@router.get("/papers/{paper_id}/highlights", response_model=list[HighlightOut])
async def list_highlights(paper_id: str, session: SessionDep) -> list[Highlight]:
    await load_paper(session, paper_id)
    query = (
        select(Highlight)
        .where(Highlight.paper_id == paper_id)
        .order_by(Highlight.page_number, Highlight.created_at)
    )
    return list((await session.scalars(query)).all())


@router.post(
    "/papers/{paper_id}/highlights",
    response_model=HighlightOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_highlight(
    paper_id: str, payload: HighlightCreate, session: SessionDep
) -> Highlight:
    paper = await load_paper(session, paper_id)
    _check_page(payload.page_number, paper.page_count)
    rects: list[dict[str, Any]] = [rect.model_dump() for rect in payload.rects]
    highlight = Highlight(
        paper_id=paper_id,
        page_number=payload.page_number,
        rects=rects,
        quote=payload.quote,
        note=payload.note,
        color=payload.color,
        tags=payload.tags,
    )
    session.add(highlight)
    await session.commit()
    return highlight


@router.patch("/highlights/{highlight_id}", response_model=HighlightOut)
async def update_highlight(
    highlight_id: str, payload: HighlightUpdate, session: SessionDep
) -> Highlight:
    highlight = await session.get(Highlight, highlight_id)
    if highlight is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "highlight not found")
    if payload.note is not None:
        highlight.note = payload.note
    if payload.color is not None:
        highlight.color = payload.color
    if payload.tags is not None:
        highlight.tags = payload.tags
    await session.commit()
    await session.refresh(highlight)
    return highlight


@router.delete("/highlights/{highlight_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_highlight(highlight_id: str, session: SessionDep) -> Response:
    highlight = await session.get(Highlight, highlight_id)
    if highlight is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "highlight not found")
    await session.delete(highlight)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/papers/{paper_id}/margin-notes", response_model=list[MarginNoteOut])
async def list_margin_notes(paper_id: str, session: SessionDep) -> list[MarginNote]:
    await load_paper(session, paper_id)
    query = (
        select(MarginNote)
        .where(MarginNote.paper_id == paper_id)
        .order_by(MarginNote.page_number, MarginNote.y)
    )
    return list((await session.scalars(query)).all())


@router.post(
    "/papers/{paper_id}/margin-notes",
    response_model=MarginNoteOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_margin_note(
    paper_id: str, payload: MarginNoteCreate, session: SessionDep
) -> MarginNote:
    paper = await load_paper(session, paper_id)
    _check_page(payload.page_number, paper.page_count)
    note = MarginNote(
        paper_id=paper_id,
        page_number=payload.page_number,
        y=payload.y,
        text=payload.text,
        tags=payload.tags,
    )
    session.add(note)
    await session.commit()
    return note


@router.patch("/margin-notes/{note_id}", response_model=MarginNoteOut)
async def update_margin_note(
    note_id: str, payload: MarginNoteUpdate, session: SessionDep
) -> MarginNote:
    note = await session.get(MarginNote, note_id)
    if note is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "margin note not found")
    if payload.text is not None:
        note.text = payload.text
    if payload.y is not None:
        note.y = payload.y
    if payload.tags is not None:
        note.tags = payload.tags
    await session.commit()
    await session.refresh(note)
    return note


@router.delete("/margin-notes/{note_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_margin_note(note_id: str, session: SessionDep) -> Response:
    note = await session.get(MarginNote, note_id)
    if note is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "margin note not found")
    await session.delete(note)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _check_page(page_number: int, page_count: int) -> None:
    if page_number > page_count:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "page is past the end")
