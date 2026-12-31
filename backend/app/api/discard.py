from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.datastructures import State

from app.db.models import LiteratureReview, ManuscriptCheck, NotebookImage, Paper, User
from app.services.chat_memory import library_memory_id
from app.services.plans import remember_use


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


async def discard_account(state: State, session: AsyncSession, user: User) -> None:
    """Delete someone's account and everything of theirs. The viewer has to be them. Commits."""
    user_id = user.id
    for review_id in await session.scalars(select(LiteratureReview.id)):
        state.reviews.cancel(review_id)
    for check_id in await session.scalars(select(ManuscriptCheck.id)):
        state.manuscripts.cancel(check_id)
    for paper in (await session.scalars(select(Paper))).all():
        await discard_paper(state, session, paper)
    pictures = list(await session.scalars(select(NotebookImage.file_key)))
    await remember_use(session, user)
    # The database deletes the rest of what is theirs with them.
    await session.execute(delete(User).where(User.id == user_id))
    await session.commit()
    for key in pictures:
        state.storage.delete(key)
    state.memory.delete(library_memory_id(user_id))
    await state.deleted.forget(user_id)
