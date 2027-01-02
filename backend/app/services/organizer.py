"""Organizes a folder when its reader asks for that in the folder's chat: new folders in it, and
which papers, websites and notebooks go where.

The model is shown what is in the folder with a number for everything, and answers with changes by
those numbers, so it can't touch anything that is not there. They are only a proposal. The app words
each one itself and keeps them with the answer (``propose``); nothing changes until the reader has
ticked what they want and applied it (``apply``), and app.services.undo_changes can undo that.
It never deletes anything but a folder with nothing left in it.
"""

import re
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.base import (
    AIProviderError,
    Change,
    ChangeKind,
    Explainer,
    OrganizePaper,
    OrganizeRequest,
)
from app.db.models import Folder, ListMessage, Notebook, Paper, WebLink
from app.services.cross_paper import conversation
from app.services.folders import descendants
from app.services.undo_changes import ROWS, in_folder

NAME_CHARS = 120
STATUSES = {"not_started": "not started", "in_progress": "in progress", "read": "read"}

_MARKDOWN = re.compile(r"[\[\]()$*_`\\<>|]")
_NUMBER = r"(?:NEW|[PWNF])\d+"
_REFERENCES = re.compile(rf"\[\s*({_NUMBER}(?:\s*(?:,|;|and|&)\s*{_NUMBER})*)\s*\](?!\()")
_REFERENCE = re.compile(_NUMBER)

Item = Paper | WebLink | Notebook
KINDS: dict[type[Item], str] = {Paper: "paper", WebLink: "website", Notebook: "notebook"}


def _quoted(name: str) -> str:
    return f"“{name}”"


def _title(item: Item) -> str:
    if isinstance(item, WebLink):
        return item.title or item.url
    return item.title or "Untitled"


def _count(kinds: Sequence[str]) -> str:
    """ "2 papers and 1 website"."""
    parts = [
        f"{n} {kind}{'' if n == 1 else 's'}" for kind in KINDS.values() if (n := kinds.count(kind))
    ]
    return " and ".join(filter(None, [", ".join(parts[:-1]), *parts[-1:]]))


def _reference(text: str) -> str:
    return text.strip().strip("[]").strip().upper()


@dataclass
class Shelf:
    """A folder with everything in it and in the folders inside it."""

    folder: Folder
    # Those inside it.
    folders: list[Folder]
    papers: list[Paper]
    links: list[WebLink]
    notebooks: list[Notebook]

    @classmethod
    async def load(cls, session: AsyncSession, folder: Folder) -> "Shelf":
        every = list(await session.scalars(select(Folder).order_by(Folder.created_at, Folder.id)))
        within = descendants(every, folder.id)
        scope = {folder.id, *within}

        async def kept[T: (Paper, WebLink, Notebook)](kind: type[T]) -> list[T]:
            query = select(kind).where(kind.folder_id.in_(scope))
            return list(await session.scalars(query.order_by(kind.created_at, kind.id)))

        return cls(
            folder,
            [f for f in every if f.id in within],
            await kept(Paper),
            await kept(WebLink),
            await kept(Notebook),
        )

    @property
    def items(self) -> list[Item]:
        return [*self.papers, *self.links, *self.notebooks]

    def numbered(self) -> dict[str, Item]:
        kinds: list[tuple[str, Sequence[Item]]] = [
            ("P", self.papers), ("W", self.links), ("N", self.notebooks)
        ]  # fmt: skip
        return {f"{letter}{n}": item for letter, kind in kinds for n, item in enumerate(kind, 1)}

    def numbered_folders(self) -> dict[str, Folder]:
        """The folder itself is F1."""
        return {f"F{n}": folder for n, folder in enumerate([self.folder, *self.folders], 1)}

    def state(self) -> str:
        """Where everything is, which is what often changes."""
        items, folders = self.numbered(), self.numbered_folders()
        lines: list[str] = []

        def tree(parent: str, depth: int) -> None:
            for number, folder in folders.items():
                if (folder.id == parent) if depth == 0 else (folder.parent_id == parent):
                    inside = [n for n, item in items.items() if item.folder_id == folder.id]
                    here = " (this folder)" if depth == 0 else ""
                    indent = "  " * depth
                    lines.append(
                        f"{indent}[{number}] {folder.name}{here}: {', '.join(inside) or 'empty'}"
                    )
                    tree(folder.id, depth + 1)

        tree(self.folder.id, 0)
        for status, label in (("read", "Read"), ("in_progress", "In progress")):
            numbers = [
                n
                for n, item in items.items()
                if isinstance(item, Paper) and item.reading_status == status
            ]
            lines.append(f"{label}: {', '.join(numbers) or 'none'}")
        return "\n".join(lines)


