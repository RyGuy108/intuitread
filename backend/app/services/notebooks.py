"""What a notebook's document holds, as far as the server needs to know.

The editor (frontend/src/lib/notebook-schema.ts) decides what a document looks like. Three of its
nodes come from a paper: "passage" (a quotation), "figure" and "citation". They name the paper in
``attrs.paperId`` and keep the page and the quoted words, so that a click leads back to them. A
citation of something outside the library has ``attrs.sourceId`` instead. The reader's own pictures
are "image" nodes, which name their file in ``attrs.imageId`` (app.api.routes.notebook_images).
A "notebookLink" leads to another notebook (``attrs.notebookId``), or to a heading in it that has
the same ``attrs.anchor`` as the link's ``attrs.headingId``. It keeps the names it was made with.
A "footnote" holds its words in ``attrs.text``. An "ownRef" refers to a figure, table or equation of
the notebook by its anchor; the editor keeps what that is called now in ``attrs.label``.
An "argument" is a claim, its first paragraph, and an "argumentGroup" for each side that has notes
(``attrs.side``). A "statement" is a theorem, a definition or the like, with its ``attrs.kind`` and
``attrs.title``. What the writer suggested to take out has the mark "suggestDelete" and is left out
wherever a notebook is read here.
"""

import re
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

EXCERPT = 240
# Nodes that stand on lines of their own.
_INLINE = {"text", "citation", "inlineMath", "hardBreak", "notebookLink", "footnote", "ownRef"}

Node = dict[str, Any]


def _children(node: Node) -> list[Node]:
    inside = node.get("content")
    return (
        [child for child in inside if isinstance(child, dict) and not _taken_out(child)]
        if isinstance(inside, list)
        else []
    )


