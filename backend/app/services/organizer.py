"""Does what a reader asks for in a chat: sorts papers into folders, puts them on a reading map,
adds papers from outside the library.

The model is shown the library with a number for everything in it, and answers with a list of
changes by those numbers, so it can't touch anything that is not there. The app makes them at once,
says what it did in its own words and not the model's, and keeps what is needed to undo them.
What it deletes is kept for a while, so that this can be undone too.

No chat reaches this for now. It was taken out of the app on Dec 30, 2026, and may come back:
reverting the commit that added this note connects it again.
"""

import re
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.base import (
    AIProviderError,
    Change,
    ChangeKind,
    Explainer,
    OrganizeDraft,
    OrganizePaper,
    OrganizeRequest,
)
from app.db.models import Folder, ListMessage, Paper, ReadingMap, ReviewPaper, WebLink
from app.services.add_paper import ADD_FAILURES, add_from_link
from app.services.deleted_items import DeletedItems
from app.services.details_lookup import DetailsLookup
from app.services.folders import descendants
from app.services.importer import LinkImporter
from app.services.literature_review import clean_queries
from app.services.literature_search import LiteratureSearch, SearchUnavailableError, Years
from app.services.paper_check import CheckedPaper, from_record, normalize_title
from app.services.storage import PdfStorage

# Papers fetched from outside for one message. Each is a download, one after the other.
MAX_ADDED = 20
MAX_MAP_PAPERS = 50
MAX_SEARCHES = 5
MAX_FOUND = 40
NAME_CHARS = 120
TOPIC_CHARS = 300
STATUSES = {"not_started": "not started", "in_progress": "in progress", "read": "read"}

_MARKDOWN = re.compile(r"[\[\]()$*_`\\<>|]")
_REFERENCES = re.compile(r"\[\s*([PSWFMN]\d+(?:\s*(?:,|;|and|&)\s*[PSWFMN]\d+)*)\s*\](?!\()")
_REFERENCE = re.compile(r"[PSWFMN]\d+")
_PAPER_LINK = re.compile(r"\[[^\]]*\]\(paper:([A-Za-z0-9_-]+)\)")
_CITE_LINK = re.compile(r"\[([^\]]*)\]\(cite:\d+\)")

StepWatcher = Callable[[str], None]
SearchWatcher = Callable[[list[str]], None]


@dataclass
class Outside:
    """A paper that is not one of the library's own entries, but may be added to it."""

    paper: CheckedPaper
    review_paper_id: str | None = None
    facts: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class Here:
    """Where the reader asks from. All empty: the whole library."""

    folder_id: str | None = None
    map_id: str | None = None
    paper_id: str | None = None
    review: str | None = None


@dataclass
class Organized:
    answer: str
    # What the chat message keeps (see ``Work.record``), or None when nothing was changed.
    changes: dict[str, Any] | None
    # Papers that were wanted but can't be fetched, for the reader to get by hand.
    papers: list[CheckedPaper]
    searched: list[str] = field(default_factory=list)
    failed: list[str] = field(default_factory=list)

    @property
    def extra(self) -> dict[str, Any]:
        extra: dict[str, Any] = {}
        if self.changes:
            extra["changes"] = self.changes
        if self.searched:
            extra |= {"searched": self.searched, "search_failed": self.failed}
        return extra


def plural(count: int, noun: str = "paper") -> str:
    return f"{count} {noun}" if count == 1 else f"{count} {noun}s"


def _quoted(name: str) -> str:
    return f"\u201c{name}\u201d"


