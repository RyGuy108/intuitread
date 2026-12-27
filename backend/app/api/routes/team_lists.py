"""Reviews that a team screens together, and reading maps it follows."""

from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import SessionDep, StorageDep
from app.api.routes.reviews import download, paper_out
from app.api.routes.teams import TeamPaperOut, missing, papers_out, team_folder
from app.api.schemas import ReviewDecision, ReviewOut, ReviewPaperOut
from app.core.viewer import viewer_id
from app.db.models import (
    LiteratureReview,
    Paper,
    ReadingMap,
    Team,
    TeamCall,
    TeamFolder,
    TeamMap,
    TeamMember,
    TeamPaper,
    TeamReview,
    TeamReviewPaper,
    User,
)
from app.domain.paper import PaperMetadata
from app.services import team_lists, teams
from app.services.literature_review import RELATED, RELEVANT
from app.services.paper_check import LibraryEntry, library_owner
from app.services.paper_extras import library_entries
from app.services.team_lists import FoundReview, Verdict

router = APIRouter(tags=["teams"])

Id = Annotated[str, Field(max_length=32)]


class ShareReviewIn(BaseModel):
    review_id: Id


class ShareMapIn(BaseModel):
    map_id: Id
    # As when papers are shared: the viewer says they may pass these PDFs on.
    with_pdf: bool = False


class SplitIn(BaseModel):
    # Nobody: the papers are no longer split.
    user_ids: list[Id] = Field(max_length=50)
    # How many people screen each paper.
    readers: Literal[1, 2] = 1


class SharedReviewOut(BaseModel):
    id: str
    question: str
    papers: int
    # Kept by someone, and skipped by nobody.
    kept: int
    # How many papers handed to the viewer they have not decided on.
    left_for_me: int
    shared_by_name: str
    created_at: datetime


class SharedMapOut(BaseModel):
    id: str
    topic: str
    papers: int
    # How many of them the viewer has read, in their own copies.
    read: int
    shared_by_name: str
    created_at: datetime


class SharedListsOut(BaseModel):
    reviews: list[SharedReviewOut]
    maps: list[SharedMapOut]


class CallOut(BaseModel):
    user_id: str
    name: str
    decision: Literal["keep", "skip"]


class TeamReviewPaperOut(ReviewPaperOut):
    # ``decision`` is the viewer's own call; these are everyone's.
    calls: list[CallOut]
    verdict: Verdict | None
    assigned: list[str]
    # The paper in the team folder, when it is there.
    team_paper_id: str | None


class ScreenerOut(BaseModel):
    user_id: str
    name: str
    # Of the papers handed to them.
    done: int
    total: int


class TeamReviewOut(ReviewOut):
    folder_id: str
    folder_name: str
    team_name: str
    shared_by_name: str
    can_edit: bool
    can_delete: bool
    # Members who may screen, with what was handed to them.
    screeners: list[ScreenerOut]
    papers: list[TeamReviewPaperOut]  # type: ignore[assignment]


class TeamMapPaperOut(TeamPaperOut):
    reason: str = ""
    # Of the viewer's own copy.
    reading_status: str | None = None


class TeamMapOut(BaseModel):
    id: str
    topic: str
    folder_id: str
    folder_name: str
    team_name: str
    shared_by_name: str
    created_at: datetime
    can_delete: bool
    papers: list[TeamMapPaperOut]


async def _review(session: AsyncSession, review_id: str, *, edit: bool = False) -> FoundReview:
    found = await team_lists.find_review(session, review_id)
    if found is None:
        raise missing("review")
    if edit:
        await team_folder(session, found.folder.id, edit=True)
    return found


def _may_delete(shared_by: str | None, folder: TeamFolder, member: TeamMember) -> bool:
    return shared_by == member.user_id or teams.runs(folder, member)


def _no_deleting() -> HTTPException:
    return HTTPException(
        status.HTTP_403_FORBIDDEN,
        "Only whoever shared this, or an owner of the team, can remove it.",
    )


async def _not_twice(
    session: AsyncSession, kind: type[TeamReview] | type[TeamMap], folder_id: str, source_id: str
) -> None:
    if await session.scalar(
        select(kind.id).where(kind.folder_id == folder_id, kind.source_id == source_id)
    ):
        raise HTTPException(status.HTTP_409_CONFLICT, "This is in that team folder already.")


