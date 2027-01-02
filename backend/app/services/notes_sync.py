"""Keeps the reader's notes on papers, and their notebooks, up to date in Obsidian and Notion.

It goes one way, from IntuitRead. The reader connects once; after that every change in the library
is followed by a look at which notes are different now, a few seconds later. What they write or
change in Obsidian or Notion stays as it is (app.services.note_patch, app.services.notion_notes).

A paper gets a note there once the reader has written or highlighted something in it, and a notebook
once it has a title and something in it.
"""

import asyncio
import hashlib
import json
import logging
from collections import defaultdict
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path, PurePath, PurePosixPath

import httpx
from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import defer

from app.ai.private_file import write_private
from app.core.config import Settings
from app.core.viewer import LOCAL_USER_ID, acting_as, viewer_id
from app.db.models import (
    Folder,
    Highlight,
    MarginNote,
    Notebook,
    NotesConnection,
    OutsideSource,
    Paper,
    SentNote,
)
from app.providers.notion import NotionClient, NotionError
from app.services.folder_export import NotesApp, file_name, link_text, rewrite_links
from app.services.markdown_export import NoteItem, as_written, paper_items, paper_url
from app.services.notebook_markdown import NotebookLinks, Work, notebook_items
from app.services.notebooks import is_empty
from app.services.notion_notes import NotionPage
from app.services.vault import (
    FoundVault,
    NoteBusyError,
    Vault,
    VaultError,
    Written,
    is_vault,
    vaults_here,
)
from app.services.wikilinks import LinkResolver

logger = logging.getLogger(__name__)

# Long enough for a sentence to be finished, as notes are saved while they are typed.
WAIT_SECONDS = 8.0
# For the note that is being written when the app is closed.
STOP_SECONDS = 4.0
NOTION_PAGE = "IntuitRead"
NOTEBOOKS = PurePosixPath("Notebooks")
NOTION_WELCOME = (
    "Your notes on papers and your notebooks, kept up to date by IntuitRead. You can move these "
    "pages and write in them: IntuitRead only changes what it wrote itself."
)


class _StoppedError(Exception):
    """The reader disconnected, or the app is closing."""


class ConnectionProblem(Exception):  # noqa: N818 - it is told to the reader, not a bug
    """Why it can't be connected, in words for the reader."""


@dataclass
class ConnectionState:
    app: NotesApp
    # Whether it can be connected in this copy of IntuitRead, by this person.
    available: bool
    connected: bool = False
    name: str = ""
    # The page in Notion.
    url: str | None = None
    notes: int = 0
    left: int = 0
    gone: int = 0
    problem: str | None = None
    synced_at: datetime | None = None
    syncing: bool = False
    vaults: list[FoundVault] = field(default_factory=list)
    # The reader can type the folder of a vault that was not found.
    any_folder: bool = False


class Tokens:
    """The reader's Notion token, in a file that only its owner can read. Not in the database, of
    which there are backups."""

    def __init__(self, storage: Path) -> None:
        self._folder = storage / "notion"

    def of(self, user_id: str) -> str | None:
        try:
            return self._path(user_id).read_text(encoding="utf-8")
        except FileNotFoundError:
            return None

    def keep(self, user_id: str, token: str) -> None:
        write_private(self._path(user_id), token)

    def forget(self, user_id: str) -> None:
        self._path(user_id).unlink(missing_ok=True)

    def _path(self, user_id: str) -> Path:
        return self._folder / f"{user_id}.txt"


@dataclass
class _Library:
    """What the notes are made from."""

    papers: list[Paper]
    titles: dict[str, str]
    folders: dict[str, Folder]
    highlights: dict[str, list[Highlight]]
    margin_notes: dict[str, list[MarginNote]]
    notebooks: list[Notebook]
    sources: list[OutsideSource]

    def subjects(self) -> list[Paper | Notebook]:
        """What can have a note."""
        return [*self.papers, *self.notebooks]

    def has_notes(self, subject: Paper | Notebook) -> bool:
        if isinstance(subject, Notebook):
            return bool(subject.title.strip()) and not is_empty(subject.content)
        paper = subject
        return bool(
            paper.summary.strip()
            or paper.saved_note.strip()
            or self.highlights.get(paper.id)
            or self.margin_notes.get(paper.id)
        )

    def folder_of(self, subject: Paper | Notebook) -> PurePosixPath:
        if isinstance(subject, Notebook):
            return NOTEBOOKS
        folder_id = subject.folder_id
        names: list[str] = []
        while folder_id and (folder := self.folders.get(folder_id)) and len(names) < 20:
            names.insert(0, file_name(folder.name))
            folder_id = folder.parent_id
        return PurePosixPath(*names)


