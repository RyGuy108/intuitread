"""A folder's papers and notes as a .zip of Markdown files, for Obsidian or Notion.

Both get a file per paper, and one for a folder's websites, in the same folders as in the library.
Obsidian finds a note by its name anywhere in the vault, so [[links]] stay as they are and no two
files share a name. Notion's import reads standard Markdown only: links there are paths between the
files, and the paper's details are a list instead of front matter, which it would show as text.
"""

import io
import zipfile
from collections.abc import Callable, Mapping, Sequence
from enum import StrEnum
from pathlib import PurePosixPath
from urllib.parse import quote as percent_encode

from app.db.models import Folder, Highlight, MarginNote, Paper, WebLink
from app.services.markdown_export import paper_markdown, paper_url, websites_markdown
from app.services.wikilinks import WIKILINK, LinkResolver, safe_filename

# File systems allow 255 bytes, and a title in Chinese takes three for each letter.
_NAME_BYTES = 180


class NotesApp(StrEnum):
    OBSIDIAN = "obsidian"
    NOTION = "notion"


def folder_zip(
    folder: Folder,
    subfolders: Sequence[Folder],
    papers: Sequence[Paper],
    highlights: Mapping[str, Sequence[Highlight]],
    margin_notes: Mapping[str, Sequence[MarginNote]],
    websites: Mapping[str, Sequence[WebLink]],
    library_titles: Mapping[str, str],
    app: NotesApp,
    app_url: str | None,
) -> bytes:
    """``library_titles`` has every paper in the library: notes may link to one in another folder.
    ``app_url`` is where IntuitRead is open, for links back to each passage."""
    folder_paths = _folder_paths(folder, subfolders)
    paths = _paper_paths(papers, folder_paths)
    # First the folder's own papers, so that a title the library has twice finds the one exported.
    resolver = LinkResolver(
        [(p.id, p.title) for p in papers]
        + [(i, title) for i, title in library_titles.items() if i not in paths]
    )

    def links_from(source: PurePosixPath) -> Callable[[str], str]:
        if app is NotesApp.OBSIDIAN:
            return _obsidian_links(resolver, paths, library_titles)
        return _notion_links(resolver, paths, library_titles, source, app_url)

    used = {path.stem.casefold() for path in paths.values()}
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for paper in papers:
            path = paths[paper.id]
            archive.writestr(
                str(path),
                paper_markdown(
                    paper,
                    highlights.get(paper.id, ()),
                    margin_notes.get(paper.id, ()),
                    links_from(path),
                    app_url=app_url,
                    front_matter=app is NotesApp.OBSIDIAN,
                ),
            )
        for folder_id, kept in websites.items():
            directory = folder_paths[folder_id]
            name = _unused_name(f"Websites in {directory.name}", folder_id, used)
            path = directory / f"{name}.md"
            archive.writestr(str(path), websites_markdown(name, kept, links_from(path)))
    return buffer.getvalue()


def _unused_name(name: str, item_id: str, used: set[str]) -> str:
    if name.casefold() in used:
        name = f"{name} ({item_id[:6]})"
    used.add(name.casefold())
    return name


def file_name(title: str) -> str:
    """A name every system takes: Windows drops a dot at the end, and one in front hides a file."""
    name = safe_filename("".join(c if c.isprintable() else " " for c in title))
    return name.encode()[:_NAME_BYTES].decode(errors="ignore").strip(". ") or "Untitled"


def _folder_paths(folder: Folder, subfolders: Sequence[Folder]) -> dict[str, PurePosixPath]:
    paths = {folder.id: PurePosixPath(file_name(folder.name))}
    waiting = list(subfolders)
    while ready := [f for f in waiting if f.parent_id in paths]:
        for child in ready:
            paths[child.id] = paths[child.parent_id or ""] / file_name(child.name)
        waiting = [f for f in waiting if f.id not in paths]
    return paths


def _paper_paths(
    papers: Sequence[Paper], folders: Mapping[str, PurePosixPath]
) -> dict[str, PurePosixPath]:
    paths: dict[str, PurePosixPath] = {}
    used: set[str] = set()
    for paper in papers:
        name = _unused_name(file_name(paper.title), paper.id, used)
        paths[paper.id] = folders[paper.folder_id or ""] / f"{name}.md"
    return paths


def _obsidian_links(
    resolver: LinkResolver, paths: Mapping[str, PurePosixPath], titles: Mapping[str, str]
) -> Callable[[str], str]:
    def link(target: str, label: str | None, _: str) -> str:
        paper_id = resolver.resolve(target)
        if paper_id and paper_id in paths:
            name = paths[paper_id].stem
        else:
            # Another folder's paper, whose file has this name if it is exported too.
            name = file_name(titles[paper_id] if paper_id else target)
        return f"[[{name}|{label}]]" if label else f"[[{name}]]"

    return lambda text: rewrite_links(text, link)


def _notion_links(
    resolver: LinkResolver,
    paths: Mapping[str, PurePosixPath],
    titles: Mapping[str, str],
    source: PurePosixPath,
    app_url: str | None,
) -> Callable[[str], str]:
    def link(target: str, label: str | None, written: str) -> str:
        paper_id = resolver.resolve(target)
        if paper_id is None:
            return written
        text = link_text(label or titles[paper_id])
        if paper_id in paths:
            path = paths[paper_id].relative_to(source.parent, walk_up=True)
            return f"[{text}]({percent_encode(str(path))})"
        return f"[{text}]({paper_url(app_url, paper_id)})" if app_url else text

    return lambda text: rewrite_links(text, link)


def link_text(text: str) -> str:
    return " ".join(text.split()).replace("[", "\\[").replace("]", "\\]")


def rewrite_links(text: str, link: Callable[[str, str | None, str], str]) -> str:
    return WIKILINK.sub(
        lambda m: link(m.group(1).strip(), (m.group(2) or "").strip() or None, m.group()), text
    )
