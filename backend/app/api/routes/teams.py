"""Teams, their folders, and the notes members share on the papers there."""

import logging
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Request, Response, status
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ImporterDep, SessionDep, StorageDep, load_paper
from app.api.details import correct_details, find_details
from app.api.schemas import ORM, DetailsLookupIn, DetailsUpdate, Name, PaperDetailsOut, Rect, Venue
from app.api.security import AccountsDep
from app.core.config import Settings
from app.core.viewer import viewer_id
from app.db.models import (
    Invite,
    NoteReply,
    NoteShare,
    Paper,
    Team,
    TeamCopy,
    TeamFolder,
    TeamMember,
    TeamPaper,
    User,
)
from app.services import teams
from app.services.accounts import AccountError, TooManyTriesError
from app.services.mailboxes import plain_email
from app.services.mailer import Mailer, join_link, team_invite_mail
from app.services.plans import TEAM_PLANS, ai_users, end_seat, papers_used, this_month
from app.services.teams import ArxivCopyError, Found, NotSharedError, SharedNote

router = APIRouter(tags=["teams"])
logger = logging.getLogger(__name__)

Access = Literal["edit", "view"]
Role = Literal["owner", "member"]
Kind = Literal["highlight", "margin_note", "summary", "answer"]
MAX_MEMBERS = 200
Why = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2_000)]


class MemberOut(BaseModel):
    user_id: str
    name: str
    email: str | None
    role: Role
    # Whether they use AI on the team's plan. Null where the team shares none.
    uses_ai: bool | None = None
    # New papers the AI took on for them this month. Only owners are told.
    papers_this_month: int | None = None


class PendingInviteOut(ORM):
    id: str
    email: str
    expires_at: datetime


class TeamFolderOut(BaseModel):
    id: str
    team_id: str
    name: str
    # What members may do, and those for whom it is otherwise.
    access: Access
    people: dict[str, Access]
    papers: int
    # Whether the viewer may add and remove papers, and decide who else may.
    can_edit: bool
    can_manage: bool


class TeamOut(BaseModel):
    id: str
    name: str
    role: Role
    members: list[MemberOut]
    folders: list[TeamFolderOut]
    # Only owners are told.
    invites: list[PendingInviteOut]
    # Whether the team keeps a copy of the viewer's shared notes when they leave.
    leaves_notes: bool


class TeamIn(BaseModel):
    name: Name


class InviteIn(BaseModel):
    email: Annotated[str, Field(max_length=300)]


class SentInviteOut(BaseModel):
    # To pass on by hand, also when it was emailed.
    link: str
    emailed: bool


class JoinIn(BaseModel):
    token: Annotated[str, Field(max_length=200)]


class LeavesNotesIn(BaseModel):
    leaves_notes: bool


class UsesAIIn(BaseModel):
    uses_ai: bool


class RoleIn(BaseModel):
    role: Role


class TeamFolderIn(BaseModel):
    name: Name
    access: Access = "edit"


class TeamFolderUpdate(BaseModel):
    name: Name | None = None
    access: Access | None = None
    # Null: the same as everyone else.
    people: dict[str, Access | None] | None = Field(default=None, max_length=MAX_MEMBERS)


class AddPapersIn(BaseModel):
    paper_ids: list[str] = Field(min_length=1, max_length=500)
    # The viewer says they may pass these PDFs on. For those on arXiv it makes no
    # difference: members get them from there.
    with_pdf: bool = False
    # Why they matter to the team. One that says so already keeps its words.
    why: Why = ""


class WhyIn(BaseModel):
    why: Why


class TeamPaperOut(ORM):
    id: str
    folder_id: str
    title: str
    authors: list[str]
    year: int | None
    venue: Venue
    abstract: str | None
    doi: str | None
    arxiv_id: str | None
    source_url: str | None
    published_url: str | None
    volume: str | None
    issue: str | None
    page_range: str | None
    publisher: str | None
    entry_type: str | None
    cite_key: str | None
    details_source: str | None
    page_count: int
    created_at: datetime
    added_by_name: str = ""
    # Members can read it here without a PDF of their own.
    has_pdf: bool = False
    # The viewer's copy, once they have one.
    paper_id: str | None = None
    why: str = ""
    notes: int = 0
    # Who shared them.
    notes_by: list[str] = []


