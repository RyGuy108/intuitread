"""Links with which others can read one notebook and comment on it.

A visitor gets a copy of the document made of what is listed here and nothing else. Whatever a node
or the app gains later is left out until someone decides that it may be seen: the document also
knows the library's papers, the highlights and margin notes behind a citation, and other notebooks.
"""

import secrets
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from typing import Any
from urllib.parse import urlsplit

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Notebook, NotebookShare, OutsideSource, Paper
from app.services.accounts import Tries
from app.services.notebook_versions import aware
from app.services.notebooks import _children as children_of

LONGEST = timedelta(days=366)

Node = dict[str, Any]


class ShareError(ValueError):
    """The link can't be made, for a reason to tell."""


class VisitorLimits:
    """How much those with a link can do in a while. Kept in memory."""

    def __init__(self) -> None:
        many = "Too many comments at once. Wait a few minutes and try again."
        self.by_network = Tries(10, 10 * 60, many)
        # Of all visitors to one notebook together, from however many networks.
        self.on_notebook = Tries(100, 60 * 60, many)
        self.wrong_links = Tries(30, 10 * 60)


def _hashed(token: str) -> str:
    return sha256(token.encode()).hexdigest()


def checked_end(expires_at: datetime) -> datetime:
    now = datetime.now(UTC)
    if not now < expires_at <= now + LONGEST:
        raise ShareError("Choose a day within the next year.")
    return expires_at.astimezone(UTC)


async def current_share(session: AsyncSession, notebook_id: str) -> NotebookShare | None:
    """The link of the viewer's notebook, unless it has ended."""
    share = await session.get(NotebookShare, notebook_id)
    return share if share and aware(share.expires_at) > datetime.now(UTC) else None


async def make_link(session: AsyncSession, notebook_id: str, expires_at: datetime) -> str:
    """The token of a new link. One that was there stops working."""
    token = secrets.token_urlsafe(32)
    share = await session.get(NotebookShare, notebook_id)
    if share is None:
        share = NotebookShare(notebook_id=notebook_id)
        session.add(share)
    share.token_hash = _hashed(token)
    share.expires_at = expires_at
    share.created_at = datetime.now(UTC)
    await session.commit()
    return token


async def find_share(session: AsyncSession, token: str) -> tuple[str, str, datetime] | None:
    """Whose notebook a link is to, which one, and when it ends. None when it doesn't work."""
    table = NotebookShare.__table__
    # On the table itself: a visitor is nobody, and nobody finds anything (app.db.access).
    row = (
        await session.execute(
            select(table.c.user_id, table.c.notebook_id, table.c.expires_at).where(
                table.c.token_hash == _hashed(token)
            )
        )
    ).first()
    if row is None or aware(row.expires_at) <= datetime.now(UTC):
        return None
    return row.user_id, row.notebook_id, aware(row.expires_at)


# What a visitor sees ----------------------------------------------------------------------------

# Each kind of node, with the attributes that go along as they are.
_SHOWN: dict[str, tuple[str, ...]] = {
    "doc": (),
    "text": (),
    "hardBreak": (),
    "paragraph": ("align", "indent"),
    "heading": ("level", "anchor", "align", "indent"),
    "taskList": (),
    "taskItem": ("checked",),
    "pageBreak": (),
    "contents": ("of",),
    "statement": ("kind", "title", "anchor"),
    "blockquote": (),
    "bulletList": (),
    "orderedList": ("start", "type"),
    "listItem": (),
    "codeBlock": ("language",),
    "horizontalRule": (),
    "table": ("caption", "evidence", "anchor"),
    "tableRow": (),
    "tableHeader": ("colspan", "rowspan", "colwidth"),
    "tableCell": ("colspan", "rowspan", "colwidth", "state"),
    "inlineMath": ("latex",),
    "blockMath": ("latex", "anchor"),
    "footnote": ("text",),
    "ownRef": ("to", "kind", "label"),
    "argument": (),
    "argumentGroup": ("side",),
    "image": ("imageId", "alt", "caption", "width", "height", "size", "stand", "anchor"),
    # The words of the link, which stand in the writing. Not where it leads.
    "notebookLink": ("title", "heading"),
    # Not the sentence that a citation leads to, which the writing doesn't show.
    "citation": ("page", "pageEnd", "object", "narrative", "showPage"),
    "passage": ("page", "pageEnd", "quote", "color"),
    # Not how it is cut out of its page: the picture is the publisher's.
    "figure": ("page", "label", "caption", "anchor"),
}
# Not the authors: the writer gave them for the printed paper.
_PAGE = ("font", "spacing", "sections")
_MARKS = {"bold", "italic", "underline", "strike", "code", "superscript", "subscript"}
_CITED = (
    "title",
    "authors",
    "year",
    "venue",
    "doi",
    "arxiv_id",
    "published_url",
    "volume",
    "issue",
    "page_range",
    "publisher",
    "entry_type",
)


