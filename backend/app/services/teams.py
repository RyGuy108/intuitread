"""Teams: who is in one, and what each member may see and do.

The database shows people only what is theirs (app.db.access). A team's things belong to no one
person, so everything about them goes through here, where it is checked that the viewer is a member.

Members do not read one shared paper. Each reads a copy in their own library, so notes, chats, AI
work and progress are private without any further rule. What a member chooses to share is listed in
NoteShare, and only that is read from someone else's library (``shared_notes``).
"""

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from hashlib import sha256
from typing import Any

from sqlalchemy import Table, delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.viewer import viewer_id
from app.db.models import (
    ChatMessage,
    Highlight,
    MarginNote,
    NoteReply,
    NoteShare,
    Paper,
    Reference,
    TeamCopy,
    TeamFolder,
    TeamMember,
    TeamPaper,
    User,
)
from app.domain.paper import PaperMetadata
from app.services.duplicates import find_record
from app.services.paper_service import create_paper
from app.services.storage import PdfStorage

OWNER, MEMBER = "owner", "member"
EDIT, VIEW = "edit", "view"
FORMER = "Former member"
REFERENCE = tuple(name for name in Reference.__annotations__)


class NotSharedError(Exception):
    """The PDF of a team's paper was not shared, and the viewer has no copy of their own."""


async def membership(session: AsyncSession, team_id: str) -> TeamMember | None:
    return await session.get(TeamMember, (team_id, viewer_id()))


def may_edit(folder: TeamFolder, member: TeamMember) -> bool:
    if member.role == OWNER or folder.created_by == member.user_id:
        return True
    return folder.people.get(member.user_id, folder.access) == EDIT


def runs(folder: TeamFolder, member: TeamMember) -> bool:
    """May decide who can do what in it, and delete it."""
    return member.role == OWNER or folder.created_by == member.user_id


async def find_folder(
    session: AsyncSession, folder_id: str
) -> tuple[TeamFolder, TeamMember] | None:
    folder = await session.get(TeamFolder, folder_id)
    member = await membership(session, folder.team_id) if folder else None
    return (folder, member) if folder and member else None


@dataclass(frozen=True)
class Found:
    paper: TeamPaper
    folder: TeamFolder
    member: TeamMember


async def find_team_paper(session: AsyncSession, team_paper_id: str) -> Found | None:
    paper = await session.get(TeamPaper, team_paper_id)
    found = await find_folder(session, paper.folder_id) if paper else None
    return Found(paper, *found) if paper and found else None


async def names(session: AsyncSession, user_ids: set[str]) -> defaultdict[str | None, str]:
    rows = await session.execute(select(User.id, User.name).where(User.id.in_(user_ids)))
    return defaultdict(lambda: FORMER, {row.id: row.name for row in rows})


# Papers


def is_open(paper: Paper) -> bool:
    """Whether anyone can get this PDF from arXiv, so that passing it on harms no one."""
    return bool(paper.arxiv_id) and paper.details_source == "arxiv"


def reference(paper: Reference) -> dict[str, Any]:
    return {name: getattr(paper, name) for name in REFERENCE}


async def correct_copies(
    session: AsyncSession, team_paper: TeamPaper, before: dict[str, Any]
) -> None:
    """Pass a correction on to every member's copy, detail by detail: one that a member has
    changed on theirs stays. Nothing but citation details is touched."""
    now = reference(team_paper)
    changed = [name for name in REFERENCE if now[name] != before[name]]
    papers = _TABLES["summary"]
    copies = select(TeamCopy.paper_id).where(TeamCopy.team_paper_id == team_paper.id)
    for row in (await session.execute(select(papers).where(papers.c.id.in_(copies)))).all():
        new = {name: now[name] for name in changed if row._mapping[name] == before[name]}
        # Where the details are from goes with the details.
        if new.keys() == {"details_source"}:
            continue
        if new:
            await session.execute(update(papers).where(papers.c.id == row.id).values(**new))


async def details_found(session: AsyncSession, paper: Paper, before: dict[str, Any]) -> None:
    """A paper shared right after its upload gets its real details later, and so does the team."""
    for team_paper in await session.scalars(
        select(TeamPaper)
        .join(TeamCopy)
        .where(TeamCopy.paper_id == paper.id, TeamPaper.added_by == paper.user_id)
    ):
        if reference(team_paper) == before:
            _copy_reference(paper, team_paper)