@router.get("/team-folders/{team_folder_id}/lists", response_model=SharedListsOut)
async def shared_lists(team_folder_id: str, session: SessionDep) -> SharedListsOut:
    await team_folder(session, team_folder_id)
    me = viewer_id()
    reviews = (
        await session.scalars(
            select(TeamReview)
            .where(TeamReview.folder_id == team_folder_id)
            .order_by(TeamReview.created_at.desc())
        )
    ).all()
    maps = (
        await session.scalars(
            select(TeamMap)
            .where(TeamMap.folder_id == team_folder_id)
            .order_by(TeamMap.created_at.desc())
        )
    ).all()
    sharers = [r.shared_by for r in reviews] + [m.shared_by for m in maps]
    names = await teams.names(session, {user for user in sharers if user})
    ids = [review.id for review in reviews]
    papers = await team_lists.review_papers(session, ids)
    calls = await team_lists.calls_on(session, ids)
    reviews_out = []
    for review in reviews:
        its = [p for p in papers if p.review_id == review.id]
        reviews_out.append(
            SharedReviewOut(
                id=review.id,
                question=review.question,
                papers=len(its),
                kept=sum(team_lists.verdict(calls.get(p.id, {})) == "keep" for p in its),
                left_for_me=team_lists.left_for(its, calls, me),
                shared_by_name=names[review.shared_by],
                created_at=review.created_at,
            )
        )
    maps_out = []
    for team_map in maps:
        steps = await _steps(session, team_map)
        maps_out.append(
            SharedMapOut(
                id=team_map.id,
                topic=team_map.topic,
                papers=len(steps),
                read=sum(step.reading_status == "read" for step in steps),
                shared_by_name=names[team_map.shared_by],
                created_at=team_map.created_at,
            )
        )
    return SharedListsOut(reviews=reviews_out, maps=maps_out)


# Reviews


@router.post(
    "/team-folders/{team_folder_id}/reviews",
    response_model=TeamReviewOut,
    status_code=status.HTTP_201_CREATED,
)
async def share_review(
    team_folder_id: str, payload: ShareReviewIn, session: SessionDep
) -> TeamReviewOut:
    """Give the team a copy of one of the viewer's reviews to screen together."""
    folder = await team_folder(session, team_folder_id, edit=True)
    review = await session.get(LiteratureReview, payload.review_id)
    if review is None:
        raise missing("review")
    if review.status != "done":
        raise HTTPException(status.HTTP_409_CONFLICT, "The search has not finished yet.")
    await _not_twice(session, TeamReview, folder.id, review.id)
    shared = await team_lists.share_review(session, folder, review)
    return await _review_out(session, await _review(session, shared.id))


async def _screeners(session: AsyncSession, folder: TeamFolder) -> dict[str, str]:
    """The names of those who may change the folder, by their id."""
    rows = await session.execute(
        select(TeamMember, User.name)
        .join(User, User.id == TeamMember.user_id)
        .where(TeamMember.team_id == folder.team_id)
        .order_by(TeamMember.joined_at)
    )
    return {member.user_id: name for member, name in rows if teams.may_edit(folder, member)}


async def _papers_out(
    session: AsyncSession,
    found: FoundReview,
    papers: list[TeamReviewPaper],
    calls: team_lists.Calls,
    screeners: dict[str, str],
) -> list[TeamReviewPaperOut]:
    library = await library_entries(session)
    rows = await session.scalars(select(TeamPaper).where(TeamPaper.folder_id == found.folder.id))
    in_folder = [
        LibraryEntry(p.id, p.title, p.doi, p.arxiv_id, p.authors, p.year) for p in rows.all()
    ]
    names = await teams.names(session, {user for said in calls.values() for user in said})
    out = []
    for paper in papers:
        said = calls.get(paper.id, {})
        shown = paper_out(paper.id, paper, said.get(viewer_id()), library)
        out.append(
            TeamReviewPaperOut(
                **shown.model_dump(),
                calls=[
                    CallOut(
                        user_id=user,
                        name=names[user],
                        decision="keep" if decision == team_lists.KEEP else "skip",
                    )
                    for user, decision in sorted(said.items(), key=lambda call: names[call[0]])
                ],
                verdict=team_lists.verdict(said),
                assigned=[user for user in paper.assigned if user in screeners],
                team_paper_id=library_owner(in_folder, PaperMetadata.model_validate(paper.record)),
            )
        )
    return out


