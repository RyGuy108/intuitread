from sqlalchemy.ext.asyncio import AsyncSession
from starlette.datastructures import State

from app.db.models import Paper


async def discard_paper(state: State, session: AsyncSession, paper: Paper) -> None:
    """Delete a paper with its PDF and everything saved about it. Commits."""
    paper_id, key = paper.id, paper.pdf_key
    await session.delete(paper)
    await session.commit()
    state.storage.delete(key)
    state.memory.delete(paper_id)
    state.details.forget(paper_id)
    state.prep.forget(paper_id)
    state.prereqs.delete(paper_id)
    state.summaries.delete(paper_id)
    state.comparisons.delete(paper_id)
    state.concepts.delete(paper_id)