class NotesSync:
    def __init__(
        self,
        settings: Settings,
        sessions: async_sessionmaker[AsyncSession],
        http: httpx.AsyncClient,
        *,
        wait: float = WAIT_SECONDS,
    ) -> None:
        self._settings = settings
        self._sessions = sessions
        self._http = http
        self._wait = wait
        self._tokens = Tokens(settings.storage_dir)
        self._waiting: dict[str, asyncio.Task[None]] = {}
        # One at a time for each person and app.
        self._running: dict[tuple[str, NotesApp], asyncio.Task[None]] = {}
        self._again: set[tuple[str, NotesApp]] = set()
        self._stopping: set[tuple[str, NotesApp]] = set()

    # What the reader sees and chooses

    def available(self, app: NotesApp) -> bool:
        # A hosted copy can't reach a vault, and would hold other people's tokens.
        if self._settings.in_production:
            return False
        if app is NotesApp.NOTION:
            return True
        # The vault is of whoever's computer this is.
        return viewer_id() == LOCAL_USER_ID

    async def states(self) -> list[ConnectionState]:
        return [await self._state(app) for app in NotesApp]

    async def _state(self, app: NotesApp) -> ConnectionState:
        state = ConnectionState(app, self.available(app))
        if not state.available:
            return state
        if app is NotesApp.OBSIDIAN:
            state.vaults = await asyncio.to_thread(self._vaults)
            state.any_folder = self._settings.obsidian_anywhere
        # Before anything is read, so that what is told once it has ended is how it ended.
        state.syncing = (viewer_id(), app) in self._running
        async with self._sessions() as session:
            connection = await _connection(session, app)
            if connection is None or not connection.on:
                return state
            sent = (
                SentNote.app == app,
                SentNote.home == connection.home,
                # Without those of notebooks in the trash.
                or_(SentNote.notebook_id.is_(None), SentNote.notebook_id.in_(select(Notebook.id))),
            )
            state.notes = await _count(session, *sent, ~SentNote.gone, SentNote.fingerprint != "")
            state.gone = await _count(session, *sent, SentNote.gone)
            state.left = (
                await session.scalar(
                    select(func.coalesce(func.sum(SentNote.left), 0)).where(*sent, ~SentNote.gone)
                )
                or 0
            )
        state.connected = True
        state.name = connection.name
        state.problem = connection.problem
        state.synced_at = connection.synced_at
        if app is NotesApp.NOTION:
            state.url = _page_url(connection.home)
        return state

    def _vaults(self) -> list[FoundVault]:
        found = vaults_here() if self._settings.obsidian_anywhere else []
        shared = self._settings.obsidian_vault_dir
        if shared and is_vault(shared):
            # What the folder is called outside the container, on Windows too.
            called = (self._settings.obsidian_vault or "").replace("\\", "/").rstrip("/")
            found.append(FoundVault(PurePath(called).name or "Obsidian vault", str(shared)))
        return found

    async def connect_obsidian(self, folder: str) -> None:
        if not self.available(NotesApp.OBSIDIAN):
            raise ConnectionProblem("A vault can’t be connected in this copy of IntuitRead.")
        vaults = {vault.path: vault for vault in await asyncio.to_thread(self._vaults)}
        path = folder.strip()
        name = vaults[path].name if path in vaults else ""
        if path not in vaults:
            if not self._settings.obsidian_anywhere:
                raise ConnectionProblem("IntuitRead can’t reach that folder.")
            chosen = Path(path).expanduser()
            if not chosen.is_absolute() or not await asyncio.to_thread(is_vault, chosen):
                raise ConnectionProblem(
                    "That isn’t an Obsidian vault. Choose the folder that you open in Obsidian."
                )
            path, name = str(chosen), chosen.name
        await self._connected(NotesApp.OBSIDIAN, path, name)

    async def connect_notion(self, token: str) -> None:
        if not self.available(NotesApp.NOTION):
            raise ConnectionProblem("Notion can’t be connected in this copy of IntuitRead.")
        token = token.strip()
        if not token.isascii() or not token.isprintable() or " " in token:
            raise ConnectionProblem("That isn’t a Notion token. Copy it from Notion once more.")
        client = NotionClient(self._http, token)
        await self._stop(NotesApp.NOTION)
        try:
            name = await client.workspace()
            async with self._sessions() as session:
                before = await _connection(session, NotesApp.NOTION)
            if before and await client.is_there(before.home):
                home = before.home
            else:
                home = await client.add_page(NOTION_PAGE, icon="📚")
                welcome = {
                    "type": "paragraph",
                    "paragraph": {"rich_text": [{"text": {"content": NOTION_WELCOME}}]},
                }
                await client.add_blocks(home, [welcome], {"type": "end"})
        except NotionError as error:
            raise ConnectionProblem(str(error)) from error
        await asyncio.to_thread(self._tokens.keep, viewer_id(), token)
        await self._connected(NotesApp.NOTION, home, name)

    async def _connected(self, app: NotesApp, home: str, name: str) -> None:
        await self._stop(app)
        async with self._sessions() as session:
            connection = await _connection(session, app)
            if connection is None:
                connection = NotesConnection(app=app, home=home)
                session.add(connection)
            connection.home, connection.name = home, name[:300]
            connection.on, connection.problem, connection.synced_at = True, None, None
            await session.commit()
        self.start(app)

    async def disconnect(self, app: NotesApp) -> bool:
        """The notes stay in Obsidian or Notion. False if it wasn't connected."""
        await self._stop(app)
        async with self._sessions() as session:
            connection = await _connection(session, app)
            if connection is None:
                return False
            connection.on = False
            await session.commit()
        if app is NotesApp.NOTION:
            await asyncio.to_thread(self._tokens.forget, viewer_id())
        return True

    async def bring_back(self, app: NotesApp) -> bool:
        """Make the notes again that the reader deleted there."""
        await self._stop(app)
        async with self._sessions() as session:
            connection = await _connection(session, app)
            if connection is None or not connection.on:
                return False
            await session.execute(
                delete(SentNote).where(
                    SentNote.app == app, SentNote.home == connection.home, SentNote.gone
                )
            )
            await session.commit()
        self.start(app)
        return True

    # When

    async def carry_on(self) -> None:
        """When the app starts: what was written just before it was last closed."""
        if self._settings.in_production:
            return
        async with self._sessions() as session:
            # Everyone's, so not through the ORM (app.db.access).
            table = NotesConnection.__table__
            people = await session.scalars(select(table.c.user_id).where(table.c.on).distinct())
            for user_id in people.all():
                with acting_as(user_id):
                    self.changed()

    def changed(self) -> None:
        """Something in the viewer's library may be different now."""
        user = viewer_id()
        if self._settings.in_production or user in self._waiting:
            return

        async def later() -> None:
            await asyncio.sleep(self._wait)
            del self._waiting[user]
            self.start_all()

        self._waiting[user] = asyncio.create_task(later())

    def start_all(self) -> None:
        for app in NotesApp:
            if self.available(app):
                self.start(app)

    def start(self, app: NotesApp) -> None:
        key = (viewer_id(), app)
        if key in self._running:
            self._again.add(key)
            return

        async def run() -> None:
            try:
                await self._sync(app)
            finally:
                del self._running[key]
            if key in self._again:
                self._again.discard(key)
                self.start(app)

        self._running[key] = asyncio.create_task(run())

    async def _stop(self, app: NotesApp) -> None:
        """Between two notes, so that what was sent is known."""
        key = (viewer_id(), app)
        self._stopping.add(key)
        try:
            while task := self._running.get(key):
                await asyncio.wait([task])
        finally:
            self._stopping.discard(key)

    async def aclose(self) -> None:
        for task in self._waiting.values():
            task.cancel()
        self._stopping |= self._running.keys()
        self._again.clear()
        if running := list(self._running.values()):
            _, late = await asyncio.wait(running, timeout=STOP_SECONDS)
            for task in late:
                task.cancel()
            await asyncio.gather(*late, return_exceptions=True)

    # What

    async def _sync(self, app: NotesApp) -> None:
        async with self._sessions() as session:
            connection = await _connection(session, app)
            if connection is None or not connection.on:
                return
            try:
                library = await _library(session)
                if app is NotesApp.OBSIDIAN:
                    await self._to_obsidian(session, connection, library)
                else:
                    await self._to_notion(session, connection, library)
                connection.problem = None
                connection.synced_at = datetime.now(UTC)
            except _StoppedError:
                pass
            except (VaultError, NotionError) as error:
                connection.problem = str(error)
            except OSError as error:
                logger.warning("notes_sync.files", exc_info=True)
                connection.problem = (
                    f"The vault can’t be written to ({error.strerror or 'unknown reason'})."
                )
            except Exception:
                # What was sent is known, and the next change tries again.
                logger.exception("notes_sync.failed")
                await session.rollback()
                await session.refresh(connection)
                connection.problem = "Something went wrong in IntuitRead."
            await session.commit()

    def _go_on(self, connection: NotesConnection) -> None:
        if (connection.user_id, NotesApp(connection.app)) in self._stopping:
            raise _StoppedError

    async def _to_obsidian(
        self, session: AsyncSession, connection: NotesConnection, library: _Library
    ) -> None:
        vault = Vault(Path(connection.home))
        await asyncio.to_thread(vault.check)
        sent = await _sent(session, connection)
        used = {PurePosixPath(note.place).stem.casefold() for note in sent.values()}
        for subject in library.subjects():
            if subject.id in sent or not library.has_notes(subject):
                continue
            self._go_on(connection)
            place = await asyncio.to_thread(
                vault.choose_place,
                library.folder_of(subject),
                file_name(subject.title),
                subject.id,
                used,
            )
            used.add(PurePosixPath(place).stem.casefold())
            sent[subject.id] = _new(session, connection, subject, place)

        names = {id_: PurePosixPath(note.place).stem for id_, note in sent.items()}
        links = _obsidian_links(library, names)
        for note, items, fingerprint in self._different(library, sent, links, front_matter=True):
            self._go_on(connection)
            try:
                written: Written = await asyncio.to_thread(
                    vault.write,
                    note.place,
                    note.paper_id or note.notebook_id or "",
                    dict(note.items),
                    items,
                    new=not note.fingerprint,
                )
            except NoteBusyError:
                self.changed()
                continue
            note.place, note.items = written.place, _in_order(written.items, items)
            note.left, note.gone = written.left, written.gone
            note.fingerprint = fingerprint
            await session.commit()

    async def _to_notion(
        self, session: AsyncSession, connection: NotesConnection, library: _Library
    ) -> None:
        token = await asyncio.to_thread(self._tokens.of, viewer_id())
        if token is None:
            raise NotionError("The token is gone. Make a new one and connect again.")
        client = NotionClient(self._http, token)
        sent = await _sent(session, connection)
        missing = [s for s in library.subjects() if s.id not in sent and library.has_notes(s)]
        if missing and not await client.is_there(connection.home):
            raise NotionError(
                "The page “IntuitRead” in Notion was deleted, or the token can’t reach it. "
                "Restore it in Notion, or connect again to start a new one."
            )
        for subject in missing:
            # All of them first, so that notes can link to each other.
            self._go_on(connection)
            page = await client.add_page(subject.title, parent=connection.home)
            sent[subject.id] = _new(session, connection, subject, page)
            await session.commit()

        links = _notion_links(library, {id_: note.place for id_, note in sent.items()}, self._url)
        for note, items, fingerprint in self._different(library, sent, links, front_matter=False):
            self._go_on(connection)
            if not await client.is_there(note.place):
                note.gone, note.left = True, 0
            else:
                known = json.loads(json.dumps(note.items))
                page_there = NotionPage(client, note.place, known, self._url)
                try:
                    # The title is the page's own.
                    note.left = await page_there.write([i for i in items if i.key != "title"])
                finally:
                    note.items = _in_order(known, items)
                    await session.commit()
            note.fingerprint = fingerprint
            await session.commit()

    @property
    def _url(self) -> str:
        return self._settings.link_base

    def _different(
        self,
        library: _Library,
        sent: dict[str, SentNote],
        links: "_Links",
        *,
        front_matter: bool,
    ) -> list[tuple[SentNote, list[NoteItem], str]]:
        """The notes that are not as they were written last."""
        found = []
        works: dict[str, Work] = {paper.id: paper for paper in library.papers}
        works.update({source.id: source for source in library.sources})
        in_notebooks = NotebookLinks(
            self._url,
            works,
            frozenset(library.titles),
            links.to_paper,
            {each.id: each.title for each in library.subjects() if isinstance(each, Notebook)},
            rich=front_matter,
        )
        for subject in library.subjects():
            note = sent.get(subject.id)
            if note is None or note.gone:
                continue
            if isinstance(subject, Notebook):
                items = notebook_items(
                    subject, in_notebooks, _as_written(note), front_matter=front_matter
                )
            else:
                items = paper_items(
                    subject,
                    library.highlights.get(subject.id, ()),
                    library.margin_notes.get(subject.id, ()),
                    links.in_text,
                    app_url=self._url,
                    front_matter=front_matter,
                )
            fingerprint = _fingerprint(items)
            if fingerprint != note.fingerprint:
                found.append((note, items, fingerprint))
        return found


