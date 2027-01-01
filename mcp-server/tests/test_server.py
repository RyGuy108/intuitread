import json
from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
from mcp import Client

from intuitread_mcp.api import Config, IntuitReadApi
from intuitread_mcp.links import arxiv_id, doi
from intuitread_mcp.server import create_server

PAGE_ONE = (
    "Sparse Attention\nWe propose a sparse atten-\ntion pattern that attends to local windows."
)
PAGE_TWO = "Global tokens are essential for question answering accuracy."


class FakeIntuitRead:
    """Just enough of the IntuitRead API, kept in memory."""

    def __init__(self) -> None:
        self.folders: list[dict[str, Any]] = []
        self.papers: list[dict[str, Any]] = [self._paper("p1", "Sparse Attention", "2608.00001")]
        self.highlights: list[dict[str, Any]] = []
        self.margin_notes: list[dict[str, Any]] = []
        self.imports: list[str] = []
        self.api_keys: set[str | None] = set()

    @staticmethod
    def _paper(paper_id: str, title: str, arxiv: str | None, folder_id: str | None = None) -> dict:
        return {
            "id": paper_id,
            "title": title,
            "authors": ["Ada Researcher"],
            "year": 2026,
            "venue": None,
            "folder_id": folder_id,
            "page_count": 2,
            "arxiv_id": arxiv,
            "doi": None,
            "abstract": "An abstract.",
            "source_url": None,
            "summary": "",
        }

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.api_keys.add(request.headers.get("x-api-key"))
        path = request.url.path.removeprefix("/api/v1")
        body = json.loads(request.content) if request.content else {}
        method = request.method
        if path == "/folders" and method == "GET":
            return httpx.Response(200, json=self.folders)
        if path == "/folders" and method == "POST":
            folder = {"id": f"f{len(self.folders) + 1}", "name": body["name"]}
            folder["parent_id"] = body.get("parent_id")
            self.folders.append(folder)
            return httpx.Response(201, json=folder)
        if path == "/papers" and method == "GET":
            q = request.url.params.get("q", "").lower()
            fid = request.url.params.get("folder_id")
            found = [
                p
                for p in self.papers
                if q in p["title"].lower() and (fid is None or p["folder_id"] == fid)
            ]
            return httpx.Response(200, json=found)
        if path == "/papers/import":
            self.imports.append(body["link"])
            if "missing" in body["link"]:
                return httpx.Response(404, json={"detail": "no open-access PDF for that DOI"})
            paper = self._paper(f"p{len(self.papers) + 1}", "Imported", None, body.get("folder_id"))
            self.papers.append(paper)
            return httpx.Response(201, json=paper)
        parts = path.strip("/").split("/")
        if parts[0] == "papers":
            paper = next((p for p in self.papers if p["id"] == parts[1]), None)
            if paper is None:
                return httpx.Response(404, json={"detail": "paper not found"})
            rest = parts[2] if len(parts) > 2 else ""
            if rest == "" and method == "GET":
                return httpx.Response(200, json=paper)
            if rest == "" and method == "PATCH":
                if body.get("move_to_root"):
                    paper["folder_id"] = None
                for key in ("folder_id", "summary"):
                    if body.get(key) is not None:
                        paper[key] = body[key]
                return httpx.Response(200, json=paper)
            if rest == "text":
                pages = [
                    {"page_number": 1, "text": PAGE_ONE},
                    {"page_number": 2, "text": PAGE_TWO},
                ]
                start = int(request.url.params.get("start_page", 1))
                pages = [p for p in pages if p["page_number"] >= start]
                return httpx.Response(
                    200, json={"paper_id": paper["id"], "page_count": 2, "pages": pages}
                )
            if rest == "highlights" and method == "GET":
                return httpx.Response(200, json=self.highlights)
            if rest == "highlights":
                made = {"id": f"h{len(self.highlights) + 1}", **body}
                self.highlights.append(made)
                return httpx.Response(201, json=made)
            if rest == "margin-notes" and method == "GET":
                return httpx.Response(200, json=self.margin_notes)
            if rest == "margin-notes":
                made = {"id": f"m{len(self.margin_notes) + 1}", **body}
                self.margin_notes.append(made)
                return httpx.Response(201, json=made)
            if rest == "memory":
                return httpx.Response(200, json={"markdown": "# Memory", "notes": ""})
        return httpx.Response(404, json={"detail": "Not Found"})


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture
def fake() -> FakeIntuitRead:
    return FakeIntuitRead()


