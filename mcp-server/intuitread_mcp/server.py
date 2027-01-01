"""The IntuitRead MCP server: tools that let an AI assistant use a running IntuitRead app."""

import logging
import re
from typing import Any, Literal

from mcp.server import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import ToolAnnotations

from intuitread_mcp.api import ApiError, Config, IntuitReadApi
from intuitread_mcp.links import same_paper
from intuitread_mcp.writing import GUIDANCE, add_writing_tools

# Roughly 15k tokens: enough for a typical paper in one or two calls without flooding the chat.
MAX_TEXT_CHARS = 60_000

INSTRUCTIONS = f"""\
IntuitRead is the user's research-paper library and reader. Use these tools to look up papers \
they have saved, read a paper's text, add new papers (by arXiv ID, DOI or PDF link), organise \
papers into folders, and leave highlights and margin notes the user will see in the reader.

To add related papers, find them with your own search tools first, then call add_paper once per \
paper with its arXiv ID, DOI or PDF link. add_paper skips papers already in the library. \
When you mention a paper, link its reader_url so the user can open it.

{GUIDANCE}"""

READ = ToolAnnotations(read_only_hint=True, open_world_hint=False)
WRITE = ToolAnnotations(read_only_hint=False, destructive_hint=False, open_world_hint=False)
COLORS = Literal["yellow", "green", "blue", "pink"]