async def _review_out(session: AsyncSession, found: FoundReview) -> TeamReviewOut:
    review, folder = found.review, found.folder
    papers = await team_lists.review_papers(session, [review.id])
    calls = await team_lists.calls_on(session, [review.id])
    screeners = await _screeners(session, folder)
    out = await _papers_out(session, found, papers, calls, screeners)
    scores = [p.score for p in papers if p.score is not None]
    names = await teams.names(session, {review.shared_by} if review.shared_by else set())
    totals = {user: sum(user in p.assigned for p in papers) for user in screeners}
    return TeamReviewOut(
        id=review.id,
        question=review.question,
        year_from=review.year_from,
        year_to=review.year_to,
        depth=review.depth,
        status="done",
        error=None,
        stage="done",
        overnight=False,
        relevant=sum(score >= RELEVANT for score in scores),
        related=sum(RELATED <= score < RELEVANT for score in scores),
        kept=sum(p.verdict == "keep" for p in out),
        created_at=review.searched_at,
        queries=review.queries,
        criteria=review.criteria,
        stats=review.stats,
        themes=review.themes,
        papers=out,
        folder_id=folder.id,
        folder_name=folder.name,
        team_name=(await session.get_one(Team, folder.team_id)).name,
        shared_by_name=names[review.shared_by],
        can_edit=teams.may_edit(folder, found.member),
        can_delete=_may_delete(review.shared_by, folder, found.member),
        screeners=[
            ScreenerOut(
                user_id=user,
                name=name,
                done=totals[user] - team_lists.left_for(papers, calls, user),
                total=totals[user],
            )
            for user, name in screeners.items()
        ],
    )


@router.get("/team-reviews/{team_review_id}", response_model=TeamReviewOut)
async def get_team_review(team_review_id: str, session: SessionDep) -> TeamReviewOut:
    return await _review_out(session, await _review(session, team_review_id))


@router.delete("/team-reviews/{team_review_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_team_review(team_review_id: str, session: SessionDep) -> Response:
    """The team's copy and everyone's calls on it. The review it was copied from stays."""
    found = await _review(session, team_review_id)
    if not _may_delete(found.review.shared_by, found.folder, found.member):
        raise _no_deleting()
    await session.delete(found.review)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.patch(
    "/team-reviews/{team_review_id}/papers/{team_review_paper_id}",
    response_model=TeamReviewPaperOut,
)
async def call_team_paper(
    team_review_id: str, team_review_paper_id: str, payload: ReviewDecision, session: SessionDep
) -> TeamReviewPaperOut:
    """The viewer's own keep or skip, which the team sees under their name. Null takes it back."""
    found = await _review(session, team_review_id, edit=True)
    paper = await session.get(TeamReviewPaper, team_review_paper_id)
    if paper is None or paper.review_id != team_review_id:
        raise missing("paper")
    mine = await session.get(TeamCall, (paper.id, viewer_id()))
    if payload.decision is not None:
        await session.merge(
            TeamCall(paper_id=paper.id, user_id=viewer_id(), decision=payload.decision)
        )
    elif mine is not None:
        await session.delete(mine)
    await session.commit()
    calls = await team_lists.calls_on(session, [team_review_id])
    screeners = await _screeners(session, found.folder)
    [out] = await _papers_out(session, found, [paper], calls, screeners)
    return out


@router.post("/team-reviews/{team_review_id}/split", response_model=TeamReviewOut)
async def split_team_review(
    team_review_id: str, payload: SplitIn, session: SessionDep
) -> TeamReviewOut:
    """Hand the relevant and related papers out to people. What they have decided stays."""
    found = await _review(session, team_review_id, edit=True)
    people = list(dict.fromkeys(payload.user_ids))
    if not set(people) <= set(await _screeners(session, found.folder)):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Only people who can change this team folder can screen its papers.",
        )
    papers = await team_lists.review_papers(session, [team_review_id])
    calls = await team_lists.calls_on(session, [team_review_id])
    assigned = team_lists.split(papers, calls, people, payload.readers) if people else {}
    for paper in papers:
        paper.assigned = assigned.get(paper.id, [])
    await session.commit()
    return await _review_out(session, found)