@pytest.fixture
async def client(fake: FakeIntuitRead) -> AsyncIterator[Client]:
    api = IntuitReadApi(Config(api_key="secret"), transport=httpx.MockTransport(fake.handle))
    async with Client(create_server(api)) as connected:
        yield connected
    await api.aclose()


async def call(client: Client, tool: str, **arguments: Any) -> Any:
    result = await client.call_tool(tool, arguments)
    assert not result.is_error, result.content
    return result.structured_content


def test_links() -> None:
    assert arxiv_id("https://arxiv.org/abs/1706.03762v7") == "1706.03762"
    assert arxiv_id("arXiv:2608.00001") == "2608.00001"
    assert arxiv_id("10.1145/3292500") is None
    assert doi("https://doi.org/10.1145/3292500.3330701") == "10.1145/3292500.3330701"
    assert doi("https://arxiv.org/abs/1706.03762") is None


@pytest.mark.anyio
async def test_lists_tools_with_read_and_write_hints(client: Client) -> None:
    tools = {tool.name: tool for tool in (await client.list_tools()).tools}
    assert {"search_library", "add_paper", "get_paper_text", "add_highlight"} <= set(tools)
    assert tools["search_library"].annotations.read_only_hint is True  # type: ignore[union-attr]
    assert tools["add_paper"].annotations.read_only_hint is False  # type: ignore[union-attr]


@pytest.mark.anyio
async def test_add_paper_creates_folder_and_skips_duplicates(
    client: Client, fake: FakeIntuitRead
) -> None:
    added = await call(client, "add_paper", link="2701.00002", folder="Thesis/Related work")
    assert added["status"] == "added"
    assert added["folder"] == "Thesis/Related work"
    assert added["reader_url"] == f"http://localhost:3000/papers/{added['id']}"
    assert [f["name"] for f in fake.folders] == ["Thesis", "Related work"]

    again = await call(client, "add_paper", link="https://arxiv.org/abs/2608.00001v2")
    assert again["status"] == "already_in_library"
    assert fake.imports == ["2701.00002"]
    assert fake.api_keys == {"secret"}

    moved = await call(client, "add_paper", link="2608.00001", folder="related work")
    assert moved["status"] == "already_in_library_moved"
    assert moved["folder"] == "Thesis/Related work"


@pytest.mark.anyio
async def test_a_paper_of_another_workspace_stays_there(
    client: Client, fake: FakeIntuitRead
) -> None:
    await call(client, "add_paper", link="2608.00001", folder="One")
    added = await call(client, "add_paper", link="2608.00001", folder="Two")
    assert added["status"] == "added"
    assert fake.imports == ["2608.00001"]


@pytest.mark.anyio
async def test_import_errors_reach_the_assistant(client: Client) -> None:
    result = await client.call_tool("add_paper", {"link": "10.1000/missing"})
    assert result.is_error
    assert "no open-access PDF" in str(result.content)


@pytest.mark.anyio
async def test_search_and_read(client: Client) -> None:
    found = await call(client, "search_library", query="sparse")
    assert found["count"] == 1
    text = await call(client, "get_paper_text", paper_id="p1", start_page=2)
    assert [p["page_number"] for p in text["pages"]] == [2]
    missing = await client.call_tool("get_paper", {"paper_id": "nope"})
    assert missing.is_error and "paper not found" in str(missing.content)


@pytest.mark.anyio
async def test_highlight_must_quote_the_paper(client: Client, fake: FakeIntuitRead) -> None:
    made = await call(
        client,
        "add_highlight",
        paper_id="p1",
        quote="sparse attention pattern that attends",
        note="Key idea",
    )
    assert made["page"] == 1
    assert fake.highlights[0]["rects"] == []

    bad = await client.call_tool("add_highlight", {"paper_id": "p1", "quote": "made up words"})
    assert bad.is_error and len(fake.highlights) == 1


@pytest.mark.anyio
async def test_margin_notes_stack_and_summary_appends(client: Client, fake: FakeIntuitRead) -> None:
    await call(client, "add_margin_note", paper_id="p1", page_number=1, text="First")
    await call(client, "add_margin_note", paper_id="p1", page_number=1, text="Second")
    assert [n["y"] for n in fake.margin_notes] == [0.05, 0.17]

    fake.papers[0]["summary"] = "Mine."
    out = await call(client, "update_summary", paper_id="p1", summary="Claude's.")
    assert out["summary"] == "Mine.\n\nClaude's."