class Proposal:
    """The changes the model asks for, as steps with an ID each that the reader can tick.

    A step names folders by their ID, or by the step that makes them."""

    def __init__(self, shelf: Shelf) -> None:
        self._shelf = shelf
        self._items = shelf.numbered()
        # What a folder is named by in a step, and what it will be called.
        self._folders = {number: f.id for number, f in shelf.numbered_folders().items()}
        self._names = {f.id: f.name for f in shelf.numbered_folders().values()}
        self._parents = {f.id: f.parent_id for f in shelf.folders}
        self._placed: set[tuple[str, str]] = set()
        self.steps: list[dict[str, Any]] = []
        self.left_out = False

    def take(self, change: Change) -> None:
        match change.kind:
            case ChangeKind.CREATE_FOLDER:
                self._create(change)
            case ChangeKind.RENAME_FOLDER:
                name = " ".join(change.name.split())[:NAME_CHARS].strip()
                if (folder := self._inner(change.target)) and name and name != self._names[folder]:
                    before = self._names[folder]
                    self._step(
                        f"Rename the folder {_quoted(before)} to {_quoted(name)}",
                        folder=folder, before=before, name=name,
                    )  # fmt: skip
                    self._names[folder] = name
            case ChangeKind.MOVE_FOLDER:
                self._move_folder(change)
            case ChangeKind.DELETE_FOLDER:
                if folder := self._inner(change.target):
                    self._step(
                        f"Delete the folder {_quoted(self._names[folder])}, once it is empty",
                        folder=folder,
                    )
            case ChangeKind.MOVE:
                into = self._folder(change.into)
                if into:
                    place = _quoted(self._names[into])
                    self._on_items(change, "folder_id", into, "Move", f"to {place}")
            case ChangeKind.SET_STATUS:
                if change.status in STATUSES:
                    label = STATUSES[change.status]
                    self._on_items(change, "reading_status", change.status, "Mark", f"as {label}")

    def _step(self, text: str, **data: Any) -> dict[str, Any]:
        made = {step["id"] for step in self.steps}
        needs = [ref for key in ("folder", "into", "to") if (ref := data.get(key)) in made]
        step = {"id": str(len(self.steps) + 1), "text": text, "needs": needs, "items": []} | data
        self.steps.append(step)
        return step

    def _folder(self, reference: str) -> str | None:
        """ "" is the folder the chat is of."""
        found = self._folders.get(_reference(reference) or "F1")
        self.left_out = self.left_out or found is None
        return found

    def _inner(self, reference: str) -> str | None:
        """A folder inside the one the chat is of, which itself stays as it is."""
        found = self._folder(reference) if reference.strip() else None
        return found if found in self._parents else None

    def _create(self, change: Change) -> None:
        name = " ".join(change.name.split())[:NAME_CHARS].strip()
        into = self._folder(change.into)
        if not name or not into:
            return
        label = _reference(change.target)
        for folder, parent in self._parents.items():
            if parent == into and self._names[folder].lower() == name.lower():
                self._folders[label] = folder  # it is there already
                return
        where = "" if into == self._shelf.folder.id else f" in {_quoted(self._names[into])}"
        step = self._step(f"Make the folder {_quoted(name)}{where}", into=into, name=name)
        self._folders[label], self._names[step["id"]] = step["id"], name
        self._parents[step["id"]] = into

    def _move_folder(self, change: Change) -> None:
        folder, into = self._inner(change.target), self._folder(change.into)
        if not folder or not into or self._parents[folder] == into:
            return
        above: str | None = into
        while above is not None and above != folder:
            above = self._parents.get(above)
        if above == folder:
            self.left_out = True  # it can't go inside itself
            return
        text = f"Move the folder {_quoted(self._names[folder])} into {_quoted(self._names[into])}"
        self._step(text, folder=folder, before=self._parents[folder], into=into)
        self._parents[folder] = into

    def _on_items(self, change: Change, field: str, to: str, verb: str, how: str) -> None:
        chosen: list[Item] = []
        for number in dict.fromkeys(map(_reference, change.items)):
            item = self._items.get(number)
            if item is None or not hasattr(item, field):
                self.left_out = True
            elif (item.id, field) not in self._placed and getattr(item, field) != to:
                self._placed.add((item.id, field))
                chosen.append(item)
        if not chosen:
            return
        what = _count([KINDS[type(i)] for i in chosen])
        step = self._step(f"{verb} {what} {how}", field=field, to=to)
        step["items"] = [
            {
                "id": f"{step['id']}.{n}",
                "title": _title(item),
                "where": self._from(item) if field == "folder_id" else "",
                "what": KINDS[type(item)],
                "row": item.id,
                "before": getattr(item, field),
            }
            for n, item in enumerate(chosen, 1)
        ]

    def _from(self, item: Item) -> str:
        """The folder it is in now, unless that is the one the chat is of."""
        return next((f.name for f in self._shelf.folders if f.id == item.folder_id), "")

    def linked(self, text: str) -> str:
        """The model's text with names for its numbers: a paper as a link."""

        def name(number: str) -> str:
            if item := self._items.get(number):
                plain = _MARKDOWN.sub("", _title(item))
                return f"[{plain}](paper:{item.id})" if isinstance(item, Paper) else _quoted(plain)
            folder = self._names.get(self._folders.get(number, ""))
            return _quoted(_MARKDOWN.sub("", folder)) if folder else ""

        def named(match: re.Match[str]) -> str:
            return ", ".join(filter(None, map(name, _REFERENCE.findall(match.group(1)))))

        return _REFERENCES.sub(named, text).strip()


