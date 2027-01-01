"""Teams: who is in one, and what each member may see and do.

The database shows people only what is theirs (app.db.access). A team's things belong to no one
person, so everything about them goes through here, where it is checked that the viewer is a member.

Members do not read one shared paper. Each reads a copy in their own library, so notes, chats, AI
work and progress are private without any further rule. Their copy of a paper on arXiv is fetched
from arXiv, which does not let others hand out its PDFs. What a member chooses to share is listed
in NoteShare, and only that is read from someone else's library (``shared_notes``).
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
    Folder,
    Highlight,
    MarginNote,
    NoteReply,
    NoteShare,
    Paper,
    PaperPage,
    Reference,
    Team,
    TeamCopy,
    TeamFolder,
    TeamKey,
    TeamMember,
    TeamPaper,
    User,
)
from app.domain.paper import PaperMetadata
from app.services.duplicates import find_record
from app.services.importer import LinkImporter
from app.services.link_parser import arxiv_id_of
from app.services.paper_service import create_paper
from app.services.pdf_fetcher import PdfDownloadError
from app.services.pdf_text import InvalidPdfError, read_pdf
from app.services.plans import end_seat
from app.services.storage import PdfStorage

OWNER, MEMBER = "owner", "member"
EDIT, VIEW = "edit", "view"
FORMER = "Former member"
REFERENCE = tuple(name for name in Reference.__annotations__)


class NotSharedError(Exception):
    """The PDF of a team's paper was not shared, and the viewer has no copy of their own."""


class ArxivCopyError(Exception):
    """The viewer's copy could not be fetched from arXiv."""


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


def has_pdf(paper: TeamPaper) -> bool:
    """Whether members can read it without a PDF of their own: it was shared, or arXiv has it."""
    return paper.pdf_key is not None or arxiv_id_of(paper.arxiv_id) is not None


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
    ``with_pdf``: they may pass the PDFs on. The PDF of a paper on arXiv is never kept for the team:
    members' copies come from there (``open_copy``). Commits."""
    # Two people, or two clicks, sharing the same paper at once take turns, so it is added once.
    await session.execute(select(TeamFolder.id).where(TeamFolder.id == folder.id).with_for_update())
    there = list(
        (await session.scalars(select(TeamPaper).where(TeamPaper.folder_id == folder.id))).all()
    )
    added = []
    for paper in papers:
        file_hash = _file_hash(storage, paper.pdf_key)
        shares_pdf = bool(file_hash) and with_pdf and arxiv_id_of(paper.arxiv_id) is None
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


async def open_copy(
    session: AsyncSession, storage: PdfStorage, importer: LinkImporter, team_paper: TeamPaper
) -> str:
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
            return await _copy_from_arxiv(session, storage, importer, team_paper)
        same = await _same_text(session, team_paper, own.id)
        await _link(session, team_paper, own, same_file=same)
        await session.commit()
        return own.id
    data = storage.path(team_paper.pdf_key).read_bytes()
    paper = await create_paper(
        session,
        storage,
        data,
        filename="paper.pdf",
        folder_id=await _workspace_id(session, team_paper),
    )
    _copy_reference(team_paper, paper)
    await _link(session, team_paper, paper, same_file=True)
    await session.commit()
    return paper.id


async def _copy_from_arxiv(
    session: AsyncSession, storage: PdfStorage, importer: LinkImporter, team_paper: TeamPaper
) -> str:
    arxiv_id = arxiv_id_of(team_paper.arxiv_id)
    if arxiv_id is None:
        raise NotSharedError
    version = await _arxiv_version(session, storage, team_paper, arxiv_id)
    await session.commit()  # hold no database connection while waiting for arXiv
    try:
        data = await importer.arxiv_pdf(arxiv_id, version)
        extracted = await read_pdf(data)
    except (PdfDownloadError, InvalidPdfError) as error:
        raise ArxivCopyError(str(error)) from error
    # The download takes a while: a second click may have made the copy by now, or someone may have
    # taken the paper out of the folder.
    there = await session.get(TeamPaper, team_paper.id, populate_existing=True)
    if there is None:
        raise LookupError(team_paper.id)
    copy = await session.get(TeamCopy, (there.id, viewer_id()), populate_existing=True)
    if copy is not None:
        return copy.paper_id
    paper = await create_paper(
        session,
        storage,
        data,
        filename=f"{arxiv_id}.pdf",
        folder_id=await _workspace_id(session, there),
        extracted=extracted,
    )
    _copy_reference(there, paper)
    await _link(session, there, paper, same_file=await _same_text(session, there, paper.id))
    await session.commit()
    return paper.id