class Library:
    """Everything in the library, by the number the model knows it by."""

    def __init__(
        self,
        papers: Sequence[Paper],
        links: Sequence[WebLink],
        folders: Sequence[Folder],
        maps: Sequence[ReadingMap],
        outside: Sequence[Outside],
    ) -> None:
        self.papers = list(papers)
        self.links = list(links)
        self.folders = list(folders)
        self.maps = list(maps)
        self.outside = list(outside)
        self.alive = {item.id for _, items in self._lettered() for item in items}
        self._numbers = {
            item.id: f"{letter}{n}"
            for letter, items in self._lettered()
            for n, item in enumerate(items, 1)
        }

    def _lettered(self) -> list[tuple[str, Sequence[Paper | WebLink | Folder | ReadingMap]]]:
        return [("P", self.papers), ("W", self.links), ("F", self.folders), ("M", self.maps)]

    async def refresh(self, session: AsyncSession) -> None:
        """Read everything again, as the reader may have changed it while the AI worked. What is
        deleted keeps its number, but is no longer ``alive``."""
        fresh = {"populate_existing": True}
        papers = await session.scalars(select(Paper).execution_options(**fresh))
        links = await session.scalars(select(WebLink).execution_options(**fresh))
        folders = await session.scalars(select(Folder).execution_options(**fresh))
        maps = await session.scalars(select(ReadingMap).execution_options(**fresh))
        self.alive = {p.id for p in papers} | {w.id for w in links}
        self.alive |= {f.id for f in folders} | {m.id for m in maps}

    @classmethod
    async def load(cls, session: AsyncSession, outside: Sequence[Outside]) -> "Library":
        papers = await session.scalars(select(Paper).order_by(Paper.created_at, Paper.id))
        links = await session.scalars(select(WebLink).order_by(WebLink.created_at, WebLink.id))
        folders = await session.scalars(select(Folder).order_by(Folder.created_at, Folder.id))
        maps = await session.scalars(
            select(ReadingMap).order_by(ReadingMap.created_at, ReadingMap.id)
        )
        library = cls(papers.all(), links.all(), folders.all(), maps.all(), [])
        library.add_outside(outside)
        return library

    def add_outside(self, papers: Sequence[Outside]) -> None:
        """Leaves out papers listed before, and marks those the library has. (By exact IDs and
        titles: a review's hundreds of papers can't each be compared with every title.)"""
        owners: dict[str, str] = {}
        for paper in self.papers:
            for key in _keys(paper.arxiv_id, paper.doi, paper.title):
                owners.setdefault(key, paper.id)
        listed = {key for o in self.outside for key in _keys_of(o.paper)}
        for one in papers:
            keys = _keys_of(one.paper)
            if listed & set(keys):
                continue
            listed |= set(keys)
            owner = next((owners[key] for key in keys if key in owners), None)
            if owner and not one.review_paper_id:
                continue  # it has a number as a paper of the library
            one.paper = one.paper.model_copy(update={"library_paper_id": owner})
            self.outside.append(one)

    def number(self, item_id: str) -> str:
        return self._numbers.get(item_id, "")

    def _inside(self, folder_id: str | None) -> str:
        kept: list[Paper | WebLink] = [*self.papers, *self.links]
        items = [i for i in kept if i.folder_id == folder_id]
        return ", ".join(self.number(i.id) for i in items) or "empty"

    def state(self, here: Here) -> str:
        """What often changes: where everything is."""
        lines = ["Folders:"]

        def tree(parent: str | None, depth: int) -> None:
            for folder in self.folders:
                if folder.parent_id == parent and depth < 50:
                    number = self.number(folder.id)
                    inside = self._inside(folder.id)
                    lines.append(f"{'  ' * depth}[{number}] {folder.name}: {inside}")
                    tree(folder.id, depth + 1)

        tree(None, 0)
        if not self.folders:
            lines.append("none yet")
        lines.append(f"In no folder: {self._inside(None)}")
        lines.append("Reading maps, each in reading order:")
        for reading_map in self.maps:
            order = ", ".join(filter(None, map(self.number, map_paper_ids(reading_map))))
            folder = self.number(reading_map.folder_id or "")
            place = f" (goes with folder {folder})" if folder else ""
            number = self.number(reading_map.id)
            lines.append(f"[{number}] {reading_map.topic}{place}: {order or 'empty'}")
        if not self.maps:
            lines.append("none yet")
        for status, label in (("read", "Read"), ("in_progress", "In progress")):
            numbers = [self.number(p.id) for p in self.papers if p.reading_status == status]
            lines.append(f"{label}: {', '.join(numbers) or 'none'}")
        lines.append(f"The reader is {self._place(here)}.")
        return "\n".join(lines)

    def _place(self, here: Here) -> str:
        if here.folder_id:
            return f"in folder [{self.number(here.folder_id)}]"
        if here.map_id:
            return f"looking at reading map [{self.number(here.map_id)}]"
        if here.paper_id:
            return f"reading [{self.number(here.paper_id)}]"
        if here.review:
            return (
                f"looking at a literature review on {here.review!r}. Its results are in <outside>, "
                "best rated first"
            )
        return "looking at the whole library"

    def for_model(self) -> list[OrganizePaper]:
        return [OrganizePaper(p.title, p.authors, p.year, p.abstract or "") for p in self.papers]

    def outside_for_model(self) -> list[OrganizePaper]:
        listed = []
        for one in self.outside:
            owner = one.paper.library_paper_id
            facts = [*one.facts]
            if owner:
                facts.append(f"in the library as {self.number(owner)}")
            elif not one.paper.link:
                facts.append("no open copy, so it can't be added")
            if one.paper.retracted:
                facts.append("RETRACTED by the journal")
            listed.append(
                OrganizePaper(one.paper.title, one.paper.authors, one.paper.year, facts=facts)
            )
        return listed

    def plain(self, text: str) -> str:
        """The chat so far, with its links to papers as their numbers here."""
        reviewed = {o.review_paper_id: f"S{n}" for n, o in enumerate(self.outside, 1)}

        def named(match: re.Match[str]) -> str:
            number = self.number(match.group(1)) or reviewed.get(match.group(1))
            return f"[{number}]" if number else "(a paper no longer here)"

        return _CITE_LINK.sub(r"\1", _PAPER_LINK.sub(named, text))


