"""What to read: prerequisites for one paper, and a chat that sees the whole library.

Every paper the AI recommends goes through app.services.paper_check before the reader sees it,
so only papers with a real record (arXiv, OpenAlex or Semantic Scholar) are offered.
"""

from fastapi import APIRouter

from app.api.deps import (
    PrepDep,
    PrereqDep,
    SessionDep,
    load_paper,
)
from app.api.routes.ai import require_text, write_for_reader
from app.api.schemas import PrereqIn
from app.services.paper_check import mark_owned
from app.services.paper_extras import GUIDE, library_entries
from app.services.prerequisites import Prerequisites

router = APIRouter(tags=["discover"])

# Prerequisites ------------------------------------------------------------------------------


@router.get("/papers/{paper_id}/prerequisites", response_model=Prerequisites | None)
async def get_prerequisites(
    paper_id: str,
    session: SessionDep,
    prereqs: PrereqDep,
    prep: PrepDep,
    wait: bool = False,
) -> Prerequisites | None:
    """The saved prerequisites, or null before they are first worked out. With ``wait``, a guide
    being written now is waited for."""
    await load_paper(session, paper_id)
    if wait and prereqs.read(paper_id) is None:
        await session.commit()  # hold no database connection while waiting
        await prep.await_extra(paper_id, GUIDE)
    found = prereqs.read(paper_id)
    if found is None:
        return None
    papers = mark_owned(found.papers, await library_entries(session))
    return found.model_copy(update={"papers": papers})


@router.post("/papers/{paper_id}/prerequisites", response_model=Prerequisites)
async def find_prerequisites(
    paper_id: str,
    payload: PrereqIn,
    session: SessionDep,
    prereqs: PrereqDep,
    prep: PrepDep,
) -> Prerequisites | None:
    """Work out what to know and read before this paper (one AI call), and save it."""
    await require_text(session, paper_id, "given a guide")
    await write_for_reader(prep, paper_id, GUIDE, payload.level, payload.deeper)
    return prereqs.read(paper_id)


# Library chat -------------------------------------------------------------------------------
