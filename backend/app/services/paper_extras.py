"""The Guide ("Before you read") and the structured summary, written when the reader asks for them
(see app.services.paper_prep) and saved.
"""

from collections.abc import Callable, Sequence

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.ai.base import (
    Explainer,
    Level,
    PaperContext,
    PrereqDraft,
    PrereqRequest,
    ResearchTopic,
    SummaryRequest,
    SummarySection,
)
from app.db.models import Paper
from app.services.duplicates import research_of
from app.services.paper_check import LibraryEntry, PaperChecker, mark_owned
from app.services.paper_prep import StepWatcher, WriteStep
from app.services.prerequisites import PrereqStore, Prerequisites
from app.services.structured_summary import SummaryStore, cite_points

GUIDE = "guide"
SUMMARY = "summary"


async def library_entries(
    session: AsyncSession, folder_id: str | None = None
) -> list[LibraryEntry]:
    """The papers of the library or, for a folder, those a paper added there would be a duplicate
    of: its workspace's, and those in no folder."""
    query = select(Paper.id, Paper.title, Paper.doi, Paper.arxiv_id, Paper.authors, Paper.year)
    if near := await research_of(session, folder_id):
        query = query.where(or_(Paper.folder_id.in_(near), Paper.folder_id.is_(None)))
    rows = await session.execute(query)
    return [LibraryEntry(r.id, r.title, r.doi, r.arxiv_id, r.authors or (), r.year) for r in rows]


class GuideExtra:
    name = GUIDE

    def __init__(
        self,
        explainer: Explainer,
        checker: PaperChecker,
        store: PrereqStore,
        sessions: async_sessionmaker[AsyncSession],
        prefetch: Callable[[Sequence[str]], None],
    ) -> None:
        self._explainer = explainer
        self._checker = checker
        self._store = store
        self._sessions = sessions
        # Downloads the recommended papers ahead of time, so Add takes a moment.
        self._prefetch = prefetch

    async def write(
        self,
        context: PaperContext,
        level: Level,
        deeper: bool,
        on_step: StepWatcher,
        topic: ResearchTopic | None = None,
    ) -> None:
        request = PrereqRequest(
            level, deeper, on_start=lambda: on_step(WriteStep.WRITING), topic=topic
        )
        draft = await self._explainer.prerequisites(context, request)
        on_step(WriteStep.CHECKING)
        await self.save(context, level, draft, topic)

    async def save(
        self,
        context: PaperContext,
        level: Level,
        draft: PrereqDraft,
        topic: ResearchTopic | None = None,
        *,
        by_assistant: bool = False,
    ) -> Prerequisites:
        """Keep a Guide with the papers it recommends that really exist, and the places for the
        reader's topic that are really in the paper."""
        paper_id = context.paper_id
        places = [p for p in draft.points if p.section is SummarySection.TOPIC]
        async with self._sessions() as session:
            entries = await library_entries(session)
        library = [e for e in entries if e.paper_id != paper_id]
        checked = await self._checker.check(draft.papers, library)
        # A paper is never its own prerequisite.
        itself = [e for e in entries if e.paper_id == paper_id]
        papers = [p for p in checked.papers if not mark_owned([p], itself)[0].library_paper_id]
        found = Prerequisites(
            level=level,
            overview=draft.overview,
            concepts=draft.concepts,
            papers=papers,
            topic=topic,
            topic_points=cite_points(list(context.pages), places, level, topic).points,
            not_found=checked.not_found,
            unchecked=checked.unchecked,
            first_draft=draft.first_draft,
            by_assistant=by_assistant,
        )
        self._store.write(paper_id, found)
        self._prefetch([p.link for p in papers if p.link and not p.library_paper_id])
        return found


class SummaryExtra:
    name = SUMMARY

    def __init__(self, explainer: Explainer, store: SummaryStore) -> None:
        self._explainer = explainer
        self._store = store

    async def write(
        self,
        context: PaperContext,
        level: Level,
        deeper: bool,
        on_step: StepWatcher,
        topic: ResearchTopic | None = None,
    ) -> None:
        request = SummaryRequest(
            level, deeper, on_start=lambda: on_step(WriteStep.WRITING), topic=topic
        )
        draft = await self._explainer.structured_summary(context, request)
        on_step(WriteStep.CHECKING)
        summary = cite_points(list(context.pages), draft.points, level, topic)
        summary.terms = draft.terms
        summary.first_draft = draft.first_draft
        self._store.write(context.paper_id, summary)