def suggested(messages: Sequence[ListMessage]) -> list[Outside]:
    """The papers suggested in a chat, the latest first."""
    return [
        Outside(CheckedPaper.model_validate(paper), facts=["suggested in this conversation"])
        for message in reversed(messages)
        for paper in message.papers
    ]


def chat_so_far(messages: Sequence[ListMessage]) -> str:
    turns = []
    for message in messages:
        text = message.content.strip()
        if message.papers:
            text += f"\n(Suggested: {'; '.join(str(p.get('title')) for p in message.papers)})"
        changes = message.extra.get("changes")
        if changes and changes["done"]:
            undone = ", then undone by the reader" if changes["undone"] else ""
            made = "; ".join(f"{d['text']}: {', '.join(d['titles'])}" for d in changes["done"])
            text += f"\n(Changes made{undone}: {made})"
        turns.append(f"{'Reader' if message.role == 'user' else 'You'}: {text}")
    return "\n\n".join(turns)


def _keys(arxiv_id: str | None, doi: str | None, title: str) -> list[str]:
    name = normalize_title(title)
    keys = [f"arxiv:{arxiv_id.lower()}" if arxiv_id else "", f"doi:{doi.lower()}" if doi else ""]
    return [key for key in (*keys, f"title:{name}" if name else "") if key]


def _keys_of(paper: CheckedPaper) -> list[str]:
    return _keys(paper.arxiv_id, paper.doi, paper.title)


def map_paper_ids(reading_map: ReadingMap) -> list[str]:
    return [str(item["paper_id"]) for item in reading_map.items]