def chat_so_far(messages: Sequence[ListMessage]) -> str:
    """The chat, with what was proposed in it and what became of that."""
    turns = []
    for message in messages:
        text = conversation([message])
        if proposal := message.extra.get("proposal"):
            steps = [
                ": ".join(filter(None, [s["text"], ", ".join(i["title"] for i in s["items"])]))
                for s in proposal["steps"]
            ]
            became = "turned down" if proposal["dismissed"] else "not applied"
            text += f"\n(Proposed, {became}: {'; '.join(steps)})"
        if (changes := message.extra.get("changes")) and changes["done"]:
            undone = ", then undone by the reader" if changes["undone"] else ""
            made = "; ".join(f"{d['text']}: {', '.join(d['titles'])}" for d in changes["done"])
            text += f"\n(Changes made{undone}: {made})"
        turns.append(text)
    return "\n\n".join(turns)


async def propose(
    session: AsyncSession,
    explainer: Explainer,
    folder: Folder,
    question: str,
    earlier: Sequence[ListMessage],
) -> tuple[str, dict[str, Any]]:
    """What the reader could change, worked out with one AI call: the answer, and what its message
    keeps."""
    shelf = await Shelf.load(session, folder)
    request = OrganizeRequest(
        question=question,
        papers=[OrganizePaper(p.title, p.authors, p.year, p.abstract or "") for p in shelf.papers],
        websites=[_title(link) for link in shelf.links],
        notebooks=[_title(notebook) for notebook in shelf.notebooks],
        state=shelf.state(),
        conversation=chat_so_far(earlier),
    )
    await session.commit()  # hold no database connection while the AI works
    draft = await explainer.organize(request)
    proposal = Proposal(shelf)
    for change in draft.changes:
        proposal.take(change)
    answer = proposal.linked(draft.answer)
    extra: dict[str, Any] = draft.credit()
    if proposal.steps:
        extra["proposal"] = {
            "steps": proposal.steps,
            "left_out": proposal.left_out,
            "dismissed": False,
        }
        return answer or "Here is how it could be organized.", extra
    if draft.changes:
        return "There is nothing to change: everything is already that way.", extra
    if not answer:
        raise AIProviderError("the AI wrote no answer. Try asking again")
    return answer, extra