def _copy_reference(source: Reference, into: Reference) -> None:
    for name in REFERENCE:
        setattr(into, name, getattr(source, name))


def _metadata(paper: Reference) -> PaperMetadata:
    return PaperMetadata(
        title=paper.title,
        authors=tuple(paper.authors),
        year=paper.year,
        doi=paper.doi,
        arxiv_id=paper.arxiv_id,
    )


def _file_hash(storage: PdfStorage, key: str) -> str:
    path = storage.path(key)
    return sha256(path.read_bytes()).hexdigest() if path.exists() else ""


def _same(team_paper: TeamPaper, paper: Paper, file_hash: str) -> bool:
    if file_hash and team_paper.file_hash == file_hash:
        return True
    return any(
        ours and theirs and ours.lower() == theirs.lower()
        for ours, theirs in ((team_paper.doi, paper.doi), (team_paper.arxiv_id, paper.arxiv_id))
    )


async def add_papers(
    session: AsyncSession,
    storage: PdfStorage,
    folder: TeamFolder,
    papers: Sequence[Paper],
    *,
    with_pdf: bool,
) -> list[TeamPaper]:
    """Put papers of the viewer's in a team folder. One that is there already is not added again.
    ``with_pdf``: they may pass the PDFs on; those from arXiv are passed on in any case. Commits."""
    there = list(
        (await session.scalars(select(TeamPaper).where(TeamPaper.folder_id == folder.id))).all()
    )
    added = []
    for paper in papers:
        file_hash = _file_hash(storage, paper.pdf_key)
        shares_pdf = bool(file_hash) and (with_pdf or is_open(paper))
        team_paper = next((p for p in there if _same(p, paper, file_hash)), None)
        if team_paper is None:
            team_paper = TeamPaper(
                folder_id=folder.id,
                page_count=paper.page_count,
                file_hash=file_hash,
                added_by=viewer_id(),
            )
            _copy_reference(paper, team_paper)
            session.add(team_paper)
            await session.flush()
            there.append(team_paper)
        same_file = team_paper.file_hash == file_hash
        if shares_pdf and same_file and team_paper.pdf_key is None:
            team_paper.pdf_key = storage.copy(paper.pdf_key)
        await _link(session, team_paper, paper, same_file=same_file)
        added.append(team_paper)
    await session.commit()
    return added


async def _link(
    session: AsyncSession, team_paper: TeamPaper, paper: Paper, *, same_file: bool
) -> None:
    await session.merge(
        TeamCopy(
            team_paper_id=team_paper.id,
            user_id=viewer_id(),
            paper_id=paper.id,
            same_file=same_file,
        )
    )


async def open_copy(session: AsyncSession, storage: PdfStorage, team_paper: TeamPaper) -> str:
    """The id of the viewer's own copy, made now if they have none. Commits."""
    copy = await session.get(TeamCopy, (team_paper.id, viewer_id()))
    if copy is not None:
        return copy.paper_id
    # One they had already: the same file, or else the same work.
    rows = (await session.execute(select(Paper.id, Paper.pdf_key, Paper.page_count))).all()
    for row in rows:
        if (
            row.page_count == team_paper.page_count
            and _file_hash(storage, row.pdf_key) == team_paper.file_hash
        ):
            paper = await session.get_one(Paper, row.id)
            await _link(session, team_paper, paper, same_file=True)
            await session.commit()
            return paper.id
    if team_paper.pdf_key is None:
        own = await find_record(session, _metadata(team_paper))
        if own is None:
            raise NotSharedError
        await _link(session, team_paper, own, same_file=False)
        await session.commit()
        return own.id
    data = storage.path(team_paper.pdf_key).read_bytes()
    paper = await create_paper(session, storage, data, filename="paper.pdf")
    _copy_reference(team_paper, paper)
    await _link(session, team_paper, paper, same_file=True)
    await session.commit()
    return paper.id


async def delete_team_papers(
    session: AsyncSession, storage: PdfStorage, papers: Sequence[TeamPaper]
) -> None:
    """Members keep their own copies and notes. Does not commit."""
    for paper in papers:
        await session.delete(paper)
        if paper.pdf_key:
            storage.delete(paper.pdf_key)


async def team_papers_of(session: AsyncSession, team_id: str) -> list[TeamPaper]:
    query = select(TeamPaper).join(TeamFolder).where(TeamFolder.team_id == team_id)
    return list((await session.scalars(query)).all())