def create_server(api: IntuitReadApi) -> MCPServer:
    mcp = MCPServer("IntuitRead", instructions=INSTRUCTIONS)

    async def call(coro: Any) -> Any:
        try:
            return await coro
        except ApiError as error:
            raise ToolError(str(error)) from error

    async def folders() -> list[dict[str, Any]]:
        result: list[dict[str, Any]] = await call(api.get("/folders"))
        return result

    def folder_paths(all_folders: list[dict[str, Any]]) -> dict[str, str]:
        by_id = {f["id"]: f for f in all_folders}

        def path(folder_id: str) -> str:
            parts, seen = [], set()
            current = by_id.get(folder_id)
            while current and current["id"] not in seen:
                seen.add(current["id"])
                parts.append(current["name"])
                current = by_id.get(current["parent_id"]) if current["parent_id"] else None
            return "/".join(reversed(parts))

        return {folder_id: path(folder_id) for folder_id in by_id}

    def workspace(all_folders: list[dict[str, Any]], folder_id: str | None) -> str | None:
        """The outermost folder around one, or None for what is in no folder."""
        parents = {f["id"]: f["parent_id"] for f in all_folders}
        seen: set[str] = set()
        while folder_id and parents.get(folder_id) and folder_id not in seen:
            seen.add(folder_id)
            folder_id = parents[folder_id]
        return folder_id

    async def resolve_folder(name: str, *, create: bool) -> str:
        """Find a folder by name or path ("Thesis/Related work"), creating missing parts."""
        all_folders = await folders()
        paths = folder_paths(all_folders)
        wanted = "/".join(part.strip() for part in name.strip().strip("/").split("/"))
        if not wanted:
            raise ToolError("folder name is empty")
        for folder_id, folder_path in paths.items():
            if folder_path.lower() == wanted.lower():
                return folder_id
        if "/" not in wanted:
            matches = [f["id"] for f in all_folders if f["name"].lower() == wanted.lower()]
            if len(matches) == 1:
                return str(matches[0])
            if len(matches) > 1:
                options = ", ".join(sorted(paths[m] for m in matches))
                raise ToolError(f"several folders are called {name!r}; use a path: {options}")
        if not create:
            raise ToolError(f"no folder called {name!r}")
        parent_id: str | None = None
        built = ""
        for part in wanted.split("/"):
            built = f"{built}/{part}" if built else part
            existing = next(
                (fid for fid, fpath in paths.items() if fpath.lower() == built.lower()), None
            )
            if existing:
                parent_id = existing
                continue
            made = await call(api.post("/folders", {"name": part, "parent_id": parent_id}))
            parent_id = str(made["id"])
            paths[parent_id] = built
        assert parent_id is not None
        return parent_id

    def paper_brief(paper: dict[str, Any], paths: dict[str, str]) -> dict[str, Any]:
        return {
            "id": paper["id"],
            "title": paper["title"],
            "authors": paper["authors"],
            "year": paper["year"],
            "venue": paper["venue"],
            "folder": paths.get(paper["folder_id"]) if paper["folder_id"] else None,
            "arxiv_id": paper.get("arxiv_id"),
            "doi": paper.get("doi"),
            "page_count": paper["page_count"],
            "added": paper.get("created_at"),
            "why_saved": paper.get("saved_note") or None,
            "reader_url": api.reader_url(paper["id"]),
        }

    # Library -----------------------------------------------------------------------------

    @mcp.tool(title="Search the library", annotations=READ)
    async def search_library(query: str = "", folder: str | None = None) -> dict[str, Any]:
        """List papers in the user's IntuitRead library, newest first.

        query matches titles and the user's summaries; leave it empty to list everything.
        folder limits results to one folder, by name or path like "Thesis/Related work".
        """
        folder_id = await resolve_folder(folder, create=False) if folder else None
        papers = await call(api.get("/papers", q=query.strip() or None, folder_id=folder_id))
        paths = folder_paths(await folders())
        return {"count": len(papers), "papers": [paper_brief(p, paths) for p in papers]}

    @mcp.tool(title="List folders", annotations=READ)
    async def list_folders() -> dict[str, Any]:
        """List the library's folders as paths, with how many papers each holds directly."""
        all_folders = await folders()
        paths = folder_paths(all_folders)
        papers = await call(api.get("/papers"))
        counts: dict[str | None, int] = {}
        for paper in papers:
            counts[paper["folder_id"]] = counts.get(paper["folder_id"], 0) + 1
        return {
            "folders": sorted(
                ({"path": paths[f["id"]], "papers": counts.get(f["id"], 0)} for f in all_folders),
                key=lambda item: str(item["path"]).lower(),
            ),
            "papers_not_in_a_folder": counts.get(None, 0),
        }

    @mcp.tool(title="Get a paper", annotations=READ)
    async def get_paper(paper_id: str) -> dict[str, Any]:
        """Get one paper's details: metadata, abstract, the user's summary and note counts."""
        paper = await call(api.get(f"/papers/{paper_id}"))
        highlights = await call(api.get(f"/papers/{paper_id}/highlights"))
        margin_notes = await call(api.get(f"/papers/{paper_id}/margin-notes"))
        paths = folder_paths(await folders())
        topic = (await call(api.get(f"/papers/{paper_id}/topic")))["topic"]
        return {
            **paper_brief(paper, paths),
            # What the user is researching with it: the folder's topic and why they saved it.
            "research_topic": topic,
            "abstract": paper["abstract"],
            "source_url": paper["source_url"],
            "user_summary": paper["summary"],
            "highlights": len(highlights),
            "margin_notes": len(margin_notes),
        }

    @mcp.tool(title="Read a paper's text", annotations=READ)
    async def get_paper_text(
        paper_id: str, start_page: int = 1, end_page: int | None = None
    ) -> dict[str, Any]:
        """Read the text IntuitRead extracted from a paper's PDF, page by page.

        Long papers come back in parts: when the result has next_start_page, call again from
        that page to read on. Figures and equations may come through as rough text.
        """
        if start_page < 1 or (end_page is not None and end_page < start_page):
            raise ToolError("pages start at 1 and end_page must not be before start_page")
        result = await call(
            api.get(f"/papers/{paper_id}/text", start_page=start_page, end_page=end_page)
        )
        pages: list[dict[str, Any]] = []
        used, next_start = 0, None
        for page in result["pages"]:
            if pages and used + len(page["text"]) > MAX_TEXT_CHARS:
                next_start = page["page_number"]
                break
            pages.append(page)
            used += len(page["text"])
        out: dict[str, Any] = {"page_count": result["page_count"], "pages": pages}
        if next_start:
            out["next_start_page"] = next_start
        return out

    @mcp.tool(title="Add a paper", annotations=WRITE)
    async def add_paper(link: str, folder: str | None = None) -> dict[str, Any]:
        """Add a paper to the library from an arXiv ID or URL, a DOI, or a direct PDF link.

        IntuitRead downloads the PDF (DOIs need an open-access copy) and reads it in the
        background. folder is a folder name or path like "Thesis/Related work"; missing folders
        are created. The first part of a path is a workspace, and each workspace has papers of its
        own: one that is in this workspace already is moved to the folder, and one that is only in
        another workspace is added here too, with its own notes.
        """
        folder_id = await resolve_folder(folder, create=True) if folder else None
        all_folders = await folders()
        here = workspace(all_folders, folder_id)
        existing = next(
            (
                p
                for p in await call(api.get("/papers"))
                if same_paper(link, p)
                and (not here or workspace(all_folders, p["folder_id"]) in (here, None))
            ),
            None,
        )
        paths = folder_paths(all_folders)
        if existing:
            if folder_id and existing["folder_id"] != folder_id:
                existing = await call(
                    api.patch(f"/papers/{existing['id']}", {"folder_id": folder_id})
                )
                paths = folder_paths(await folders())
                return {"status": "already_in_library_moved", **paper_brief(existing, paths)}
            return {"status": "already_in_library", **paper_brief(existing, paths)}
        paper = await call(api.post("/papers/import", {"link": link, "folder_id": folder_id}))
        # The link may not say which paper it is (a PDF's address); IntuitRead checks the file too.
        status = "already_in_library" if paper.get("already_in_library") else "added"
        return {"status": status, **paper_brief(paper, paths)}

    @mcp.tool(title="Create a folder", annotations=WRITE)
    async def create_folder(path: str) -> dict[str, Any]:
        """Create a folder, such as "Related work" or a nested path "Thesis/Related work".

        Folders that already exist are reused.
        """
        folder_id = await resolve_folder(path, create=True)
        return {"id": folder_id, "path": folder_paths(await folders())[folder_id]}

    @mcp.tool(title="Move a paper", annotations=WRITE)
    async def move_paper(paper_id: str, folder: str | None = None) -> dict[str, Any]:
        """Move a paper into a folder (name or path, created if missing), or to the top level
        of the library when folder is empty."""
        if folder:
            body: dict[str, Any] = {"folder_id": await resolve_folder(folder, create=True)}
        else:
            body = {"move_to_root": True}
        paper = await call(api.patch(f"/papers/{paper_id}", body))
        return paper_brief(paper, folder_paths(await folders()))

    # Notes -------------------------------------------------------------------------------

    @mcp.tool(title="List a paper's notes", annotations=READ)
    async def list_notes(paper_id: str) -> dict[str, Any]:
        """List the highlights (with their notes) and margin notes on a paper, in page order."""
        highlights = await call(api.get(f"/papers/{paper_id}/highlights"))
        margin_notes = await call(api.get(f"/papers/{paper_id}/margin-notes"))
        return {
            "highlights": [
                {
                    "id": h["id"],
                    "page": h["page_number"],
                    "quote": h["quote"],
                    "note": h["note"],
                    "color": h["color"],
                }
                for h in highlights
            ],
            "margin_notes": [
                {"id": n["id"], "page": n["page_number"], "text": n["text"]} for n in margin_notes
            ],
        }

    @mcp.tool(title="Highlight a passage", annotations=WRITE)
    async def add_highlight(
        paper_id: str,
        quote: str,
        note: str = "",
        color: COLORS = "yellow",
        page_number: int | None = None,
    ) -> dict[str, Any]:
        """Highlight a passage in the paper, optionally with a note shown when the user hovers it.

        quote must be copied word for word from get_paper_text (one sentence or a few). The
        page is found automatically when page_number is left out. Notes are Markdown and can
        link other papers with [[Paper title]].
        """
        text = await call(api.get(f"/papers/{paper_id}/text"))
        page = _find_quote(quote, text["pages"], page_number)
        if page is None:
            where = f"on page {page_number}" if page_number else "in the paper"
            raise ToolError(
                f"that quote was not found {where}. Copy it exactly from get_paper_text."
            )
        made = await call(
            api.post(
                f"/papers/{paper_id}/highlights",
                {
                    "page_number": page,
                    "rects": [],
                    "quote": " ".join(quote.split()),
                    "note": note,
                    "color": color,
                },
            )
        )
        return {"id": made["id"], "page": page, "reader_url": api.reader_url(paper_id)}

    @mcp.tool(title="Add a margin note", annotations=WRITE)
    async def add_margin_note(
        paper_id: str, page_number: int, text: str, position: float | None = None
    ) -> dict[str, Any]:
        """Write a note in the margin beside a page. Notes are Markdown, can hold LaTeX math
        ($...$) and can link other papers with [[Paper title]].

        position is how far down the page the note sits, from 0 (top) to 1 (bottom); left
        out, it goes below the page's other margin notes.
        """
        if position is not None and not 0 <= position <= 1:
            raise ToolError("position must be between 0 and 1")
        if position is None:
            notes = await call(api.get(f"/papers/{paper_id}/margin-notes"))
            on_page = [n["y"] for n in notes if n["page_number"] == page_number]
            position = min(max(on_page, default=-0.07) + 0.12, 0.95)
        made = await call(
            api.post(
                f"/papers/{paper_id}/margin-notes",
                {"page_number": page_number, "y": round(position, 3), "text": text},
            )
        )
        return {"id": made["id"], "page": page_number, "reader_url": api.reader_url(paper_id)}

    @mcp.tool(title="Update a paper's summary", annotations=WRITE)
    async def update_summary(
        paper_id: str, summary: str, mode: Literal["append", "replace"] = "append"
    ) -> dict[str, Any]:
        """Write to the paper's Summary panel in Markdown. append (the default) adds below what
        the user already wrote; replace overwrites it, so only use it when the user asks."""
        if mode == "append":
            current = (await call(api.get(f"/papers/{paper_id}")))["summary"].rstrip()
            summary = f"{current}\n\n{summary.strip()}" if current else summary.strip()
        paper = await call(api.patch(f"/papers/{paper_id}", {"summary": summary}))
        return {"summary": paper["summary"], "reader_url": api.reader_url(paper_id)}

    @mcp.tool(title="Read a paper's memory", annotations=READ)
    async def get_paper_memory(paper_id: str) -> dict[str, Any]:
        """Read the paper's memory file: IntuitRead's own reading notes, the user's notes for
        the assistant, and past explanations and questions from the reader's chat."""
        memory = await call(api.get(f"/papers/{paper_id}/memory"))
        return {"markdown": memory["markdown"]}

    add_writing_tools(mcp, api, call, resolve_folder)
    return mcp


def _normalize(text: str) -> str:
    # pdf text breaks lines mid-word with a hyphen; join those, then collapse whitespace.
    return " ".join(re.sub(r"(\w)-\s*\n\s*(\w)", r"\1\2", text).split()).lower()


def _find_quote(quote: str, pages: list[dict[str, Any]], page_number: int | None) -> int | None:
    wanted = _normalize(quote)
    if not wanted:
        return None
    candidates = [p for p in pages if page_number is None or p["page_number"] == page_number]
    for page in candidates:
        if wanted in _normalize(page["text"]):
            return int(page["page_number"])
    return None


def main() -> None:
    # stdout carries the protocol; keep httpx's per-request logs out of the client's log.
    logging.getLogger("httpx").setLevel(logging.WARNING)
    create_server(IntuitReadApi(Config.from_env())).run()
