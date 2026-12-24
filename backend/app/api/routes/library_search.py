from typing import Annotated

from fastapi import APIRouter, Query
from sqlalchemy import select

from app.api.deps import SessionDep
from app.api.routes.library import descendants
from app.api.schemas import (
    LibrarySearchOut,
    PaperPassagesOut,
    PassageOut,
    PassagePart,
    ReadingStatus,
)
from app.db.models import Folder
from app.domain.search_text import parse_search
from app.services.library_search import Passage, Scope, search_library

router = APIRouter(tags=["library"])


@router.get("/search", response_model=LibrarySearchOut)
async def search_inside_papers(
    session: SessionDep,
    q: Annotated[str, Query(max_length=200)],
    folder_id: str | None = None,
    unfiled: bool = False,
    status: ReadingStatus | None = None,
    paper_id: str | None = None,
) -> LibrarySearchOut:
    """Passages of the papers, and of the reader's notes on them, that have every word of ``q``.
    Words in double quotes are looked for as a phrase. A folder includes the folders inside it.
    With ``paper_id``, all the passages of that paper rather than the first few. Uses no AI."""
    folder_ids = None
    if folder_id:
        folders = list((await session.scalars(select(Folder))).all())
        folder_ids = [folder_id, *descendants(folders, folder_id)]
    scope = Scope(folder_ids, unfiled, status, paper_id)
    hits = await search_library(session, parse_search(q), scope)
    return LibrarySearchOut(
        papers=[
            PaperPassagesOut(
                paper_id=paper.paper_id,
                passages=[_passage_out(p) for p in paper.passages],
                total=paper.total,
            )
            for paper in hits.papers
        ],
        total_papers=hits.total_papers,
        without_text=hits.without_text,
    )


def _passage_out(passage: Passage) -> PassageOut:
    return PassageOut(
        kind=passage.kind,
        page_number=passage.page_number,
        parts=[PassagePart(text=text, hit=hit) for text, hit in passage.parts],
        meaning=passage.meaning,
        quote=passage.quote,
        cut_start=passage.cut_start,
        cut_end=passage.cut_end,
    )