async def is_last_owner(session: AsyncSession, member: TeamMember) -> bool:
    """Whether nobody would be left to run the team without them."""
    others = await session.scalar(
        select(func.count()).where(
            TeamMember.team_id == member.team_id,
            TeamMember.role == OWNER,
            TeamMember.user_id != member.user_id,
        )
    )
    return member.role == OWNER and not others


async def remove_member(session: AsyncSession, member: TeamMember) -> None:
    """The papers they added stay with the team. Their notes go with them, as they are theirs.
    Commits."""
    papers = [p.id for p in await team_papers_of(session, member.team_id)]
    for shared in (NoteShare, TeamCopy):
        await session.execute(
            delete(shared).where(shared.user_id == member.user_id, shared.team_paper_id.in_(papers))
        )
    folders = await session.scalars(select(TeamFolder).where(TeamFolder.team_id == member.team_id))
    for folder in folders:
        folder.people = {k: v for k, v in folder.people.items() if k != member.user_id}
        if folder.created_by == member.user_id:
            folder.created_by = None
    await session.delete(member)
    await session.commit()


# Shared notes

_TABLES: dict[str, Table] = {
    "highlight": Highlight.__table__,  # type: ignore[dict-item]
    "margin_note": MarginNote.__table__,  # type: ignore[dict-item]
    "summary": Paper.__table__,  # type: ignore[dict-item]
    "answer": ChatMessage.__table__,  # type: ignore[dict-item]
}


@dataclass(frozen=True)
class SharedNote:
    share: NoteShare
    # The note's own row, by column name.
    row: dict[str, Any]
    # On the same file as the team's, so that its place on the page holds.
    placed: bool
    replies: list[NoteReply]
    # What was asked, for an answer.
    question: str | None = None


async def owns_note(session: AsyncSession, kind: str, note_id: str, paper_id: str) -> bool:
    """Whether the viewer has such a note on their copy of the paper."""
    if kind == "summary":
        return note_id == paper_id
    model = {"highlight": Highlight, "margin_note": MarginNote, "answer": ChatMessage}[kind]
    note: Any = await session.get(model, note_id)
    if note is None or note.paper_id != paper_id:
        return False
    return kind != "answer" or note.role == "assistant"


async def shared_notes(session: AsyncSession, team_paper_ids: Sequence[str]) -> list[SharedNote]:
    """The notes shared on these papers, which the caller has checked the viewer may see.

    These are read from the tables themselves, past the rule that shows people only their own."""
    shares = list(
        (
            await session.scalars(
                select(NoteShare)
                .where(NoteShare.team_paper_id.in_(team_paper_ids))
                .order_by(NoteShare.created_at)
            )
        ).all()
    )
    replies: defaultdict[str, list[NoteReply]] = defaultdict(list)
    for reply in await session.scalars(
        select(NoteReply)
        .where(NoteReply.share_id.in_([s.id for s in shares]))
        .order_by(NoteReply.created_at)
    ):
        replies[reply.share_id].append(reply)
    copies = {
        (c.team_paper_id, c.user_id): c.same_file
        for c in await session.scalars(
            select(TeamCopy).where(TeamCopy.team_paper_id.in_(team_paper_ids))
        )
    }
    rows: dict[tuple[str, str], dict[str, Any]] = {}
    for kind, table in _TABLES.items():
        ids = [s.note_id for s in shares if s.kind == kind]
        if ids:
            for found_row in await session.execute(select(table).where(table.c.id.in_(ids))):
                rows[kind, found_row.id] = dict(found_row._mapping)
    found = []
    for share in shares:
        row = rows.get((share.kind, share.note_id))
        if row is None or row["user_id"] != share.user_id:
            continue  # deleted since
        if share.kind == "summary" and not row["summary"].strip():
            continue
        question = await _question(session, row) if share.kind == "answer" else None
        placed = copies.get((share.team_paper_id, share.user_id), False)
        found.append(SharedNote(share, row, placed, replies[share.id], question))
    return found


async def _question(session: AsyncSession, answer: dict[str, Any]) -> str | None:
    messages = _TABLES["answer"]
    asked: str | None = await session.scalar(
        select(messages.c.content)
        .where(
            messages.c.paper_id == answer["paper_id"],
            messages.c.role == "user",
            messages.c.created_at <= answer["created_at"],
        )
        .order_by(messages.c.created_at.desc())
        .limit(1)
    )
    return asked
