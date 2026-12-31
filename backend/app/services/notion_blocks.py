"""Turns Markdown into Notion's blocks.

https://developers.notion.com/reference/block

Every block stands on its own, also the items of a list inside a list: the reader can then change
or delete any of them in Notion, and it shows.
"""

import hashlib
import json
from collections.abc import Mapping, Sequence
from typing import Any
from urllib.parse import urlsplit

from markdown_it import MarkdownIt
from markdown_it.token import Token
from mdit_py_plugins.dollarmath import dollarmath_plugin

# Notion's own limits (https://developers.notion.com/reference/request-limits).
MAX_TEXT = 2000
MAX_EQUATION = 1000
MAX_LINK = 2000
MAX_PARTS = 100

type Block = dict[str, Any]
type RichText = list[dict[str, Any]]

_markdown = MarkdownIt("commonmark", {"html": False}).enable("strikethrough").use(dollarmath_plugin)
_STYLES = {"strong": "bold", "em": "italic", "s": "strikethrough"}
_PLAIN = {
    "bold": False,
    "italic": False,
    "strikethrough": False,
    "underline": False,
    "code": False,
    "color": "default",
}


def blocks_of(markdown: str) -> list[Block]:
    blocks: list[Block] = []
    # What encloses the text that comes next: quotes and list items, innermost last.
    around: list[str] = []
    fresh = False
    for token in _markdown.parse(markdown):
        match token.type:
            case "blockquote_open":
                around.append("quote")
                fresh = True
            case "list_item_open":
                numbered = token.markup in (".", ")")
                around.append("numbered_list_item" if numbered else "bulleted_list_item")
                fresh = True
            case "blockquote_close" | "list_item_close":
                around.pop()
            case "heading_open":
                heading = f"heading_{min(int(token.tag[1:]), 3)}"
                around.append(heading)
                fresh = True
            case "heading_close":
                around.pop()
            case "inline":
                # A second paragraph in a list item is no item of its own; in a quote it is quoted.
                kind = around[-1] if around else "paragraph"
                if kind.endswith("list_item") and not fresh:
                    kind = "paragraph"
                fresh = False
                blocks += _text_blocks(kind, _rich_text(token.children or []))
            case "fence" | "code_block":
                parts = _split(token.content.rstrip("\n"), {})
                for start in range(0, len(parts), MAX_PARTS):
                    code = {"rich_text": parts[start : start + MAX_PARTS], "language": "plain text"}
                    blocks.append(_block("code", code))
            case "math_block" | "math_block_label":
                formula = token.content.strip()
                if len(formula) <= MAX_EQUATION:
                    blocks.append(_block("equation", {"expression": formula}))
                else:
                    blocks += _text_blocks("paragraph", _split(formula, {"code": True}))
            case "hr":
                blocks.append(_block("divider", {}))
    return blocks


def _block(kind: str, content: dict[str, Any]) -> Block:
    return {"object": "block", "type": kind, kind: content}


def _text_blocks(kind: str, parts: RichText) -> list[Block]:
    return [
        _block(kind, {"rich_text": parts[start : start + MAX_PARTS]})
        for start in range(0, len(parts), MAX_PARTS)
    ]


def _rich_text(tokens: Sequence[Token]) -> RichText:
    parts: RichText = []
    style: dict[str, bool] = {}
    link: str | None = None
    for token in tokens:
        name = token.type.removesuffix("_open").removesuffix("_close")
        if name in _STYLES:
            style = {**style, _STYLES[name]: token.nesting > 0}
        elif name == "link":
            link = _address(token.attrGet("href")) if token.nesting > 0 else None
        elif token.type in ("softbreak", "hardbreak"):
            parts += _split("\n", style, link)
        elif token.type == "code_inline":
            parts += _split(token.content, {**style, "code": True}, link)
        elif token.type == "math_inline" and len(token.content) <= MAX_EQUATION:
            parts.append({"type": "equation", "equation": {"expression": token.content}})
        elif token.type == "image":
            # Never loaded in IntuitRead either: the reader sees what it is and can open it.
            address = _address(token.attrGet("src"))
            parts += _split(token.content or address or "", style, link or address)
        else:
            parts += _split(token.content, style, link)
    return _joined(parts)


def _address(url: object) -> str | None:
    """Notion turns away the whole note for a link it does not take."""
    if not isinstance(url, str) or len(url) > MAX_LINK:
        return None
    try:
        found = urlsplit(url)
    except ValueError:
        return None
    web = found.scheme in ("http", "https") and bool(found.netloc)
    return url if web or found.scheme == "mailto" else None


def _split(text: str, style: Mapping[str, bool], link: str | None = None) -> RichText:
    return [
        {
            "type": "text",
            "text": {
                "content": text[start : start + MAX_TEXT],
                "link": {"url": link} if link else None,
            },
            "annotations": {name: True for name, on in style.items() if on},
        }
        for start in range(0, len(text), MAX_TEXT)
    ]


def _joined(parts: RichText) -> RichText:
    """Text that looks the same in one part, as Markdown gives a part for every line."""
    joined: RichText = []
    for part in parts:
        last = joined[-1] if joined else None
        if (
            last
            and last["type"] == part["type"] == "text"
            and last["annotations"] == part["annotations"]
            and last["text"]["link"] == part["text"]["link"]
            and len(last["text"]["content"]) + len(part["text"]["content"]) <= MAX_TEXT
        ):
            last["text"]["content"] += part["text"]["content"]
        else:
            joined.append(part)
    return joined


def without_links(blocks: Sequence[Block], start: str) -> list[Block]:
    """The same blocks without the links to addresses that begin with ``start``."""
    copies: list[Block] = json.loads(json.dumps(blocks))
    for block in copies:
        for part in block[block["type"]].get("rich_text", []):
            link = part.get("text", {}).get("link")
            if link and link["url"].startswith(start):
                part["text"]["link"] = None
    return copies


def shape_of(block: Block) -> str:
    """Changes when the reader changes the block in Notion, or puts something inside it. Of a block
    as Notion gives it."""
    kind = block["type"]
    content = block.get(kind) or {}
    # The same text can come back in other parts than it was sent in.
    texts: list[list[Any]] = []
    for part in content.get("rich_text", []):
        looks = [part.get("href"), {**_PLAIN, **part.get("annotations", {})}, part.get("type")]
        if texts and texts[-1][1] == looks and part.get("type") == "text":
            texts[-1][0] += part.get("plain_text", "")
        else:
            texts.append([part.get("plain_text", ""), looks])
    seen = [kind, texts, content.get("expression"), bool(block.get("has_children"))]
    return hashlib.sha256(json.dumps(seen, sort_keys=True).encode()).hexdigest()[:16]