@router.get("/team-reviews/{team_review_id}/export.{kind}")
async def export_team_review(
    team_review_id: str,
    kind: Literal["bib", "ris", "csv"],
    session: SessionDep,
    papers: Literal["kept", "all"] = "kept",
) -> Response:
    """``kept``: what someone keeps and nobody skips. ``all``: the screening log, with who said
    what about each paper."""
    found = await _review(session, team_review_id)
    rows = await team_lists.review_papers(session, [team_review_id])
    calls = await team_lists.calls_on(session, [team_review_id])
    names = await teams.names(session, {user for said in calls.values() for user in said})

    def said(paper: TeamReviewPaper) -> str:
        on_it = [(names[user], call) for user, call in calls.get(paper.id, {}).items()]
        return "; ".join(f"{name}: {call}" for name, call in sorted(on_it))

    chosen = [
        p for p in rows if papers == "all" or team_lists.verdict(calls.get(p.id, {})) == "keep"
    ]
    return download(found.review.question, kind, [(p, said(p)) for p in chosen])


# Reading maps


@router.post(
    "/team-folders/{team_folder_id}/maps",
    response_model=TeamMapOut,
    status_code=status.HTTP_201_CREATED,
)
async def share_map(
    team_folder_id: str, payload: ShareMapIn, session: SessionDep, storage: StorageDep
) -> TeamMapOut:
    """Share one of the viewer's reading maps, and its papers with it."""
    folder = await team_folder(session, team_folder_id, edit=True)
    reading_map = await session.get(ReadingMap, payload.map_id)
    if reading_map is None:
        raise missing("reading map")
    await _not_twice(session, TeamMap, folder.id, reading_map.id)
    ids = [item["paper_id"] for item in reading_map.items]
    papers = list((await session.scalars(select(Paper).where(Paper.id.in_(ids)))).all())
    if not papers:
        raise HTTPException(status.HTTP_409_CONFLICT, "This map has no papers left to share.")
    added = await teams.add_papers(session, storage, folder, papers, with_pdf=payload.with_pdf)
    placed = {paper.id: shared.id for paper, shared in zip(papers, added, strict=True)}
    shared = TeamMap(
        folder_id=folder.id,
        source_id=reading_map.id,
        topic=reading_map.topic,
        items=[
            {"team_paper_id": placed[item["paper_id"]], "reason": item.get("reason", "")}
            for item in reading_map.items
            if item["paper_id"] in placed
        ],
        shared_by=viewer_id(),
    )
    session.add(shared)
    await session.commit()
    return await _map_out(session, shared.id)


async def _steps(session: AsyncSession, team_map: TeamMap) -> list[TeamMapPaperOut]:
    ids = [item["team_paper_id"] for item in team_map.items]
    rows = await session.scalars(select(TeamPaper).where(TeamPaper.id.in_(ids)))
    papers = {paper.id: paper for paper in await papers_out(session, list(rows.all()))}
    own = [paper.paper_id for paper in papers.values() if paper.paper_id]
    progress = {
        row.id: row.reading_status
        for row in await session.execute(
            select(Paper.id, Paper.reading_status).where(Paper.id.in_(own))
        )
    }
    return [
        TeamMapPaperOut(
            **paper.model_dump(),
            reason=str(item["reason"]),
            reading_status=progress.get(paper.paper_id or ""),
        )
        for item in team_map.items
        if (paper := papers.get(item["team_paper_id"])) is not None
    ]


async def _map_out(session: AsyncSession, map_id: str) -> TeamMapOut:
    found = await team_lists.find_map(session, map_id)
    if found is None:
        raise missing("reading map")
    team_map, folder, member = found
    names = await teams.names(session, {team_map.shared_by} if team_map.shared_by else set())
    return TeamMapOut(
        id=team_map.id,
        topic=team_map.topic,
        folder_id=folder.id,
        folder_name=folder.name,
        team_name=(await session.get_one(Team, folder.team_id)).name,
        shared_by_name=names[team_map.shared_by],
        created_at=team_map.created_at,
        can_delete=_may_delete(team_map.shared_by, folder, member),
        papers=await _steps(session, team_map),
    )


@router.get("/team-maps/{team_map_id}", response_model=TeamMapOut)
async def get_team_map(team_map_id: str, session: SessionDep) -> TeamMapOut:
    return await _map_out(session, team_map_id)


@router.delete("/team-maps/{team_map_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_team_map(team_map_id: str, session: SessionDep) -> Response:
    """Its papers stay in the team folder."""
    found = await team_lists.find_map(session, team_map_id)
    if found is None:
        raise missing("reading map")
    team_map, folder, member = found
    if not _may_delete(team_map.shared_by, folder, member):
        raise _no_deleting()
    await session.delete(team_map)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