class _Work:
    """Makes the steps that the reader ticked, leaving alone what has changed since."""

    def __init__(self, session: AsyncSession, shelf: Shelf, chosen: Collection[str]) -> None:
        self._session = session
        self._chosen = chosen
        self._root = shelf.folder.id
        self._folders = {f.id: f for f in [shelf.folder, *shelf.folders]}
        self._items: dict[str, Item] = {item.id: item for item in shelf.items}
        self._made: dict[str, str] = {}
        self.done: list[dict[str, Any]] = []
        self.problems: list[str] = []
        self.undo: list[dict[str, Any]] = []

    async def make(self, step: dict[str, Any]) -> None:
        items = [item for item in step["items"] if item["id"] in self._chosen]
        if not items and (step["items"] or step["id"] not in self._chosen):
            return
        if items:
            self._on_items(step, items)
        elif "folder" not in step:
            await self._create(step)
        elif folder := self._folder(step["folder"]):
            if "into" in step:
                self._move_folder(step, folder)
            elif "name" in step:
                self._rename(step, folder)
            else:
                await self._delete(folder)
        await self._session.flush()

    def _folder(self, ref: str) -> Folder | None:
        folder = self._folders.get(self._made.get(ref, ref))
        if folder is None:
            self._problem("Part of this was left out, as its folder is not there.")
        return folder

    def _problem(self, text: str) -> None:
        if text not in self.problems:
            self.problems.append(text)

    def _moved_since(self, name: str) -> None:
        self._problem(f"{_quoted(name)} has been changed since, so it was left as it is.")

    def _say(self, text: str, titles: Sequence[str] = (), folder: Folder | None = None) -> None:
        self.done.append(
            {"text": text, "titles": list(titles), "folder_id": folder.id if folder else None,
             "map_id": None}
        )  # fmt: skip

    def _set(self, row: Folder | Item, what: str, field: str, to: str) -> None:
        self.undo.append(
            {"op": "set", "what": what, "id": row.id, "field": field,
             "before": getattr(row, field), "after": to}
        )  # fmt: skip
        setattr(row, field, to)

    async def _create(self, step: dict[str, Any]) -> None:
        parent = self._folder(step["into"])
        if parent is None:
            return
        name = step["name"]
        for folder in self._folders.values():
            if folder.parent_id == parent.id and folder.name.lower() == name.lower():
                self._made[step["id"]] = folder.id  # made since
                return
        folder = Folder(name=name, parent_id=parent.id)
        self._session.add(folder)
        await self._session.flush()
        self._folders[folder.id], self._made[step["id"]] = folder, folder.id
        where = "" if parent.id == self._root else f" in {_quoted(parent.name)}"
        self._say(f"Made the folder {_quoted(name)}{where}", folder=folder)
        self.undo.append({"op": "made", "what": "folder", "id": folder.id})

    def _rename(self, step: dict[str, Any], folder: Folder) -> None:
        if folder.name != step["before"]:
            return self._moved_since(folder.name)
        self._say(f"Renamed the folder {_quoted(folder.name)} to {_quoted(step['name'])}")
        self._set(folder, "folder", "name", step["name"])

    def _move_folder(self, step: dict[str, Any], folder: Folder) -> None:
        into = self._folder(step["into"])
        if into is None:
            return
        within = descendants(list(self._folders.values()), folder.id)
        before = self._made.get(step["before"], step["before"])
        if folder.parent_id != before or into.id in {folder.id, *within}:
            return self._moved_since(folder.name)
        self._say(f"Moved the folder {_quoted(folder.name)} into {_quoted(into.name)}", folder=into)
        self._set(folder, "folder", "parent_id", into.id)

    async def _delete(self, folder: Folder) -> None:
        if await in_folder(self._session, folder.id):
            self._problem(
                f"{_quoted(folder.name)} was kept, as it is not empty: a paper, notebook, figure, "
                "literature review or conversation is still in it."
            )
            return
        self.undo.append(
            {"op": "deleted_folder", "id": folder.id, "name": folder.name,
             "parent_id": folder.parent_id, "topic": folder.topic}
        )  # fmt: skip
        await self._session.delete(folder)
        del self._folders[folder.id]
        self._say(f"Deleted the empty folder {_quoted(folder.name)}")

    def _on_items(self, step: dict[str, Any], items: Sequence[dict[str, Any]]) -> None:
        field, to, folder = step["field"], step["to"], None
        if field == "folder_id":
            folder = self._folder(to)
            if folder is None:
                return
            to = folder.id
        changed = []
        for each in items:
            item = self._items.get(each["row"])
            if item is None or getattr(item, field) != each["before"]:
                self._moved_since(each["title"])
                continue
            self._set(item, each["what"], field, to)
            changed.append(each)
        if changed:
            what = _count([each["what"] for each in changed])
            text = (
                f"Moved {what} to {_quoted(folder.name)}"
                if folder
                else f"Marked {what} as {STATUSES[to]}"
            )
            self._say(text, [each["title"] for each in changed], folder)


async def apply(
    session: AsyncSession, folder: Folder, steps: Sequence[dict[str, Any]], chosen: Collection[str]
) -> dict[str, Any]:
    """Make the steps, or the items of one, whose IDs were chosen. Returns what was done, for the
    message to keep. Uses no AI."""
    work = _Work(session, await Shelf.load(session, folder), chosen)
    for step in steps:
        await work.make(step)
    if not work.done and not work.problems:
        work.problems.append("Nothing was changed: everything was already that way.")
    return {"done": work.done, "problems": work.problems, "undo": work.undo, "undone": False}


assert set(KINDS.values()) <= set(ROWS)  # what is changed here can be set back