async def _connection(session: AsyncSession, app: NotesApp) -> NotesConnection | None:
    found: NotesConnection | None = await session.scalar(
        select(NotesConnection).where(NotesConnection.app == app)
    )
    return found


async def _count(session: AsyncSession, *where: object) -> int:
    query = select(func.count()).select_from(SentNote).where(*where)  # type: ignore[arg-type]
    return await session.scalar(query) or 0


async def _sent(session: AsyncSession, connection: NotesConnection) -> dict[str, SentNote]:
    rows = await session.scalars(
        select(SentNote).where(SentNote.app == connection.app, SentNote.home == connection.home)
    )
    return {note.paper_id or note.notebook_id or "": note for note in rows}


def _in_order[Written](
    written: dict[str, Written], items: Sequence[NoteItem]
) -> dict[str, Written]:
    """As the items stand in the note, which is how the blocks of a notebook are told apart."""
    order = {item.key: index for index, item in enumerate(items)}
    return dict(sorted(written.items(), key=lambda pair: order.get(pair[0], len(order))))


def _as_written(note: SentNote) -> list[tuple[str, str]]:
    """The items of a note as they were last written there."""
    return [
        (key, written["markdown"] if isinstance(written, dict) else written)
        for key, written in note.items.items()
    ]


def _new(
    session: AsyncSession, connection: NotesConnection, subject: Paper | Notebook, place: str
) -> SentNote:
    note = SentNote(
        paper_id=subject.id if isinstance(subject, Paper) else None,
        notebook_id=subject.id if isinstance(subject, Notebook) else None,
        app=connection.app,
        home=connection.home,
        place=place,
        items={},
        fingerprint="",
        left=0,
        gone=False,
    )
    session.add(note)
    return note


