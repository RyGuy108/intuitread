"""Literature reviews that a team screens together, and reading maps it follows.

Sharing a review copies it. The team's copy holds what was found and rated, and each member's own
keep or skip; the review of whoever shared it stays theirs alone. A team's reading map lists papers
of its folder, and each member's progress is that of their own copies, which only they see.
"""

from collections import Counter, defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.viewer import viewer_id
from app.db.models import (
    LiteratureReview,
    RatedPaper,
    ReviewPaper,
    SearchRecord,
    TeamCall,
    TeamFolder,
    TeamMap,
    TeamMember,
    TeamReview,
    TeamReviewPaper,
)
from app.services import teams
from app.services.literature_review import RELATED

KEEP, SKIP = "keep", "skip"
Verdict = Literal["keep", "skip", "split"]
# {paper id: {user id: "keep" or "skip"}}
Calls = Mapping[str, Mapping[str, str]]


def _copied(source: object, kind: type) -> dict[str, Any]:
    return {name: getattr(source, name) for name in kind.__annotations__}


async def share_review(
    session: AsyncSession, folder: TeamFolder, review: LiteratureReview
) -> TeamReview:
    """The viewer's own calls go along, under their name. Commits."""
    shared = TeamReview(
        **_copied(review, SearchRecord),
        folder_id=folder.id,
        source_id=review.id,
        shared_by=viewer_id(),
        searched_at=review.created_at,
    )
    session.add(shared)
    await session.flush()
    papers = await session.scalars(select(ReviewPaper).where(ReviewPaper.review_id == review.id))
    for paper in papers.all():
        copy = TeamReviewPaper(**_copied(paper, RatedPaper), review_id=shared.id, assigned=[])
        session.add(copy)
        if paper.decision:
            await session.flush()
            session.add(TeamCall(paper_id=copy.id, user_id=viewer_id(), decision=paper.decision))
    await session.commit()
    return shared


@dataclass(frozen=True)
class FoundReview:
    review: TeamReview
    folder: TeamFolder
    member: TeamMember


async def find_review(session: AsyncSession, review_id: str) -> FoundReview | None:
    review = await session.get(TeamReview, review_id)
    found = await teams.find_folder(session, review.folder_id) if review else None
    return FoundReview(review, *found) if review and found else None


async def review_papers(session: AsyncSession, review_ids: Sequence[str]) -> list[TeamReviewPaper]:
    """Best first."""
    rows = await session.scalars(
        select(TeamReviewPaper)
        .where(TeamReviewPaper.review_id.in_(review_ids))
        .order_by(
            TeamReviewPaper.score.desc().nulls_last(),
            TeamReviewPaper.search_score.desc(),
            TeamReviewPaper.id,
        )
    )
    return list(rows.all())


async def calls_on(session: AsyncSession, review_ids: Sequence[str]) -> Calls:
    rows = await session.scalars(
        select(TeamCall)
        .join(TeamReviewPaper, TeamReviewPaper.id == TeamCall.paper_id)
        .where(TeamReviewPaper.review_id.in_(review_ids))
    )
    calls: defaultdict[str, dict[str, str]] = defaultdict(dict)
    for call in rows:
        calls[call.paper_id][call.user_id] = call.decision
    return calls


def verdict(calls: Mapping[str, str]) -> Verdict | None:
    """What the team says about a paper: "split" while members disagree, None before anyone has
    said something."""
    said = set(calls.values())
    if len(said) > 1:
        return "split"
    return None if not said else "keep" if KEEP in said else "skip"


def to_screen(paper: RatedPaper) -> bool:
    """What the AI rated as neither relevant nor related is not handed out."""
    return paper.score is not None and paper.score >= RELATED


def split(
    papers: Sequence[TeamReviewPaper], calls: Calls, people: Sequence[str], readers: int
) -> dict[str, list[str]]:
    """Who screens which paper: ``readers`` people each, everyone about as many. The papers come
    best first and are dealt out in turn, so that everyone gets good and doubtful ones. Someone who
    has said keep or skip already is one of a paper's readers."""
    load: Counter[str] = Counter()
    assigned: dict[str, list[str]] = {}
    for paper in papers:
        if not to_screen(paper):
            continue
        done = calls.get(paper.id, {})
        readers_of = [person for person in people if person in done][:readers]
        while len(readers_of) < min(readers, len(people)):
            free = [person for person in people if person not in readers_of]
            least = min(free, key=lambda person: load[person])
            load[least] += 1
            readers_of.append(least)
        assigned[paper.id] = readers_of
    return assigned


def left_for(papers: Sequence[TeamReviewPaper], calls: Calls, person: str) -> int:
    """How many of the papers handed to them someone has yet to decide on."""
    return sum(person in p.assigned and person not in calls.get(p.id, {}) for p in papers)


async def find_map(
    session: AsyncSession, map_id: str
) -> tuple[TeamMap, TeamFolder, TeamMember] | None:
    team_map = await session.get(TeamMap, map_id)
    found = await teams.find_folder(session, team_map.folder_id) if team_map else None
    return (team_map, *found) if team_map and found else None
