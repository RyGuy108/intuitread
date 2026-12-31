"""What a notebook's document holds, as far as the server needs to know.

The editor (frontend/src/lib/notebook-schema.ts) decides what a document looks like. Three of its
nodes come from a paper: "passage" (a quotation), "figure" and "citation". They name the paper in
``attrs.paperId`` and keep the page and the quoted words, so that a click leads back to them. A
citation of something outside the library has ``attrs.sourceId`` instead. The reader's own pictures
are "image" nodes, which name their file in ``attrs.imageId`` (app.api.routes.notebook_images).
"""

from collections.abc import Callable, Iterator, Mapping, Sequence
from typing import Any

EXCERPT = 240
# Nodes that stand on lines of their own.
_INLINE = {"text", "citation", "inlineMath", "hardBreak"}

Node = dict[str, Any]


def _children(node: Node) -> list[Node]:
    inside = node.get("content")
    return (
        [child for child in inside if isinstance(child, dict)] if isinstance(inside, list) else []
    )


def _attrs(node: Node) -> dict[str, Any]:
    attrs = node.get("attrs")
    return attrs if isinstance(attrs, dict) else {}


def _nodes(document: Node) -> Iterator[Node]:
    # Not recursive: a document comes from outside, and may be nested deeper than Python allows.
    waiting = [document]
    while waiting:
        node = waiting.pop()
        yield node
        waiting.extend(reversed(_children(node)))


def plain_text(document: Node) -> str:
    """The words of a notebook, the quoted ones too."""
    parts: list[str] = []
    for node in _nodes(document):
        kind = node.get("type")
        if kind not in _INLINE:
            parts.append(" ")
        if kind == "text":
            parts.append(str(node.get("text", "")))
        elif kind == "passage":
            parts.append(str(_attrs(node).get("quote", "")))
        elif kind == "hardBreak":
            parts.append(" ")
    return " ".join("".join(parts).split())


def excerpt_of(text: str) -> str:
    if len(text) <= EXCERPT:
        return text
    return text[:EXCERPT].rsplit(" ", 1)[0].rstrip(" ,;:.") + "…"


def cited_papers(document: Node) -> set[str]:
    return {str(paper) for node in _nodes(document) if (paper := _attrs(node).get("paperId"))}


def own_pictures(document: Node) -> set[str]:
    return {str(image) for node in _nodes(document) if (image := _attrs(node).get("imageId"))}


def with_attrs(document: Node, change: Callable[[dict[str, Any]], dict[str, Any]]) -> Node:
    """The document again, with ``change`` made to what each node that has attributes holds."""
    root: Node = dict(document)
    waiting = [root]
    while waiting:
        node = waiting.pop()
        if isinstance(node.get("attrs"), dict):
            node["attrs"] = change(node["attrs"])
        if isinstance(node.get("content"), list):
            node["content"] = [
                dict(child) if isinstance(child, dict) else child for child in node["content"]
            ]
            waiting.extend(_children(node))
    return root


def written(document: Node, numbers: Mapping[str, int]) -> list[str]:
    """The notebook block by block as an AI reads it, in light Markdown. A citation of a paper is
    its number in ``numbers``, as "[P3, p. 4]"; anything else goes by its title."""

    def cited(attrs: dict[str, Any]) -> str:
        work = attrs.get("work")
        title = str(work.get("title") or "") if isinstance(work, dict) else ""
        number = numbers.get(str(attrs.get("paperId")))
        name = f"P{number}" if number else (title or "a source")
        page = f"p. {attrs['page']}" if attrs.get("page") else ""
        return (
            f"[{', '.join(part for part in (name, str(attrs.get('object') or ''), page) if part)}]"
        )

    blocks: list[str] = []
    mark = ""
    open_block = False

    def add(text: str) -> None:
        if open_block and blocks:
            blocks[-1] += text
        else:
            blocks.append(mark + text)

    for node in _nodes(document):
        kind, attrs = node.get("type"), _attrs(node)
        if kind == "text":
            add(str(node.get("text", "")))
        elif kind == "citation":
            add(cited(attrs))
        elif kind == "inlineMath":
            add(f"${attrs.get('latex', '')}$")
        elif kind == "hardBreak":
            add(" ")
        elif kind == "passage":
            blocks.append(f"> {attrs.get('quote', '')} {cited(attrs)}")
        elif kind == "figure":
            name = str(attrs.get("label") or "a picture")
            blocks.append(f"({name}: {attrs.get('caption') or 'no caption'}) {cited(attrs)}")
        elif kind == "image":
            said = str(attrs.get("caption") or attrs.get("alt") or "no caption")
            blocks.append(f"(the writer's own picture: {said})")
        elif kind == "blockMath":
            blocks.append(f"$${attrs.get('latex', '')}$$")
        elif kind in ("listItem", "taskItem"):
            mark = "- "
            open_block = False
            continue
        else:
            level = attrs.get("level")
            if kind == "heading" and isinstance(level, int):
                mark = "#" * (min(level, 6) + 1) + " "
            elif kind != "paragraph":  # the paragraph of a list's item keeps the item's mark
                mark = ""
            open_block = False
            if kind == "table" and attrs.get("caption"):
                blocks.append(f"(table: {attrs['caption']})")
            continue
        # What follows on the same line belongs to it, unless it was a block of its own.
        open_block = kind in _INLINE
        mark = ""
    return [block for block in (" ".join(block.split()) for block in blocks) if block]


def around(blocks: Sequence[str], paragraph: str, limit: int) -> str:
    """The notebook, or of a long one its headings and as much as fits around the paragraph the
    writer is at. Without one, that is its end."""
    whole = "\n".join(blocks)
    if len(whole) <= limit:
        return whole
    start = " ".join(paragraph.split())[:60]
    at = next((n for n, block in enumerate(blocks) if start and start in block), len(blocks) - 1)
    first = last = at
    size = len(blocks[at])
    while True:
        before = len(blocks[first - 1]) if first else None
        after = len(blocks[last + 1]) if last + 1 < len(blocks) else None
        # What comes before a paragraph says more about it than what comes after.
        if before is not None and size + before <= limit and at - first <= 2 * (last - at) + 1:
            first, size = first - 1, size + before
        elif after is not None and size + after <= limit:
            last, size = last + 1, size + after
        elif before is not None and size + before <= limit:
            first, size = first - 1, size + before
        else:
            break
    headings = "\n".join(b for b in blocks if b.startswith("#"))[:2_000]
    shown = "\n".join(blocks[first : last + 1])[:limit]
    return f"Its sections:\n{headings}\n\nThe part around what they are writing:\n{shown}"