class OpenedOut(BaseModel):
    paper_id: str


class ReplyOut(BaseModel):
    id: str
    name: str
    mine: bool
    text: str
    created_at: datetime


class SharedNoteOut(BaseModel):
    id: str
    kind: Kind
    note_id: str
    user_id: str
    name: str
    mine: bool
    # The viewer may take it down.
    can_remove: bool
    # A copy that its writer left with the team on leaving.
    kept: bool
    created_at: datetime
    # A highlight's or note's own words, a summary, or an answer.
    text: str
    page_number: int | None = None
    quote: str | None = None
    # Where it is on the page. Left out when it was made on another PDF of the same work.
    rects: list[Rect] = []
    y: float | None = None
    question: str | None = None
    replies: list[ReplyOut] = []


class PaperInTeamOut(BaseModel):
    """What a team has on a paper."""

    team_paper: TeamPaperOut
    team_name: str
    folder_name: str
    can_edit: bool
    notes: list[SharedNoteOut]


class ShareIn(BaseModel):
    kind: Kind
    # For a summary, of the viewer's own copy of the paper.
    note_id: Annotated[str, Field(max_length=32)]


class ReplyIn(BaseModel):
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=5_000)]


def missing(what: str) -> HTTPException:
    return HTTPException(status.HTTP_404_NOT_FOUND, f"{what} not found")


async def member_of(session: AsyncSession, team_id: str, *, owner: bool = False) -> TeamMember:
    member = await teams.membership(session, team_id)
    if member is None:
        raise missing("team")
    if owner and member.role != teams.OWNER:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only an owner of the team can do this.")
    return member


async def team_folder(
    session: AsyncSession, folder_id: str, *, edit: bool = False, manage: bool = False
) -> TeamFolder:
    found = await teams.find_folder(session, folder_id)
    if found is None:
        raise missing("team folder")
    if edit and not teams.may_edit(*found):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can view this folder, not change it.")
    if manage and not teams.runs(*found):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Only an owner of the team or whoever made this folder can do this.",
        )
    return found[0]


async def _team_paper(session: AsyncSession, team_paper_id: str) -> Found:
    found = await teams.find_team_paper(session, team_paper_id)
    if found is None:
        raise missing("paper")
    return found


# Teams


def _role(member: TeamMember) -> Role:
    return "owner" if member.role == teams.OWNER else "member"


def _access(value: str) -> Access:
    return "edit" if value == teams.EDIT else "view"


def _folder_out(folder: TeamFolder, papers: int, me: TeamMember) -> TeamFolderOut:
    return TeamFolderOut(
        id=folder.id,
        team_id=folder.team_id,
        name=folder.name,
        access=_access(folder.access),
        people={user_id: _access(access) for user_id, access in folder.people.items()},
        papers=papers,
        can_edit=teams.may_edit(folder, me),
        can_manage=teams.runs(folder, me),
    )


async def _team_out(session: AsyncSession, team: Team, me: TeamMember) -> TeamOut:
    owner = me.role == teams.OWNER
    rows = (
        await session.execute(
            select(TeamMember, User)
            .join(User, User.id == TeamMember.user_id)
            .where(TeamMember.team_id == team.id)
            .order_by(TeamMember.joined_at)
        )
    ).all()
    on_plan = await ai_users(session, team.id)
    used: dict[str, int] = {}
    if owner:
        start, _ = await this_month(session)
        used = await papers_used(session, [user.id for _, user in rows], start)
    papers = {
        folder_id: count
        for folder_id, count in await session.execute(
            select(TeamPaper.folder_id, func.count())
            .join(TeamFolder)
            .where(TeamFolder.team_id == team.id)
            .group_by(TeamPaper.folder_id)
        )
    }
    folders = await session.scalars(
        select(TeamFolder).where(TeamFolder.team_id == team.id).order_by(TeamFolder.name)
    )
    invites = (
        (
            await session.scalars(
                select(Invite).where(Invite.team_id == team.id).order_by(Invite.created_at)
            )
        ).all()
        if owner
        else []
    )
    return TeamOut(
        id=team.id,
        name=team.name,
        role=_role(me),
        members=[
            MemberOut(
                user_id=user.id,
                name=user.name,
                email=user.email,
                role=_role(member),
                uses_ai=user.id in on_plan if on_plan else None,
                papers_this_month=used.get(user.id, 0) if owner else None,
            )
            for member, user in rows
        ],
        folders=[_folder_out(folder, papers.get(folder.id, 0), me) for folder in folders],
        invites=[PendingInviteOut.model_validate(invite) for invite in invites],
        leaves_notes=me.leaves_notes,
    )


