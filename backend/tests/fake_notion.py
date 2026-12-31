"""Stands in for Notion's API: pages made of blocks, with the parts IntuitRead uses. It checks what
it is sent as strictly as Notion says it does."""

import copy
import json
from typing import Any
from uuid import uuid4

import httpx

TOKEN = "ntn_test_token"


class FakeNotion:
    def __init__(self) -> None:
        self.pages: dict[str, dict[str, Any]] = {}
        self.blocks: dict[str, list[dict[str, Any]]] = {}
        self.requests: list[str] = []
        self.token = TOKEN
        # Answers to give before the real ones.
        self.answers: list[httpx.Response] = []
        self.takes_local_links = True

    def client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            base_url="https://api.notion.com", transport=httpx.MockTransport(self._answer)
        )

    # What the reader does in Notion

    def page(self, title: str) -> str:
        return next(id_ for id_, page in self.pages.items() if page["title"] == title)

    def text(self, title: str) -> list[str]:
        return [_plain(block) for block in self.blocks[self.page(title)]]

    def find(self, title: str, text: str) -> dict[str, Any]:
        return next(b for b in self.blocks[self.page(title)] if text in _plain(b))

    def type_after(self, title: str, text: str, new: str, kind: str = "paragraph") -> None:
        blocks = self.blocks[self.page(title)]
        at = blocks.index(self.find(title, text)) + 1
        blocks.insert(at, _stored({"type": kind, kind: {"rich_text": [_text(new)]}}))

    # The API

    def _answer(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(f"{request.method} {request.url.path}")
        if self.answers:
            return self.answers.pop(0)
        if request.headers["Authorization"] != f"Bearer {self.token}":
            return _error(401, "API token is invalid.")
        assert request.headers["Notion-Version"] == "2026-03-11"
        body = json.loads(request.content) if request.content else {}
        match request.method, request.url.path.split("/")[2:]:
            case "GET", ["users", "me"]:
                return httpx.Response(200, json={"bot": {"workspace_name": "Zoë’s lab"}})
            case "POST", ["pages"]:
                return self._add_page(body)
            case "GET", ["pages", id_]:
                if id_ not in self.pages:
                    return _error(404, "Could not find page")
                return httpx.Response(200, json={"id": id_, **self.pages[id_]})
            case "GET", ["blocks", id_, "children"]:
                start = int(request.url.params.get("start_cursor") or 0)
                found = self.blocks[id_][start : start + 100]
                more = start + 100 < len(self.blocks[id_])
                following = str(start + 100) if more else None
                return httpx.Response(
                    200, json={"results": found, "has_more": more, "next_cursor": following}
                )
            case "PATCH", ["blocks", id_, "children"]:
                return self._add_blocks(id_, body)
            case "PATCH", ["blocks", id_]:
                block = self._block(id_)
                (kind,) = body
                if kind != block["type"]:
                    return _error(400, "block type cannot be changed")
                if wrong := self._wrong({"type": kind, **body}):
                    return _error(400, wrong)
                block.update(_stored({"type": kind, **body}), id=id_)
                return httpx.Response(200, json=block)
            case "DELETE", ["blocks", id_]:
                for blocks in self.blocks.values():
                    blocks[:] = [block for block in blocks if block["id"] != id_]
                return httpx.Response(200, json={"id": id_, "in_trash": True})
        raise AssertionError(f"not a request Notion knows: {request.method} {request.url}")

    def _block(self, id_: str) -> dict[str, Any]:
        return next(
            block for blocks in self.blocks.values() for block in blocks if block["id"] == id_
        )

    def _add_page(self, body: dict[str, Any]) -> httpx.Response:
        parent = body["parent"]
        assert parent == {"type": "workspace", "workspace": True} or parent["page_id"] in self.pages
        id_ = str(uuid4())
        title = body["properties"]["title"]["title"][0]["text"]["content"]
        self.pages[id_] = {"title": title, "in_trash": False, "parent": parent}
        self.blocks[id_] = []
        return httpx.Response(200, json={"id": id_})

    def _add_blocks(self, id_: str, body: dict[str, Any]) -> httpx.Response:
        assert 0 < len(body["children"]) <= 100
        for block in body["children"]:
            if wrong := self._wrong(block):
                return _error(400, wrong)
        added = [_stored(block) for block in body["children"]]
        there = self.blocks[id_]
        match body["position"]:
            case {"type": "end"}:
                at = len(there)
            case {"type": "start"}:
                at = 0
            case {"type": "after_block", "after_block": {"id": before}}:
                at = [block["id"] for block in there].index(before) + 1
        there[at:at] = added
        return httpx.Response(200, json={"results": added})

    def _wrong(self, block: dict[str, Any]) -> str | None:
        content = block[block["type"]]
        parts = content.get("rich_text", [])
        if len(parts) > 100:
            return "rich_text.length should be ≤ 100"
        for part in parts:
            text = part.get("text", {})
            if len(text.get("content", "")) > 2000:
                return "text.content.length should be ≤ 2000"
            url = (text.get("link") or {}).get("url", "https://ok.example")
            if not url.startswith(("http", "mailto:")) or len(url) > 2000:
                return "Invalid URL for link."
            if "localhost" in url and not self.takes_local_links:
                return "Invalid URL for link."
        return None


def _error(status: int, message: str) -> httpx.Response:
    return httpx.Response(status, json={"object": "error", "message": message})


def _text(content: str) -> dict[str, Any]:
    return {"type": "text", "text": {"content": content}}


def _stored(block: dict[str, Any]) -> dict[str, Any]:
    """As Notion gives it back: with what was left out filled in."""
    kind = block["type"]
    content = copy.deepcopy(block[kind])
    for part in content.get("rich_text", []):
        part.setdefault("type", "text")
        shown = part.get("text", {}).get("content") or part.get("equation", {}).get("expression")
        part["plain_text"] = shown
        part["href"] = (part.get("text", {}).get("link") or {}).get("url")
        names = ("bold", "italic", "strikethrough", "underline", "code")
        part["annotations"] = {
            **dict.fromkeys(names, False),
            "color": "default",
            **part.get("annotations", {}),
        }
    return {"id": str(uuid4()), "type": kind, "has_children": False, kind: content}


def _plain(block: dict[str, Any]) -> str:
    content = block[block["type"]]
    return "".join(p["plain_text"] for p in content.get("rich_text", [])) or str(
        content.get("expression", "")
    )