class Work:
    """The changes for one message, as they are made."""

    def __init__(
        self,
        session: AsyncSession,
        library: Library,
        here: Here,
        add: Callable[[str, str | None], Awaitable[tuple[Paper, bool]]],
        delete: Callable[[Paper | WebLink | ReadingMap | Folder], Awaitable[str]],
        on_step: StepWatcher,
    ) -> None:
        self._session = session
        self._library = library
        self._here = here
        self._add = add
        self._delete = delete
        self._on_step = on_step
        alive = library.alive
        self._papers = {library.number(p.id): p for p in library.papers if p.id in alive}
        self._links = {library.number(w.id): w for w in library.links if w.id in alive}
        self._folders = {library.number(f.id): f for f in library.folders if f.id in alive}
        self._maps = {library.number(m.id): m for m in library.maps if m.id in alive}
        self._outside = {f"S{n}": o for n, o in enumerate(library.outside, 1)}
        self._by_id = {p.id: p for p in self._papers.values()}
        # What was deleted, by number, for an answer that still names it.
        self._gone: dict[str, str] = {}
        self._failed: set[str] = set()
        self._added = 0
        self._to_add = 0
        self.done: list[dict[str, Any]] = []
        self.problems: list[str] = []
        self.undo: list[dict[str, Any]] = []
        # Papers that could not be added.
        self.unfetched: list[CheckedPaper] = []

    @property
    def record(self) -> dict[str, Any] | None:
        if not self.done and not self.problems:
            return None
        return {
            "done": self.done,
            "problems": list(dict.fromkeys(self.problems)),
            "undo": self.undo,
            "undone": False,
        }

    async def make(self, changes: Sequence[Change]) -> None:
        wanted = [name for c in changes for name in map(_reference, c.items) if name[:1] == "S"]
        self._to_add = len(
            {
                name
                for name in wanted
                if (o := self._outside.get(name)) and o.paper.link and not o.paper.library_paper_id
            }
        )
        for change in changes:
            await self._make(change)
            await self._session.commit()

    async def _make(self, change: Change) -> None:
        kind = change.kind
        if kind is ChangeKind.CREATE_FOLDER:
            await self._create_folder(change)
        elif kind is ChangeKind.RENAME_FOLDER:
            if folder := self._folder(change.target):
                name = _name(change.name, NAME_CHARS)
                if name and name != folder.name:
                    self._say(f"Renamed the folder {_quoted(folder.name)} to {_quoted(name)}")
                    self._set(folder, "folder", "name", name)
        elif kind is ChangeKind.MOVE_FOLDER:
            self._move_folder(change)
        elif kind is ChangeKind.DELETE_FOLDER:
            await self._delete_folder(change)
        elif kind is ChangeKind.MOVE:
            await self._move(change)
        elif kind is ChangeKind.DELETE:
            await self._delete_items(change)
        elif kind is ChangeKind.CREATE_MAP:
            await self._create_map(change)
        elif kind is ChangeKind.RENAME_MAP:
            if reading_map := self._map(change.target):
                name = _name(change.name, TOPIC_CHARS)
                if name and name != reading_map.topic:
                    self._say(f"Renamed the map {_quoted(reading_map.topic)} to {_quoted(name)}")
                    self._set(reading_map, "map", "topic", name)
        elif kind in (ChangeKind.ADD_TO_MAP, ChangeKind.REMOVE_FROM_MAP, ChangeKind.REORDER_MAP):
            await self._change_map(change)
        elif kind is ChangeKind.SET_STATUS:
            await self._set_status(change)
        else:
            await self._decide(change)

    # Folders

    async def _create_folder(self, change: Change) -> None:
        name = _name(change.name, NAME_CHARS)
        parent = self._folder(change.into) if change.into else None
        if not name or (change.into and parent is None):
            return
        parent_id = parent.id if parent else None
        label = _reference(change.target)
        for folder in self._folders.values():
            if folder.parent_id == parent_id and folder.name.lower() == name.lower():
                self._folders[label or "new"] = folder  # it is there already
                return
        folder = Folder(name=name, parent_id=parent_id)
        self._session.add(folder)
        await self._session.flush()
        self._folders[label or f"new{len(self._folders)}"] = folder
        where = f" in {_quoted(parent.name)}" if parent else ""
        self._say(f"Made the folder {_quoted(name)}{where}", folder=folder)
        self.undo.append({"op": "made", "what": "folder", "id": folder.id})

    def _move_folder(self, change: Change) -> None:
        folder = self._folder(change.target)
        parent = self._folder(change.into) if change.into else None
        if folder is None or (change.into and parent is None):
            return
        parent_id = parent.id if parent else None
        if folder.parent_id == parent_id:
            return
        folders = list({f.id: f for f in self._folders.values()}.values())
        if parent and parent.id in {folder.id, *descendants(folders, folder.id)}:
            self.problems.append(f"{_quoted(folder.name)} can\u2019t go inside itself.")
            return
        where = f"into {_quoted(parent.name)}" if parent else "to the top level"
        self._say(f"Moved the folder {_quoted(folder.name)} {where}", folder=folder)
        self._set(folder, "folder", "parent_id", parent_id)

    async def _delete_folder(self, change: Change) -> None:
        folder = self._folder(change.target)
        if folder is None:
            return
        await self._session.flush()
        name = _quoted(folder.name)
        if not await folder_is_empty(self._session, folder.id):
            self.problems.append(f"{name} was not deleted, as it is not empty.")
            return
        if folder.id == self._here.folder_id:
            self.problems.append(
                f"{name} is empty now. It was not deleted, as this chat belongs to it. Ask for it "
                "in All papers."
            )
            return
        for reading_map in {m.id: m for m in self._maps.values()}.values():
            if reading_map.folder_id == folder.id:
                self._set(reading_map, "map", "folder_id", None)
        await self._session.flush()
        await self._remove(folder, folder.name)
        self._folders = {key: f for key, f in self._folders.items() if f.id != folder.id}
        self._say(f"Deleted the empty folder {name}")

    async def _delete_items(self, change: Change) -> None:
        papers: list[str] = []
        websites: list[str] = []
        for name in dict.fromkeys(map(_reference, change.items)):
            if name in self._gone:
                continue
            if link := self._links.get(name):
                title = link.title or link.url
                websites.append(title)
                await self._remove(link, title)
                del self._links[name]
            elif name[:1] in ("M", "N") and (reading_map := self._maps.get(name)):
                title = _quoted(reading_map.topic)
                if reading_map.id == self._here.map_id:
                    self.problems.append(
                        f"The map {title} was not deleted, as this chat belongs to it. Ask for it "
                        "in All papers."
                    )
                    continue
                await self._remove(reading_map, reading_map.topic)
                del self._maps[name]
                self._say(f"Deleted the map {title}. Its papers stay in your library")
            elif found := self._known([name]):
                paper, title = found[0], found[0].title
                if paper.id == self._here.paper_id:
                    self.problems.append(
                        f"{_quoted(title)} was not deleted, as it is open here and this chat "
                        "belongs to it. Ask for it in All papers."
                    )
                    continue
                papers.append(title)
                await self._remove(paper, title)
                self._papers = {n: p for n, p in self._papers.items() if p.id != paper.id}
                self._by_id.pop(paper.id, None)
            else:
                continue
            self._gone[name] = title
        if papers:
            whose = "its" if len(papers) == 1 else "their"
            self._say(f"Deleted {plural(len(papers))} with {whose} notes and highlights", papers)
        if websites:
            self._say(f"Deleted {plural(len(websites), 'website')}", websites)

    async def _remove(self, item: Paper | WebLink | ReadingMap | Folder, name: str) -> None:
        await self._session.flush()
        self.undo.append({"op": "deleted", "key": await self._delete(item), "name": name})

    async def _move(self, change: Change) -> None:
        folder = self._folder(change.into) if change.into else None
        if change.into and folder is None:
            return
        folder_id = folder.id if folder else None
        place = _quoted(folder.name) if folder else "Unfiled"
        moved, added = [], []
        for name in dict.fromkeys(map(_reference, change.items)):
            link = self._links.get(name)
            if link is not None:
                if link.folder_id != folder_id:
                    self._set(link, "website", "folder_id", folder_id)
                    moved.append(link.title or link.url)
                continue
            paper, new = await self._paper(name, folder_id)
            if paper is None:
                continue
            if new:
                added.append(paper.title)
            elif paper.folder_id != folder_id:
                self._set(paper, "paper", "folder_id", folder_id)
                moved.append(paper.title)
        if moved:
            websites = sum(name in self._links for name in map(_reference, change.items))
            what = plural(len(moved), "item" if websites else "paper")
            self._say(f"Moved {what} to {place}", moved, folder=folder)
        if added:
            self._say(f"Added {plural(len(added))} to {place}", added, folder=folder)

    # Reading maps

    async def _create_map(self, change: Change) -> None:
        topic = _name(change.name, TOPIC_CHARS)
        folder = self._folder(change.into) if change.into else None
        if not topic or (change.into and folder is None):
            return
        papers = await self._papers_of(change.items, folder.id if folder else None)
        if not papers:
            self.problems.append(f"The map {_quoted(topic)} was not made, as it has no papers.")
            return
        papers = self._that_fit(papers, 0, topic)
        reading_map = ReadingMap(
            topic=topic, folder_id=folder.id if folder else None, items=[_item(p) for p in papers]
        )
        self._session.add(reading_map)
        await self._session.flush()
        self._maps[_reference(change.target) or f"new{len(self._maps)}"] = reading_map
        self._say(
            f"Made the reading map {_quoted(topic)} with {plural(len(papers))}",
            [p.title for p in papers],
            reading_map=reading_map,
        )
        ids = [p.id for p in papers]
        self.undo.append(
            {"op": "made", "what": "map", "id": reading_map.id, "topic": topic, "papers": ids}
        )

    async def _change_map(self, change: Change) -> None:
        reading_map = self._map(change.target)
        if reading_map is None:
            return
        items = [dict(i) for i in reading_map.items if i["paper_id"] in self._by_id]
        before = [i["paper_id"] for i in items]
        name = _quoted(reading_map.topic)
        if change.kind is ChangeKind.ADD_TO_MAP:
            papers = await self._papers_of(change.items, reading_map.folder_id)
            if change.position < 1:  # one that is there already stays where it is
                papers = [p for p in papers if p.id not in before]
            new = [p for p in papers if p.id not in before]
            fit = {p.id for p in self._that_fit(new, len(items), reading_map.topic)} | set(before)
            papers = [p for p in papers if p.id in fit]
            own = {i["paper_id"]: i for i in items}
            taken = {p.id for p in papers}
            rest = [i for i in items if i["paper_id"] not in taken]
            at = change.position - 1 if change.position > 0 else len(rest)
            items = [*rest[:at], *(own.get(p.id) or _item(p) for p in papers), *rest[at:]]
            titles = [p.title for p in new]
            text = f"Added {plural(len(new))} to the map {name}"
        elif change.kind is ChangeKind.REMOVE_FROM_MAP:
            gone = {p.id for p in self._known(change.items)} & set(before)
            items = [i for i in items if i["paper_id"] not in gone]
            titles = [self._by_id[i].title for i in before if i in gone]
            text = f"Took {plural(len(gone))} off the map {name}"
        else:
            order = {p.id: n for n, p in enumerate(self._known(change.items))}
            items.sort(key=lambda i: order.get(i["paper_id"], len(order)))
            titles, text = [], ""
        after = [i["paper_id"] for i in items]
        if after == before:
            return
        if not titles:
            text = f"Changed the reading order of the map {name}"
        self.undo.append(
            {"op": "map_papers", "id": reading_map.id, "before": reading_map.items, "after": after}
        )
        reading_map.items = items
        self._say(text, titles, reading_map=reading_map)

    def _that_fit(self, papers: list[Paper], there: int, topic: str) -> list[Paper]:
        room = max(0, MAX_MAP_PAPERS - there)
        if len(papers) > room:
            self.problems.append(
                f"A map holds {MAX_MAP_PAPERS} papers, so {plural(len(papers) - room)} did not fit "
                f"on {_quoted(topic)}."
            )
        return papers[:room]

    # Papers

    async def _set_status(self, change: Change) -> None:
        if change.status not in STATUSES:
            return
        changed = []
        for paper in self._known(change.items):
            if paper.reading_status != change.status:
                self._set(paper, "paper", "reading_status", change.status)
                changed.append(paper.title)
        if changed:
            self._say(f"Marked {plural(len(changed))} as {STATUSES[change.status]}", changed)

    async def _decide(self, change: Change) -> None:
        changed = []
        for name in dict.fromkeys(map(_reference, change.items)):
            outside = self._outside.get(name)
            if outside is None or outside.review_paper_id is None:
                continue
            row = await self._session.get(ReviewPaper, outside.review_paper_id)
            if row is not None and row.decision != change.kind.value:
                self._set(row, "review_paper", "decision", change.kind.value)
                changed.append(outside.paper.title)
        if changed:
            verb = "Kept" if change.kind is ChangeKind.KEEP else "Skipped"
            self._say(f"{verb} {plural(len(changed))} in the review", changed)

    async def _papers_of(self, items: Sequence[str], folder_id: str | None) -> list[Paper]:
        """The papers named, with those from outside added to the library."""
        found: dict[str, Paper] = {}
        added = []
        for name in dict.fromkeys(map(_reference, items)):
            paper, new = await self._paper(name, folder_id)
            if paper is not None:
                found.setdefault(paper.id, paper)
                if new:
                    added.append(paper.title)
        if added:
            folder = next((f for f in self._folders.values() if f.id == folder_id), None)
            place = f", in {_quoted(folder.name)}" if folder else ""
            self._say(f"Added {plural(len(added))} to your library{place}", added, folder=folder)
        return list(found.values())

    async def _paper(self, name: str, folder_id: str | None) -> tuple[Paper | None, bool]:
        """A paper by its number, and whether it was only now added, in the folder."""
        if name in self._papers:
            return self._papers[name], False
        outside = self._outside.get(name)
        if name in self._failed:
            return None, False
        if outside is None:
            self._unknown()
            return None, False
        wanted = outside.paper
        if wanted.library_paper_id in self._by_id:
            return self._by_id[wanted.library_paper_id], False
        title = _quoted(wanted.title)
        if not wanted.link:
            self._fail(name, f"{title} was not added: it has no open copy to fetch.")
            return None, False
        if self._added >= MAX_ADDED:
            self._failed.add(name)
            self.problems.append(
                f"Stopped after adding {MAX_ADDED} papers. Ask again to add the rest."
            )
            return None, False
        self._added += 1
        self._on_step(
            f"Adding paper {self._added} of {min(self._to_add, MAX_ADDED)}: {wanted.title}"
        )
        await self._session.commit()  # hold no database connection while the PDF downloads
        try:
            paper, new = await self._add(wanted.link, folder_id)
        except ADD_FAILURES as error:
            self._fail(name, f"{title} was not added: {error}")
            return None, False
        self._papers[name] = paper
        self._by_id[paper.id] = paper
        if new:
            self.undo.append({"op": "added", "id": paper.id})
        return paper, new

    def _fail(self, name: str, problem: str) -> None:
        self._failed.add(name)
        self.problems.append(problem)
        self.unfetched.append(self._outside[name].paper)

    def _known(self, items: Sequence[str]) -> list[Paper]:
        """The papers named that are in the library already."""
        found = []
        for name in dict.fromkeys(map(_reference, items)):
            outside = self._outside.get(name)
            owner = outside.paper.library_paper_id if outside else None
            paper = self._papers.get(name) or self._by_id.get(owner or "")
            if paper is None:
                self._unknown()
            elif paper not in found:
                found.append(paper)
        return found

    # Shared

    def _folder(self, reference: str) -> Folder | None:
        folder = self._folders.get(_reference(reference))
        if folder is None:
            self._unknown()
        return folder

    def _map(self, reference: str) -> ReadingMap | None:
        reading_map = self._maps.get(_reference(reference))
        if reading_map is None:
            self._unknown()
        return reading_map

    def _unknown(self) -> None:
        self.problems.append(
            "Part of this was left out: it named something that is not in your library."
        )

    def _set(
        self, row: Folder | Paper | WebLink | ReadingMap | ReviewPaper, what: str, key: str, to: Any
    ) -> None:
        self.undo.append(
            {"op": "set", "what": what, "id": row.id, "field": key,
             "before": getattr(row, key), "after": to}
        )  # fmt: skip
        setattr(row, key, to)

    def _say(
        self,
        text: str,
        titles: Sequence[str] = (),
        *,
        folder: Folder | None = None,
        reading_map: ReadingMap | None = None,
    ) -> None:
        self.done.append(
            {
                "text": text,
                "titles": list(titles),
                "folder_id": folder.id if folder else None,
                "map_id": reading_map.id if reading_map else None,
            }
        )

    def linked(self, text: str) -> str:
        """The model's text with names for its numbers: a paper of the library as a link."""

        def name(number: str) -> str:
            if paper := self._papers.get(number):
                return f"[{_MARKDOWN.sub('', paper.title)}](paper:{paper.id})"
            if number in self._gone:
                return _MARKDOWN.sub("", self._gone[number])
            if outside := self._outside.get(number):
                return _MARKDOWN.sub("", outside.paper.title)
            if link := self._links.get(number):
                return _MARKDOWN.sub("", link.title or link.url)
            if folder := self._folders.get(number):
                return _quoted(_MARKDOWN.sub("", folder.name))
            if reading_map := self._maps.get(number):
                return _quoted(_MARKDOWN.sub("", reading_map.topic))
            return ""

        def named(match: re.Match[str]) -> str:
            return ", ".join(filter(None, map(name, _REFERENCE.findall(match.group(1)))))

        return _REFERENCES.sub(named, text).strip()