@router.get("/teams", response_model=list[TeamOut])
async def list_teams(session: SessionDep, accounts: AccountsDep) -> list[TeamOut]:
    if not await accounts.on():
        return []
    rows = await session.execute(
        select(Team, TeamMember)
        .join(TeamMember, TeamMember.team_id == Team.id)
        .where(TeamMember.user_id == viewer_id())
        .order_by(Team.name)
    )
    return [await _team_out(session, team, me) for team, me in rows.all()]


@router.post("/teams", response_model=TeamOut, status_code=status.HTTP_201_CREATED)
async def create_team(payload: TeamIn, session: SessionDep, accounts: AccountsDep) -> TeamOut:
    if not await accounts.on():
        raise HTTPException(status.HTTP_409_CONFLICT, "Create an account to make a team.")
    team = Team(name=payload.name)
    session.add(team)
    await session.flush()
    me = TeamMember(team_id=team.id, user_id=viewer_id(), role=teams.OWNER, uses_ai=True)
    session.add(me)
    await teams.add_workspace(session, team, me.user_id)
    await session.commit()
    return await _team_out(session, team, me)


@router.patch("/teams/{team_id}", response_model=TeamOut)
async def rename_team(team_id: str, payload: TeamIn, session: SessionDep) -> TeamOut:
    me = await member_of(session, team_id, owner=True)
    team = await session.get_one(Team, team_id)
    team.name = payload.name
    await teams.rename_workspaces(session, team)
    await session.commit()
    return await _team_out(session, team, me)


@router.delete("/teams/{team_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_team(team_id: str, session: SessionDep, storage: StorageDep) -> Response:
    """Members keep their own copies of the papers, and their notes."""
    await member_of(session, team_id, owner=True)
    papers = await teams.team_papers_of(session, team_id)
    await teams.delete_team_papers(session, storage, papers)
    await teams.end_workspaces(session, team_id)
    await session.flush()
    await session.delete(await session.get_one(Team, team_id))
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/teams/{team_id}/invites", response_model=SentInviteOut, status_code=status.HTTP_201_CREATED
)
async def invite_member(
    team_id: str, payload: InviteIn, request: Request, session: SessionDep, accounts: AccountsDep
) -> SentInviteOut:
    await member_of(session, team_id, owner=True)
    team = await session.get_one(Team, team_id)
    email = plain_email(payload.email)
    people = await session.scalar(select(func.count()).where(TeamMember.team_id == team_id))
    waiting = await session.scalar(select(func.count()).where(Invite.team_id == team_id))
    if (people or 0) + (waiting or 0) >= MAX_MEMBERS:
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"A team can have up to {MAX_MEMBERS} people."
        )
    if await session.scalar(
        select(User.id)
        .join(TeamMember, TeamMember.user_id == User.id)
        .where(TeamMember.team_id == team_id, User.email == email)
    ):
        raise HTTPException(status.HTTP_409_CONFLICT, f"{email} is in the team already.")
    try:
        accounts.count_invite(viewer_id(), email)
        token = await accounts.make_invite(session, email, team_id)
    except TooManyTriesError as error:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, str(error)) from error
    except AccountError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    settings: Settings = request.app.state.settings
    mailer: Mailer = request.app.state.mailer
    inviter = await session.get_one(User, viewer_id())
    emailed = await mailer.send(
        *team_invite_mail(settings, email, token, team=team.name, inviter=inviter.name)
    )
    return SentInviteOut(link=join_link(settings, token), emailed=emailed)


