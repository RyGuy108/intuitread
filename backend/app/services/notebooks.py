"""What a notebook's document holds, as far as the server needs to know.

The editor (frontend/src/lib/notebook-schema.ts) decides what a document looks like. Three of its
nodes come from a paper: "passage" (a quotation), "figure" and "citation". They name the paper in
``attrs.paperId`` and keep the page and the quoted words, so that a click leads back to them. A
citation of something outside the library has ``attrs.sourceId`` instead.
"""

from collections.abc import Callable, Iterator
from typing import Any

EXCERPT = 240
# Nodes that stand on lines of their own.
_INLINE = {"text", "citation", "inlineMath", "hardBreak"}

Node = dict[str, Any]


def children_of(node: Node) -> list[Node]:
    inside = node.get("content")
    return (
        [child for child in inside if isinstance(child, dict)] if isinstance(inside, list) else []
    )


def attrs_of(node: Node) -> dict[str, Any]:
    attrs = node.get("attrs")
    return attrs if isinstance(attrs, dict) else {}


def _nodes(document: Node) -> Iterator[Node]:
    # Not recursive: a document comes from outside, and may be nested deeper than Python allows.
    waiting = [document]
    while waiting:
        node = waiting.pop()
        yield node
        waiting.extend(reversed(children_of(node)))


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
            parts.append(str(attrs_of(node).get("quote", "")))
        elif kind == "hardBreak":
            parts.append(" ")
    return " ".join("".join(parts).split())


def is_empty(document: Node) -> bool:
    """Only paragraphs without anything in them, as a new notebook is."""
    blank = {"doc", "paragraph", "hardBreak"}
    return all(
        node.get("type") in blank
        or (node.get("type") == "text" and not str(node.get("text")).strip())
        for node in _nodes(document)
    )


def excerpt_of(text: str) -> str:
    if len(text) <= EXCERPT:
        return text
    return text[:EXCERPT].rsplit(" ", 1)[0].rstrip(" ,;:.") + "…"


def cited_papers(document: Node) -> set[str]:
    return {str(paper) for node in _nodes(document) if (paper := attrs_of(node).get("paperId"))}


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
            waiting.extend(children_of(node))
    return root
