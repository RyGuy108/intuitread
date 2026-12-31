"""What the assistant beside a notebook is given: all that the reader has, by name, and the parts of
it that bear on the question. Finding those parts uses no AI."""

import re
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.base import LibraryContext, NotebookText, SourcePaper, Writing
from app.core.viewer import viewer_id
from app.db.models import (
    Folder,
    LiteratureReview,
    Notebook,
    OutsideSource,
    Paper,
    ReadingMap,
    WebLink,
)
from app.services.cross_paper import Listed, Sources, listed
from app.services.notebooks import around, written
from app.services.passages import rank_texts

# Papers named in every question. A library this large takes about 20,000 tokens to name.
MAX_NAMED = 600
# Of each other kind of thing.
MAX_LISTED = 100
NOTEBOOK_CHARS = 20_000
OTHER_NOTEBOOKS_CHARS = 5_000
BLOCK_CHARS = 800

_NOTEBOOK = re.compile(r"\[\s*(N\d+(?:\s*,\s*N\d+)*)\s*\](?!\()")
_MARKDOWN = re.compile(r"[\[\]()*_`\\<>|]")


@dataclass(frozen=True)
class Library:
    context: LibraryContext
    sources: Sources
    papers: Sequence[Paper]
    notebooks: Sequence[Notebook]
    folders: Sequence[Folder] = ()

    def question_of(self, notebook: Notebook) -> str:
        """The research question of its folder, or of the nearest one around that has one."""
        by_id = {folder.id: folder for folder in self.folders}
        folder = by_id.pop(notebook.folder_id or "", None)
        while folder and not folder.topic:
            folder = by_id.pop(folder.parent_id or "", None)
        return _line(folder.topic or "") if folder else ""

    def link_notebooks(self, text: str) -> str:
        """The answer with every "[N2]" as a link to "notebook:<its id>"."""

        def linked(match: re.Match[str]) -> str:
            numbers = [int(n) for n in re.findall(r"\d+", match.group(1))]
            found = [self.notebooks[n - 1] for n in numbers if 1 <= n <= len(self.notebooks)]
            return ", ".join(f"[{_title(n)}](notebook:{n.id})" for n in found)

        return _NOTEBOOK.sub(linked, text)


def _title(notebook: Notebook) -> str:
    return _MARKDOWN.sub("", notebook.title).strip() or "Untitled notebook"


def _line(text: str) -> str:
    return " ".join(text.split())[:300]


async def load_library(session: AsyncSession) -> Library:
    """Always in the same order, that of adding, and without anything that changes as the reader
    reads or writes: the model keeps it in its cache from one question to the next."""
    papers = list(await session.scalars(select(Paper).order_by(Paper.created_at, Paper.id)))
    folders = list(await session.scalars(select(Folder).order_by(Folder.created_at, Folder.id)))
    notebooks = list(
        await session.scalars(select(Notebook).order_by(Notebook.created_at, Notebook.id))
    )
    maps = await session.scalars(
        select(ReadingMap).order_by(ReadingMap.created_at, ReadingMap.id).limit(MAX_LISTED)
    )
    reviews = await session.scalars(
        select(LiteratureReview)
        .where(LiteratureReview.status == "done")
        .order_by(LiteratureReview.created_at, LiteratureReview.id)
        .limit(MAX_LISTED)
    )
    links = await session.scalars(
        select(WebLink).order_by(WebLink.created_at, WebLink.id).limit(MAX_LISTED)
    )
    outside = await session.scalars(
        select(OutsideSource).order_by(OutsideSource.created_at, OutsideSource.id).limit(MAX_LISTED)
    )
    number = {paper.id: n for n, paper in enumerate(papers, 1)}

    def within(folder: Folder) -> str:
        inside = [f"P{number[p.id]}" for p in papers if p.folder_id == folder.id]
        parent = next((f.name for f in folders if f.id == folder.parent_id), "")
        return "".join(
            [
                f"- {folder.name}",
                f" (inside {parent})" if parent else "",
                f". Research question: {_line(folder.topic)}" if folder.topic else "",
                f". Papers: {', '.join(inside)}" if inside else "",
            ]
        )

    def on_map(reading_map: ReadingMap) -> str:
        order = [f"P{number[i['paper_id']]}" for i in reading_map.items if i["paper_id"] in number]
        return f"- {_line(reading_map.topic)}: {', '.join(order) or 'no papers'}"

    sections = {
        "Folders": [within(folder) for folder in folders],
        "Reading maps, in reading order": [on_map(each) for each in maps],
        "Literature reviews": [f"- {_line(review.question)}" for review in reviews],
        "Websites they saved": [
            f"- {_line(link.title or link.url)}" + (f": {_line(link.note)}" if link.note else "")
            for link in links
        ],
        "Sources they cite from outside the library": [
            f"- {_line(source.title)} ({source.year or 'n.d.'})" for source in outside
        ],
    }
    outline = "\n\n".join(
        f"{name}:\n" + "\n".join(lines) for name, lines in sections.items() if lines
    )
    named: list[Listed] = [listed(paper) for paper in papers]
    context = LibraryContext(
        name="",
        papers=[SourcePaper(p.title, p.authors, p.year) for p in named[:MAX_NAMED]],
        # Kept apart for each reader: what the server remembers of a cache goes by this.
        saved_as=f"library:{viewer_id()}",
        outline=outline,
        notebooks=[_title(notebook) for notebook in notebooks],
    )
    return Library(context, Sources(named), papers, notebooks, folders)


def writing_in(
    library: Library, notebook: Notebook, query: str, *, selection: str, paragraph: str
) -> Writing:
    """The notebook as it is now, and what the reader's other notebooks say on the matter."""
    numbers = {paper.id: n for n, paper in enumerate(library.papers, 1)}
    others = [
        NotebookText(n, block[:BLOCK_CHARS])
        for n, other in enumerate(library.notebooks, 1)
        if other.id != notebook.id
        for block in written(other.content, numbers)
    ]
    chosen: list[NotebookText] = []
    room = OTHER_NOTEBOOKS_CHARS
    for at in rank_texts(query, [each.text for each in others]):
        room -= len(others[at].text)
        if room < 0:
            break
        chosen.append(others[at])
    read = [f"P{numbers[p.id]}" for p in library.papers if p.reading_status == "read"]
    started = [f"P{numbers[p.id]}" for p in library.papers if p.reading_status == "in_progress"]
    place = next(n for n, each in enumerate(library.notebooks, 1) if each.id == notebook.id)
    question = library.question_of(notebook)
    about = f"The research question this notebook is for: {question}\n" if question else ""
    text = around(written(notebook.content, numbers), selection or paragraph, NOTEBOOK_CHARS)
    return Writing(
        NotebookText(place, text),
        selection=selection,
        paragraph=paragraph,
        others=chosen,
        state=f"{about}Papers they have read: {', '.join(read) or 'none marked'}. "
        f"Being read: {', '.join(started) or 'none'}.",
    )