@router.delete("/teams/{team_id}/invites/{invite_id}", status_code=status.HTTP_204_NO_CONTENT)
async def withdraw_invite(team_id: str, invite_id: str, session: SessionDep) -> Response:
    await member_of(session, team_id, owner=True)
    invite = await session.get(Invite, invite_id)
    if invite is None or invite.team_id != team_id:
        raise missing("invitation")
    await session.delete(invite)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/teams/join", response_model=TeamOut)
async def join_team(payload: JoinIn, session: SessionDep, accounts: AccountsDep) -> TeamOut:
    """Use an invitation with an account that is there already."""
    invite = await accounts.invite(session, payload.token)
    user = await session.get_one(User, viewer_id())
    if invite is None or invite.team_id is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, "This invitation is too old or was used. Ask for a new one."
        )
    if invite.email != user.email:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            f"This invitation is for {invite.email}. Sign in with that account to use it.",
        )
    team = await session.get_one(Team, invite.team_id)
    await accounts.use_invite(session, invite, user)
    await session.commit()
    return await _team_out(session, team, await member_of(session, team.id))


@router.patch("/teams/{team_id}/members/{user_id}", response_model=TeamOut)
async def change_role(team_id: str, user_id: str, payload: RoleIn, session: SessionDep) -> TeamOut:
    me = await member_of(session, team_id, owner=True)
    member = await session.get(TeamMember, (team_id, user_id))
    if member is None:
        raise missing("member")
    if payload.role != teams.OWNER and await teams.is_last_owner(session, member):
        raise HTTPException(status.HTTP_409_CONFLICT, "A team needs an owner.")
    member.role = payload.role
    await session.commit()
    return await _team_out(session, await session.get_one(Team, team_id), me)


@router.put("/teams/{team_id}/members/{user_id}/ai", response_model=TeamOut)
async def choose_ai(team_id: str, user_id: str, payload: UsesAIIn, session: SessionDep) -> TeamOut:
    """Say whether a member uses AI on the team's plan. The team pays only for those who do."""
    me = await member_of(session, team_id, owner=True)
    member = await session.get(TeamMember, (team_id, user_id))
    if member is None:
        raise missing("member")
    if payload.uses_ai:
        member.uses_ai = True
    elif (await session.get_one(User, user_id)).plan in TEAM_PLANS:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "The team’s plan is on this person’s account, so it covers them",
        )
    else:
        await end_seat(session, member)
    await session.commit()
    return await _team_out(session, await session.get_one(Team, team_id), me)


@router.put("/teams/{team_id}/leaves-notes", response_model=TeamOut)
async def choose_leaves_notes(team_id: str, payload: LeavesNotesIn, session: SessionDep) -> TeamOut:
    """Say what becomes of one's shared notes on leaving. Each member says so for themselves."""
    me = await member_of(session, team_id)
    me.leaves_notes = payload.leaves_notes
    await session.commit()
    return await _team_out(session, await session.get_one(Team, team_id), me)


@router.delete("/teams/{team_id}/members/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_member(team_id: str, user_id: str, session: SessionDep) -> Response:
    """Take someone out of the team, or leave it."""
    await member_of(session, team_id, owner=user_id != viewer_id())
    member = await session.get(TeamMember, (team_id, user_id))
    if member is None:
        raise missing("member")
    if await teams.is_last_owner(session, member):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "A team needs an owner. Make someone else an owner first, or delete the team.",
        )
    await teams.remove_member(session, member)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# Folders


@router.post(
    "/teams/{team_id}/folders", response_model=TeamFolderOut, status_code=status.HTTP_201_CREATED
)
async def create_team_folder(
    team_id: str, payload: TeamFolderIn, session: SessionDep
) -> TeamFolderOut:
    me = await member_of(session, team_id)
    folder = TeamFolder(
        team_id=team_id, name=payload.name, access=payload.access, people={}, created_by=me.user_id
    )
    session.add(folder)
    await session.commit()
    return _folder_out(folder, 0, me)