def _reference(text: str) -> str:
    return text.strip().strip("[]").strip().upper()


def _name(text: str, limit: int) -> str:
    return " ".join(text.split())[:limit].strip()


def _item(paper: Paper) -> dict[str, Any]:
    return {"paper_id": paper.id, "reason": ""}


async def folder_is_empty(session: AsyncSession, folder_id: str) -> bool:
    for column in (Paper.folder_id, WebLink.folder_id, Folder.parent_id):
        if await session.scalar(select(func.count()).where(column == folder_id)):
            return False
    return True


async def has_chat(session: AsyncSession, condition: Any) -> bool:
    return bool(await session.scalar(select(func.count(ListMessage.id)).where(condition)))


class Organizer:
    def __init__(
        self,
        explainer: Explainer,
        search: LiteratureSearch,
        importer: LinkImporter,
        storage: PdfStorage,
        details: DetailsLookup,
        deleted: DeletedItems,
        discard: Callable[[AsyncSession, Paper], Awaitable[None]],
    ) -> None:
        self._explainer = explainer
        self._search = search
        self._importer = importer
        self._storage = storage
        self._details = details
        self._deleted = deleted
        self._discard = discard

    async def run(
        self,
        session: AsyncSession,
        question: str,
        here: Here,
        *,
        conversation: str = "",
        outside: Sequence[Outside] = (),
        years: Years = (None, None),
        on_step: StepWatcher,
        on_search: SearchWatcher,
    ) -> Organized:
        """One AI call, or two with a search of the paper databases in between when the job takes
        papers the reader has not been shown."""
        library = await Library.load(session, outside)
        on_step("Working out the changes")
        request = OrganizeRequest(
            question=question,
            papers=library.for_model(),
            websites=[link.title or link.url for link in library.links],
            state=library.state(here),
            outside=library.outside_for_model(),
            conversation=library.plain(conversation),
            paper_id=here.paper_id,
        )
        await session.commit()  # hold no database connection while the AI works
        draft = await self._explainer.organize(request)
        searched: list[str] = []
        failed: list[str] = []
        if not draft.changes and any(q.strip() for q in draft.searches):
            searched = clean_queries(draft.searches, "")[:MAX_SEARCHES]
            on_search(searched)
            found, failed = await self._find(searched, years)
            # The reader may have changed something in the meantime, but numbers must hold.
            library.add_outside(found)
            on_step("Working out the changes")
            draft = await self._explainer.organize(
                OrganizeRequest(
                    question=question,
                    papers=request.papers,
                    websites=request.websites,
                    state=request.state,
                    outside=library.outside_for_model(),
                    conversation=request.conversation,
                    searched=searched,
                    failed=failed,
                    paper_id=here.paper_id,
                )
            )
        return await self._make(session, library, here, draft, on_step, searched, failed)

    async def _find(self, queries: list[str], years: Years) -> tuple[list[Outside], list[str]]:
        try:
            pool, report = await self._search.search(queries, years)
        except SearchUnavailableError:
            return [], ["every paper database"]
        found = [from_record(c.record, min(c.sources), "", []) for c in pool.ranked()[:MAX_FOUND]]
        return [Outside(paper, facts=["just found"]) for paper in found], report.failed

    async def _make(
        self,
        session: AsyncSession,
        library: Library,
        here: Here,
        draft: OrganizeDraft,
        on_step: StepWatcher,
        searched: list[str],
        failed: list[str],
    ) -> Organized:
        async def add(link: str, folder_id: str | None) -> tuple[Paper, bool]:
            added = await add_from_link(
                session, self._storage, self._importer, self._details, link, folder_id
            )
            return added.paper, not added.already

        async def delete(item: Paper | WebLink | ReadingMap | Folder) -> str:
            key = await self._deleted.keep(session, item)
            if isinstance(item, Paper):
                await self._discard(session, item)
            else:
                await session.delete(item)
            return key

        await library.refresh(session)
        work = Work(session, library, here, add, delete, on_step)
        if draft.changes:
            on_step("Making the changes")
            await work.make(draft.changes)
        answer = work.linked(draft.answer)
        if draft.changes and work.record is None:
            work.problems.append("Nothing was changed: everything was already that way.")
        if not answer and work.record is None:
            raise AIProviderError("the AI wrote no answer. Try asking again")
        return Organized(answer or "Done.", work.record, work.unfetched, searched, failed)