def _site(address: object) -> str | None:
    """The host of a web address. None for anything else."""
    if not isinstance(address, str):
        return None
    try:
        parts = urlsplit(address)
    except ValueError:
        return None
    return parts.netloc if parts.scheme in ("http", "https") and parts.netloc else None


class _Names:
    """Gives each work a name that means nothing outside this copy."""

    def __init__(self) -> None:
        self.given: dict[tuple[str, str], str] = {}

    def of(self, kind: str, id: object) -> str | None:
        if not isinstance(id, str) or not id:
            return None
        return self.given.setdefault((kind, id), f"{len(self.given) + 1}")


def _shown_marks(marks: object, own_site: str) -> list[Node]:
    shown: list[Node] = []
    for mark in marks if isinstance(marks, list) else []:
        kind = mark.get("type") if isinstance(mark, dict) else None
        if kind in _MARKS:
            shown.append({"type": kind})
        elif kind in ("ink", "marker"):
            shown.append({"type": kind, "attrs": {"name": (mark.get("attrs") or {}).get("name")}})
        elif kind == "link":
            href = (mark.get("attrs") or {}).get("href")
            # A link into the writer's own library leads a visitor nowhere.
            if _site(href) not in (None, own_site):
                shown.append({"type": "link", "attrs": {"href": href}})
    return shown


def _shown(node: Node, names: _Names, own_site: str) -> Node | None:
    kind = node.get("type")
    if kind not in _SHOWN:
        return None
    found: Node = {"type": kind}
    if kind == "text":
        found["text"] = str(node.get("text", ""))
        if marks := _shown_marks(node.get("marks"), own_site):
            found["marks"] = marks
        return found
    held = node.get("attrs")
    held = held if isinstance(held, dict) else {}
    attrs = {name: held[name] for name in _SHOWN[kind] if name in held}
    if kind in ("citation", "passage", "figure"):
        attrs["paperId"] = names.of("paper", held.get("paperId"))
        if kind == "citation":
            attrs["sourceId"] = names.of("source", held.get("sourceId"))
        kept = held.get("work")
        attrs["work"] = _work(kept.get) if isinstance(kept, dict) else None
    if kind == "doc" and isinstance(page := held.get("page"), dict):
        attrs["page"] = {name: page[name] for name in _PAGE if name in page}
    if attrs:
        found["attrs"] = attrs
    return found


def _work(read: Callable[[str], Any]) -> Node:
    work = {name: read(name) for name in _CITED}
    # A paper's own address may be a private one: its DOI says where it is.
    work["source_url"] = None
    if not _site(work["published_url"]):
        work["published_url"] = None
    work["title"] = str(work["title"] or "")
    work["authors"] = [str(each) for each in work["authors"] or []]
    return work


def visitors_copy(document: Node, own_site: str) -> tuple[Node, dict[tuple[str, str], str]]:
    """The document with only what a visitor may see, and the names it has for the works cited, by
    ("paper" or "source", id)."""
    names = _Names()
    root = _shown(document, names, own_site) or {"type": "doc"}
    # Not recursive: a document may be nested deeper than Python allows.
    waiting = [(document, root)]
    while waiting:
        node, copy = waiting.pop()
        if not isinstance(node.get("content"), list):
            continue
        pairs = [
            (child, shown)
            # Without what the writer suggested to take out.
            for child in children_of(node)
            if (shown := _shown(child, names, own_site))
        ]
        copy["content"] = [shown for _, shown in pairs]
        waiting.extend(pairs)
    return root, names.given


async def cited_works(
    session: AsyncSession, names: dict[tuple[str, str], str]
) -> dict[str, dict[str, Any]]:
    """The details of what is cited as they are now, as corrections are made in the library."""
    works: dict[str, dict[str, Any]] = {}
    for kind, model in (("paper", Paper), ("source", OutsideSource)):
        ids = [id for of, id in names if of == kind]
        found = await session.scalars(select(model).where(model.id.in_(ids)))
        for each in found:
            assert isinstance(each, Paper | OutsideSource)
            work = _work(lambda name, each=each: getattr(each, name))  # type: ignore[misc]
            if isinstance(each, Paper):
                work["page_count"] = each.page_count
            elif _site(each.source_url):
                work["source_url"] = each.source_url  # it stands in the reference list
            works[f"{kind}:{names[kind, each.id]}"] = work
    return works


def site_of(web_url: str) -> str:
    return urlsplit(web_url).netloc


def title_of(notebook: Notebook) -> str:
    return notebook.title or "Untitled notebook"
