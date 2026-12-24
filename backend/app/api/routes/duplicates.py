"""Papers the library has more than once, and merging the copies into one."""

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import select

from app.api.deps import (
    ComparisonDep,
    ConceptDep,
    DetailsDep,
    MemoryDep,
    PrepDep,
    PrereqDep,
    SessionDep,
    StorageDep,
    SummaryDep,
)
from app.api.routes.ai import _write_memory
from app.api.schemas import DuplicateCopyOut, DuplicateGroupOut, MergeIn, PaperOut, PaperSummaryOut
from app.db.models import Paper
from app.services.merge_papers import find_copies, merge_into, merged_memory_notes

router = APIRouter(tags=["library"])


@router.get("/duplicates", response_model=list[DuplicateGroupOut])
async def list_duplicates(session: SessionDep) -> list[DuplicateGroupOut]:
    """Groups of papers that are one paper: the same arXiv ID, DOI or title. The first copy in
    each has the most of the reader's work in it."""
    return [
        DuplicateGroupOut(
            copies=[
                DuplicateCopyOut(
                    paper=PaperSummaryOut.model_validate(copy.paper),
                    highlights=copy.highlights,
                    margin_notes=copy.margin_notes,
                    messages=copy.messages,
                    has_summary=bool(copy.paper.summary.strip()),
                )
                for copy in group
            ]
        )
        for group in await find_copies(session)
    ]


@router.post("/duplicates/merge", response_model=PaperOut)
async def merge_duplicates(
    payload: MergeIn,
    session: SessionDep,
    storage: StorageDep,
    memory: MemoryDep,
    details: DetailsDep,
    prep: PrepDep,
    prereqs: PrereqDep,
    summaries: SummaryDep,
    comparisons: ComparisonDep,
    concepts: ConceptDep,
) -> Paper:
    """Move the notes, highlights, chat and progress of ``merge_ids`` onto ``keep_id``, then
    delete those copies and their PDFs. This cannot be undone. Only copies that
    ``GET /duplicates`` lists together can be merged."""
    gone = set(payload.merge_ids)
    group = next(
        (
            ids
            for copies in await find_copies(session)
            if payload.keep_id in (ids := {copy.paper.id for copy in copies})
        ),
        set(),
    )
    if payload.keep_id in gone or not gone <= group:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "these are not copies of the same paper"
        )
    papers = {
        p.id: p
        for p in await session.scalars(select(Paper).where(Paper.id.in_({payload.keep_id, *gone})))
    }
    kept = papers[payload.keep_id]
    others = [papers[paper_id] for paper_id in dict.fromkeys(payload.merge_ids)]
    keys = [(paper.id, paper.pdf_key) for paper in others]
    notes = merged_memory_notes(memory, kept, others)
    await merge_into(session, kept, others, prereqs=prereqs, summaries=summaries)
    await session.commit()
    await session.refresh(kept)
    await _write_memory(session, memory, kept.id, notes=notes)
    for paper_id, key in keys:
        storage.delete(key)
        memory.delete(paper_id)
        details.forget(paper_id)
        prep.forget(paper_id)
        prereqs.delete(paper_id)
        summaries.delete(paper_id)
        comparisons.delete(paper_id)
        concepts.delete(paper_id)
    return kept