async def _library(session: AsyncSession) -> _Library:
    # Oldest first, so that of two papers with one title the same one keeps the plain name.
    papers = await session.scalars(
        select(Paper).order_by(Paper.created_at, Paper.id).options(defer(Paper.abstract))
    )
    highlights: defaultdict[str, list[Highlight]] = defaultdict(list)
    for highlight in await session.scalars(select(Highlight).options(defer(Highlight.rects))):
        highlights[highlight.paper_id].append(highlight)
    margin_notes: defaultdict[str, list[MarginNote]] = defaultdict(list)
    for note in await session.scalars(select(MarginNote)):
        margin_notes[note.paper_id].append(note)
    found = list(papers.all())
    return _Library(
        papers=found,
        titles={paper.id: paper.title for paper in found},
        folders={folder.id: folder for folder in await session.scalars(select(Folder))},
        highlights=highlights,
        margin_notes=margin_notes,
        notebooks=list(
            await session.scalars(select(Notebook).order_by(Notebook.created_at, Notebook.id))
        ),
        sources=list(await session.scalars(select(OutsideSource))),
    )


@dataclass(frozen=True)
class _Links:
    # Rewrites the [[links]] that the reader wrote in a note on a paper.
    in_text: Callable[[str], str]
    # To the note on a paper, by its id, with these words.
    to_paper: Callable[[str, str], str]