@router.patch("/team-folders/{team_folder_id}", response_model=TeamFolderOut)
async def update_team_folder(
    team_folder_id: str, payload: TeamFolderUpdate, session: SessionDep
) -> TeamFolderOut:
    folder = await team_folder(session, team_folder_id, manage=True)
    if payload.name is not None:
        folder.name = payload.name
    if payload.access is not None:
        folder.access = payload.access
    if payload.people is not None:
        members = set(
            await session.scalars(
                select(TeamMember.user_id).where(TeamMember.team_id == folder.team_id)
            )
        )
        changed = {**folder.people, **payload.people}
        folder.people = {k: v for k, v in changed.items() if v is not None and k in members}
    await session.commit()
    papers = await session.scalar(select(func.count()).where(TeamPaper.folder_id == team_folder_id))
    return _folder_out(folder, papers or 0, await member_of(session, folder.team_id))


@router.delete("/team-folders/{team_folder_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_team_folder(
    team_folder_id: str, session: SessionDep, storage: StorageDep
) -> Response:
    """Members keep their own copies of the papers, and their notes."""
    folder = await team_folder(session, team_folder_id, manage=True)
    papers = await session.scalars(select(TeamPaper).where(TeamPaper.folder_id == team_folder_id))
    await teams.delete_team_papers(session, storage, papers.all())
    await session.flush()
    await session.delete(folder)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# Papers


async def papers_out(session: AsyncSession, papers: list[TeamPaper]) -> list[TeamPaperOut]:
    ids = [p.id for p in papers]
    names = await teams.names(session, {p.added_by for p in papers if p.added_by})
    mine = {
        copy.team_paper_id: copy.paper_id
        for copy in await session.scalars(
            select(TeamCopy).where(TeamCopy.team_paper_id.in_(ids), TeamCopy.user_id == viewer_id())
        )
    }
    notes: dict[str, list[SharedNote]] = {}
    for note in await teams.shared_notes(session, ids):
        notes.setdefault(note.share.team_paper_id, []).append(note)
    writers = await teams.names(session, {n.by for found in notes.values() for n in found})
    return [
        TeamPaperOut.model_validate(paper).model_copy(
            update={
                "added_by_name": names[paper.added_by],
                "has_pdf": teams.has_pdf(paper),
                "paper_id": mine.get(paper.id),
                "notes": len(notes.get(paper.id, [])),
                "notes_by": [
                    writers[by] for by in dict.fromkeys(n.by for n in notes.get(paper.id, []))
                ],
            }
        )
        for paper in papers
    ]


@router.get("/team-folders/{team_folder_id}/papers", response_model=list[TeamPaperOut])
async def list_team_papers(team_folder_id: str, session: SessionDep) -> list[TeamPaperOut]:
    await team_folder(session, team_folder_id)
    papers = await session.scalars(
        select(TeamPaper)
        .where(TeamPaper.folder_id == team_folder_id)
        .order_by(TeamPaper.created_at.desc())
    )
    return await papers_out(session, list(papers.all()))


@router.post("/team-folders/{team_folder_id}/papers", response_model=list[TeamPaperOut])
async def add_team_papers(
    team_folder_id: str, payload: AddPapersIn, session: SessionDep, storage: StorageDep
) -> list[TeamPaperOut]:
    """Share papers of the viewer's with a team. Their notes, chats and progress are not shared."""
    folder = await team_folder(session, team_folder_id, edit=True)
    papers = (await session.scalars(select(Paper).where(Paper.id.in_(payload.paper_ids)))).all()
    if len(papers) != len(set(payload.paper_ids)):
        raise missing("paper")
    added = await teams.add_papers(session, storage, folder, papers, with_pdf=payload.with_pdf)
    if payload.why:
        for paper in added:
            paper.why = paper.why or payload.why
        await session.commit()
    return await papers_out(session, added)


@router.delete("/team-papers/{team_paper_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_team_paper(
    team_paper_id: str, session: SessionDep, storage: StorageDep
) -> Response:
    """Take a paper out of the team folder. Members keep their own copies and notes."""
    found = await _team_paper(session, team_paper_id)
    await team_folder(session, found.folder.id, edit=True)
    await teams.delete_team_papers(session, storage, [found.paper])
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.patch("/team-papers/{team_paper_id}", response_model=TeamPaperOut)
async def correct_team_paper(
    team_paper_id: str, payload: DetailsUpdate, session: SessionDep
) -> TeamPaperOut:
    """Correct what the team cites the paper by. Members' own copies follow, except where someone
    has changed a detail on theirs."""
    found = await _team_paper(session, team_paper_id)
    await team_folder(session, found.folder.id, edit=True)
    before = teams.reference(found.paper)
    correct_details(found.paper, payload)
    await teams.correct_copies(session, found.paper, before)
    await session.commit()
    [paper] = await papers_out(session, [found.paper])
    return paper