# These two look at a copy of the paper as the team got it, in the library of whichever member has
# one, so they read the tables themselves. Nothing of it is shown to anyone.


async def _arxiv_version(
    session: AsyncSession, storage: PdfStorage, team_paper: TeamPaper, arxiv_id: str
) -> str | None:
    """The version the team's notes were made on, from arXiv's stamp on it, if it can be told."""
    papers = _TABLES["summary"]
    key = await session.scalar(
        select(papers.c.pdf_key)
        .join(TeamCopy, TeamCopy.paper_id == papers.c.id)
        .where(TeamCopy.team_paper_id == team_paper.id, TeamCopy.same_file)
        .limit(1)
    )
    if key is None or not storage.path(key).exists():
        return None
    try:
        extracted = await read_pdf(storage.path(key).read_bytes())
    except InvalidPdfError:
        return None
    return extracted.arxiv_version if extracted.arxiv_id == arxiv_id else None


async def _same_text(session: AsyncSession, team_paper: TeamPaper, paper_id: str) -> bool:
    """Whether a copy reads the same, page by page, as the paper the team got. arXiv may make a PDF
    anew, so the same version need not be the same file, but notes still fall in the same place."""
    pages = PaperPage.__table__

    async def text(of: str) -> list[str]:
        query = select(pages.c.text).where(pages.c.paper_id == of).order_by(pages.c.page_number)
        return list(await session.scalars(query))

    theirs = await session.scalar(
        select(TeamCopy.paper_id)
        .where(TeamCopy.team_paper_id == team_paper.id, TeamCopy.same_file)
        .limit(1)
    )
    if theirs is None:
        return False
    ours = await text(paper_id)
    return any(page.strip() for page in ours) and ours == await text(theirs)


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
    """The papers they added stay with the team. Their API keys go with them, as they are theirs,
    and so do their notes, unless they chose to leave the team a copy. Does not commit."""
    papers = [p.id for p in await team_papers_of(session, member.team_id)]
    await end_seat(session, member)
    if member.leaves_notes:
        await _leave_copies(session, member.user_id, papers)
    for shared in (NoteShare, TeamCopy):
        await session.execute(
            delete(shared).where(shared.user_id == member.user_id, shared.team_paper_id.in_(papers))
        )
    folders = await session.scalars(select(TeamFolder).where(TeamFolder.team_id == member.team_id))
    for folder in folders:
        folder.people = {k: v for k, v in folder.people.items() if k != member.user_id}
        if folder.created_by == member.user_id:
            folder.created_by = None
    await session.execute(
        delete(TeamKey).where(TeamKey.team_id == member.team_id, TeamKey.added_by == member.user_id)
    )
    await end_workspaces(session, member.team_id, member.user_id)
    await session.delete(member)


# Each member has a workspace for the team, with what is theirs alone: their copies of its papers,
# notebooks and searches. It is a folder like any other, and becomes one of their own workspaces
# when they are no longer in the team. Most of these change it for others than the viewer, so they
# go by the table itself.


async def add_workspace(session: AsyncSession, team: Team, user_id: str) -> None:
    """Does not commit."""
    session.add(Folder(name=team.name, team_id=team.id, user_id=user_id))


async def rename_workspaces(session: AsyncSession, team: Team) -> None:
    """Does not commit."""
    table = Folder.__table__
    await session.execute(
        update(table).where(table.c.team_id == team.id).values(name=team.name)  # type: ignore[arg-type]
    )


async def end_workspaces(session: AsyncSession, team_id: str, user_id: str | None = None) -> None:
    """For one member, or for all of them. Does not commit."""
    table = Folder.__table__
    which = update(table).where(table.c.team_id == team_id)  # type: ignore[arg-type]
    if user_id is not None:
        which = which.where(table.c.user_id == user_id)
    await session.execute(which.values(team_id=None))