def _obsidian_links(library: _Library, names: dict[str, str]) -> _Links:
    resolver = LinkResolver(library.titles.items())

    def link(target: str, label: str | None, _: str) -> str:
        paper_id = resolver.resolve(target)
        # One without a note yet gets this name when it has.
        name = names.get(paper_id or "") or file_name(library.titles.get(paper_id or "", target))
        return f"[[{name}|{label}]]" if label else f"[[{name}]]"

    def to_paper(paper_id: str, words: str) -> str:
        # Following a link to a note that isn't there would make an empty one.
        return f"[[{names[paper_id]}|{words}]]" if paper_id in names else as_written(words)

    return _Links(lambda text: rewrite_links(text, link), to_paper)


def _notion_links(library: _Library, pages: dict[str, str], app_url: str) -> _Links:
    resolver = LinkResolver(library.titles.items())

    def link(target: str, label: str | None, written: str) -> str:
        paper_id = resolver.resolve(target)
        if paper_id is None:
            return written
        return to_paper(paper_id, label or library.titles[paper_id])

    def to_paper(paper_id: str, words: str) -> str:
        page = pages.get(paper_id)
        address = _page_url(page) if page else paper_url(app_url, paper_id)
        return f"[{link_text(words)}]({address})"

    return _Links(lambda text: rewrite_links(text, link), to_paper)


def _page_url(page_id: str) -> str:
    return f"https://www.notion.so/{page_id.replace('-', '')}"


def _fingerprint(items: Sequence[NoteItem]) -> str:
    written = json.dumps([[item.key, item.markdown] for item in items])
    return hashlib.sha256(written.encode()).hexdigest()