def _taken_out(node: Node) -> bool:
    marks = node.get("marks")
    return isinstance(marks, list) and any(
        isinstance(mark, dict) and mark.get("type") == "suggestDelete" for mark in marks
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


def link_words(title: str, heading: str) -> str:
    return " › ".join(part for part in (title or "Untitled notebook", heading) if part)


def _link_words(node: Node) -> str:
    attrs = _attrs(node)
    return link_words(str(attrs.get("title") or ""), str(attrs.get("heading") or ""))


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
        elif kind == "notebookLink":
            parts.append(_link_words(node))
        elif kind == "ownRef":
            parts.append(str(_attrs(node).get("label") or ""))
        elif kind == "footnote":
            parts.append(f" ({_attrs(node).get('text') or ''}) ")
        elif kind == "hardBreak":
            parts.append(" ")
    return " ".join("".join(parts).split())


def word_count(text: str) -> int:
    return sum(any(c.isalnum() for c in word) for word in text.split())


@dataclass(frozen=True)
class Block:
    """A paragraph, quotation, table or list item, with the citations that stand in it."""

    # Which of the blocks of the document it is in, counted from 0.
    at: int
    text: str
    # The editor's nodes, which can be put into another notebook as they are.
    content: list[Node]


_LISTS = {"bulletList", "orderedList", "taskList"}


def blocks_of(document: Node, *, headings: bool = False) -> Iterator[Block]:
    """The notebook in pieces that can be read by themselves. Headings say nothing alone, so they
    are left out unless asked for."""
    for at, node in enumerate(_children(document)):
        if node.get("type") == "heading" and not headings:
            continue
        items = _children(node) if node.get("type") in _LISTS else []
        for content in [_children(item) for item in items] or [[node]]:
            text = plain_text({"type": "doc", "content": content})
            if text:
                yield Block(at, text, content)


_SIDES = {"supports": "Supports", "disagrees": "Disagrees"}


def side_of(group: Node) -> str:
    """What a group of an argument outline is called."""
    return _SIDES.get(str(_attrs(group).get("side")), "Unsure")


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
    return {str(paper) for node in _nodes(document) if (paper := _attrs(node).get("paperId"))}


def own_pictures(document: Node) -> set[str]:
    return {str(image) for node in _nodes(document) if (image := _attrs(node).get("imageId"))}


@dataclass(frozen=True)
class Heading:
    text: str
    level: int
    # What links know it by, once there is one.
    anchor: str | None


def headings_of(document: Node) -> list[Heading]:
    """In the order they are read, the empty ones too."""
    found = []
    for node in _nodes(document):
        if node.get("type") == "heading":
            attrs = _attrs(node)
            level, anchor = attrs.get("level"), attrs.get("anchor")
            found.append(
                Heading(
                    plain_text(node),
                    level if isinstance(level, int) else 1,
                    str(anchor) if anchor else None,
                )
            )
    return found


@dataclass(frozen=True)
class LinkedFrom:
    """A place in a notebook that leads to another one."""

    # Which of the links of its document it is, and the block it is in, counted from 0.
    at: int
    block: int
    sentence: str


def links_to(document: Node, notebook_id: str) -> list[LinkedFrom]:
    """Where a document links to a notebook, in the order it is read."""
    found: list[LinkedFrom] = []
    at = 0
    for block, top in enumerate(_children(document)):
        for node in _nodes(top):
            inside = _children(node)
            links = [child for child in inside if child.get("type") == "notebookLink"]
            sentences = _sentences_with(inside, "notebookLink") if links else {}
            for link in links:
                if _attrs(link).get("notebookId") == notebook_id:
                    found.append(LinkedFrom(at, block, sentences.get(id(link), "")))
                at += 1
    return found


def footnotes_of(document: Node) -> list[Node]:
    return [node for node in _nodes(document) if node.get("type") == "footnote"]


def numbers_of(document: Node) -> dict[int, str]:
    """What each figure, table and equation is called where they are numbered, by the node's
    ``id``. The editor counts the same way (frontend/src/lib/notebook-numbers.ts)."""
    found: dict[int, str] = {}
    counts = {"Figure": 0, "Table": 0, "Equation": 0}
    waiting = [document]
    while waiting:
        node = waiting.pop()
        kind, attrs = node.get("type"), _attrs(node)
        name = None
        if kind == "figure":
            source = str(attrs.get("label") or "")
            name = "Table" if re.match(r"table\b", source, re.IGNORECASE) else "Figure"
        elif kind == "image":
            name = "Figure"
        elif kind == "table":
            name = "Table"
        elif kind == "blockMath":
            latex = str(attrs.get("latex") or "")
            # One that the writer numbered with \tag keeps that.
            name = "Equation" if latex.strip() and "\\tag" not in latex else None
        if name:
            counts[name] += 1
            found[id(node)] = f"{name} {counts[name]}"
        # What stands in the cells of a table is part of it.
        if kind != "table":
            waiting.extend(reversed(_children(node)))
    return found


_COUNTED = {
    "Theorem",
    "Lemma",
    "Proposition",
    "Corollary",
    "Definition",
    "Assumption",
    "Hypothesis",
    "Example",
}


def statements_of(document: Node) -> dict[int, str]:
    """What stands before each theorem, definition and proof, by the node's ``id``: "Theorem 2
    (Central limit)." They are numbered in every notebook, each kind for itself."""
    found: dict[int, str] = {}
    counts: dict[str, int] = {}
    waiting = [document]
    while waiting:
        node = waiting.pop()
        if node.get("type") == "statement":
            attrs = _attrs(node)
            kind = str(attrs.get("kind") or "")
            kind = kind if kind in _COUNTED or kind in ("Remark", "Proof") else "Theorem"
            label = kind
            if kind in _COUNTED:
                counts[kind] = counts.get(kind, 0) + 1
                label = f"{kind} {counts[kind]}"
            title = " ".join(str(attrs.get("title") or "").split())
            found[id(node)] = f"{label} ({title})." if title else f"{label}."
        if node.get("type") != "table":
            waiting.extend(reversed(_children(node)))
    return found


SOURCES = {"passage", "figure", "citation"}
_SENTENCE_ENDS = re.compile(r"(?<=[.!?…])[\"”’)\]]*\s+(?=\S)")
# "Vaswani et al. show", "e.g. attention", "Fig. 2", "J. Ba": the full stop ends no sentence.
_SHORTENED = re.compile(
    r"(?:\b(?:et al|e\.g|i\.e|cf|vs|resp|approx|[Ff]igs?|[Ee]qs?|[Ss]ecs?|no|pp?|[A-Z]))\.$"
)
# Stands where a citation or a link is, so that its sentence can be told.
_MARKED = "\ufffc"


@dataclass(frozen=True)
class Use:
    """A place in a notebook that something from a paper stands behind."""

    # Which of the document's passages, figures and citations it is, counted from 0.
    at: int
    note_id: str | None
    page: int | None
    quote: str
    # "Figure 3", when it is one.
    label: str
    # What the writer wrote there; "" where the passage or figure stands by itself.
    sentence: str


def uses_of(document: Node, paper_id: str) -> list[Use]:
    """Where a notebook uses a paper, in the order it is read."""
    # Each line of writing with its citations, so that a citation is found with its sentence.
    sentences: dict[int, str] = {}
    for node in _nodes(document):
        inside = _children(node)
        if any(child.get("type") == "citation" for child in inside):
            sentences |= _sentences_with(inside, "citation")
    uses: list[Use] = []
    sources = (node for node in _nodes(document) if node.get("type") in SOURCES)
    for at, node in enumerate(sources):
        attrs = _attrs(node)
        if attrs.get("paperId") != paper_id:
            continue
        page = attrs.get("page")
        uses.append(
            Use(
                at=at,
                note_id=str(attrs["noteId"]) if attrs.get("noteId") else None,
                page=page if isinstance(page, int) else None,
                quote=str(attrs.get("quote") or ""),
                label=str(attrs.get("object") or attrs.get("label") or ""),
                sentence=sentences.get(id(node), ""),
            )
        )
    return uses


def _sentences_with(line: list[Node], kind: str) -> dict[int, str]:
    """The sentence around each node of this kind in a line of writing, by the node's ``id``."""

    def read(node: Node) -> str:
        mark = _MARKED if node.get("type") == kind else ""
        if node.get("type") == "text":
            return str(node.get("text", ""))
        if node.get("type") == "ownRef":
            return str(_attrs(node).get("label") or "")
        return mark + _link_words(node) if node.get("type") == "notebookLink" else mark or " "

    text = "".join(read(node) for node in line)
    ends = [
        match.end()
        for match in _SENTENCE_ENDS.finditer(text)
        if not _SHORTENED.search(text, 0, match.start()) and not text[match.end()].islower()
    ]
    starts = [0, *ends, len(text)]
    parts = [text[a:b] for a, b in zip(starts, starts[1:], strict=False)]
    # "It works. (Vaswani, 2017)": a citation after the full stop belongs to what it follows.
    for index in range(1, len(parts) if kind == "citation" else 0):
        leading = re.match(rf"(?:{_MARKED}\s*)+", parts[index])
        if leading:
            parts[index - 1] += leading[0]
            parts[index] = parts[index][leading.end() :]
    owners = [index for index, part in enumerate(parts) for _ in range(part.count(_MARKED))]
    said = [
        re.sub(r"\s+([.,;:!?])", r"\1", " ".join(p.replace(_MARKED, " ").split())) for p in parts
    ]
    marked = [node for node in line if node.get("type") == kind]
    return {id(node): said[owner] for node, owner in zip(marked, owners, strict=False)}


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


def own_links_to(document: Node, old: str, new: str) -> Node:
    """A copy of a notebook, whose links to its own headings lead to those of the copy."""
    return with_attrs(
        document,
        lambda attrs: {**attrs, "notebookId": new} if attrs.get("notebookId") == old else attrs,
    )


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
        elif kind == "notebookLink":
            add(_link_words(node))
        elif kind == "ownRef":
            add(str(attrs.get("label") or ""))
        elif kind == "footnote":
            add(f" (footnote: {attrs.get('text') or ''})")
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
            if kind == "argumentGroup":
                blocks.append(f"({side_of(node)}:)")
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