async def _workspace_id(session: AsyncSession, team_paper: TeamPaper) -> str | None:
    """The viewer's workspace for the team that has this paper."""
    return await session.scalar(
        select(Folder.id)
        .join(TeamFolder, TeamFolder.team_id == Folder.team_id)
        .where(TeamFolder.id == team_paper.folder_id)
        .limit(1)
    )


async def _leave_copies(session: AsyncSession, user_id: str, papers: Sequence[str]) -> None:
    """The team keeps the notes as they are now; what happens to the originals no longer shows."""
    for note in await shared_notes(session, papers):
        if note.share.user_id == user_id:
            note.share.kept = {
                "by": user_id,
                "row": {name: note.row[name] for name in _KEPT if name in note.row},
                "placed": note.placed,
                "question": note.question,
            }
            note.share.user_id = None
    await session.flush()


# Shared notes

_TABLES: dict[str, Table] = {
    "highlight": Highlight.__table__,  # type: ignore[dict-item]
    "margin_note": MarginNote.__table__,  # type: ignore[dict-item]
    "summary": Paper.__table__,  # type: ignore[dict-item]
    "answer": ChatMessage.__table__,  # type: ignore[dict-item]
}
# What members see of a note: its words and its place.
TEXT = {"highlight": "note", "margin_note": "text", "summary": "summary", "answer": "content"}
_KEPT = (*TEXT.values(), "page_number", "quote", "rects", "y")


@dataclass(frozen=True)
class SharedNote:
    share: NoteShare
    # The writer, who may have left.
    by: str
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
        ids = [s.note_id for s in shares if s.kind == kind and s.kept is None]
        if ids:
            for found_row in await session.execute(select(table).where(table.c.id.in_(ids))):
                rows[kind, found_row.id] = dict(found_row._mapping)
    found = []
    for share in shares:
        if share.kept is not None:
            kept = share.kept
            found.append(
                SharedNote(
                    share,
                    kept["by"],
                    kept["row"],
                    kept["placed"],
                    replies[share.id],
                    kept["question"],
                )
            )
            continue
        row = rows.get((share.kind, share.note_id))
        if row is None or share.user_id is None or row["user_id"] != share.user_id:
            continue  # deleted since
        if share.kind == "summary" and not row["summary"].strip():
            continue
        question = await _question(session, row) if share.kind == "answer" else None
        placed = copies.get((share.team_paper_id, share.user_id), False)
        found.append(SharedNote(share, row["user_id"], row, placed, replies[share.id], question))
    return found


@dataclass(frozen=True)
class NotedPaper:
    """A team's paper that other members have shared notes on."""

    paper: TeamPaper
    team_id: str
    team: str
    names: list[str]
    notes: int


async def noted_papers(session: AsyncSession) -> list[NotedPaper]:
    """Those in all of the viewer's teams. Only shared notes count: who has read what is private."""
    rows = (
        await session.execute(
            select(TeamPaper, Team.id, Team.name)
            .join(TeamFolder, TeamFolder.id == TeamPaper.folder_id)
            .join(Team, Team.id == TeamFolder.team_id)
            .join(TeamMember, TeamMember.team_id == Team.id)
            .where(
                TeamMember.user_id == viewer_id(),
                TeamPaper.id.in_(select(NoteShare.team_paper_id)),
            )
            .order_by(TeamPaper.created_at)
        )
    ).all()
    if not rows:
        return []
    writers: defaultdict[str, list[str]] = defaultdict(list)
    for note in await shared_notes(session, [paper.id for paper, _, _ in rows]):
        if note.by != viewer_id():
            writers[note.share.team_paper_id].append(note.by)
    known = await names(session, {by for each in writers.values() for by in each})
    return [
        NotedPaper(
            paper,
            team_id,
            team,
            [known[by] for by in dict.fromkeys(writers[paper.id])],
            len(writers[paper.id]),
        )
        for paper, team_id, team in rows
        if paper.id in writers
    ]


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