@router.put("/team-papers/{team_paper_id}/why", response_model=TeamPaperOut)
async def say_why(team_paper_id: str, payload: WhyIn, session: SessionDep) -> TeamPaperOut:
    """Why the paper matters to the team."""
    found = await _team_paper(session, team_paper_id)
    await team_folder(session, found.folder.id, edit=True)
    found.paper.why = payload.why
    await session.commit()
    [paper] = await papers_out(session, [found.paper])
    return paper


@router.post("/team-papers/{team_paper_id}/details/lookup", response_model=PaperDetailsOut)
async def look_up_team_paper(
    team_paper_id: str,
    payload: DetailsLookupIn,
    session: SessionDep,
    storage: StorageDep,
    importer: ImporterDep,
) -> PaperDetailsOut:
    """Find its record, to check before saving it."""
    paper = (await _team_paper(session, team_paper_id)).paper
    pdf = storage.path(paper.pdf_key) if paper.pdf_key else None
    # Without a PDF, what the team has on it is the next best thing to go by.
    query = payload.query or ("" if pdf else paper.doi or paper.arxiv_id or paper.title)
    return await find_details(importer, query, pdf)


@router.post("/team-papers/{team_paper_id}/open", response_model=OpenedOut)
async def open_team_paper(
    team_paper_id: str, session: SessionDep, storage: StorageDep, importer: ImporterDep
) -> OpenedOut:
    """The viewer's own copy, which is added to their library the first time."""
    found = await _team_paper(session, team_paper_id)
    try:
        return OpenedOut(paper_id=await teams.open_copy(session, storage, importer, found.paper))
    except LookupError as error:
        raise missing("paper") from error
    except ArxivCopyError as error:
        logger.info("teams.arxiv_copy_failed", extra={"reason": str(error)})
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY,
            "This paper could not be downloaded from arXiv. Try again in a minute, or add its PDF "
            "to your own library and then open it here.",
        ) from error
    except NotSharedError as error:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Whoever added this paper did not share its PDF. Add the PDF to your own library, "
            "then open it here to see the team’s notes on it.",
        ) from error


# Notes


def _note_out(
    note: SharedNote, names: dict[str | None, str], *, placed: bool, owner: bool
) -> SharedNoteOut:
    share, row = note.share, note.row
    here = note.placed and placed
    return SharedNoteOut(
        id=share.id,
        kind=share.kind,
        note_id=share.note_id,
        user_id=note.by,
        name=names[note.by],
        mine=note.by == viewer_id(),
        can_remove=owner or note.by == viewer_id(),
        kept=share.kept is not None,
        created_at=share.created_at,
        text=row[teams.TEXT[share.kind]],
        page_number=row.get("page_number"),
        quote=row.get("quote"),
        rects=row["rects"] if here and share.kind == "highlight" else [],
        y=row["y"] if here and share.kind == "margin_note" else None,
        question=note.question,
        replies=[
            ReplyOut(
                id=reply.id,
                name=names[reply.user_id],
                mine=reply.user_id == viewer_id(),
                text=reply.text,
                created_at=reply.created_at,
            )
            for reply in note.replies
        ],
    )


async def _in_team(session: AsyncSession, found: Found) -> PaperInTeamOut:
    notes = await teams.shared_notes(session, [found.paper.id])
    people = {n.by for n in notes} | {r.user_id for n in notes for r in n.replies}
    names = await teams.names(session, people)
    team = await session.get_one(Team, found.folder.team_id)
    copy = await session.get(TeamCopy, (found.paper.id, viewer_id()))
    # Someone without a copy sees no pages to place notes on.
    placed = copy is not None and copy.same_file
    [paper] = await papers_out(session, [found.paper])
    return PaperInTeamOut(
        team_paper=paper,
        team_name=team.name,
        folder_name=found.folder.name,
        can_edit=teams.may_edit(found.folder, found.member),
        notes=[
            _note_out(note, names, placed=placed, owner=found.member.role == teams.OWNER)
            for note in notes
        ],
    )


@router.get("/team-papers/{team_paper_id}", response_model=PaperInTeamOut)
async def get_team_paper(team_paper_id: str, session: SessionDep) -> PaperInTeamOut:
    return await _in_team(session, await _team_paper(session, team_paper_id))


@router.get("/papers/{paper_id}/teams", response_model=list[PaperInTeamOut])
async def teams_of_paper(paper_id: str, session: SessionDep) -> list[PaperInTeamOut]:
    """The team folders a paper of the viewer's is in, with the notes shared there."""
    await load_paper(session, paper_id)
    copies = await session.scalars(
        select(TeamCopy.team_paper_id).where(
            TeamCopy.paper_id == paper_id, TeamCopy.user_id == viewer_id()
        )
    )
    found = [await teams.find_team_paper(session, team_paper_id) for team_paper_id in copies.all()]
    return [await _in_team(session, one) for one in found if one is not None]


@router.post("/team-papers/{team_paper_id}/notes", response_model=PaperInTeamOut)
async def share_note(team_paper_id: str, payload: ShareIn, session: SessionDep) -> PaperInTeamOut:
    """Let the team see one of the viewer's own notes on this paper, as it is and as it changes."""
    found = await _team_paper(session, team_paper_id)
    copy = await session.get(TeamCopy, (team_paper_id, viewer_id()))
    if copy is None or not await teams.owns_note(
        session, payload.kind, payload.note_id, copy.paper_id
    ):
        raise missing("note")
    there = await session.scalar(
        select(NoteShare).where(
            NoteShare.team_paper_id == team_paper_id,
            NoteShare.kind == payload.kind,
            NoteShare.note_id == payload.note_id,
        )
    )
    if there is None:
        session.add(
            NoteShare(
                team_paper_id=team_paper_id,
                user_id=viewer_id(),
                kind=payload.kind,
                note_id=payload.note_id,
            )
        )
        await session.commit()
    elif there.kept is not None:
        # They are back: the team sees the note itself again, not the copy they left.
        there.user_id, there.kept = viewer_id(), None
        await session.commit()
    return await _in_team(session, found)


async def _share(session: AsyncSession, share_id: str) -> tuple[NoteShare, Found]:
    share = await session.get(NoteShare, share_id)
    found = await teams.find_team_paper(session, share.team_paper_id) if share else None
    if share is None or found is None:
        raise missing("note")
    return share, found


@router.delete("/shared-notes/{share_id}", response_model=PaperInTeamOut)
async def stop_sharing(share_id: str, session: SessionDep) -> PaperInTeamOut:
    """The note stays in its writer's library. Owners of the team can also take one down."""
    share, found = await _share(session, share_id)
    writer = share.kept["by"] if share.kept else share.user_id
    if writer != viewer_id() and found.member.role != teams.OWNER:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This note is someone else’s.")
    await session.delete(share)
    await session.commit()
    return await _in_team(session, found)


@router.post("/shared-notes/{share_id}/replies", response_model=PaperInTeamOut)
async def reply(share_id: str, payload: ReplyIn, session: SessionDep) -> PaperInTeamOut:
    share, found = await _share(session, share_id)
    session.add(NoteReply(share_id=share.id, user_id=viewer_id(), text=payload.text))
    await session.commit()
    return await _in_team(session, found)


@router.delete("/note-replies/{reply_id}", response_model=PaperInTeamOut)
async def delete_reply(reply_id: str, session: SessionDep) -> PaperInTeamOut:
    row = await session.get(NoteReply, reply_id)
    if row is None:
        raise missing("reply")
    _, found = await _share(session, row.share_id)
    if row.user_id != viewer_id() and found.member.role != teams.OWNER:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This reply is someone else’s.")
    await session.delete(row)
    await session.commit()
    return await _in_team(session, found)
