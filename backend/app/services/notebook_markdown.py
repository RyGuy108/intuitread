"""A notebook as Markdown, for the reader's notes app.

Its nodes are the editor's (frontend/src/lib/notebook-schema.ts, app.services.notebooks). What came
from a paper links to the note on that paper and to the page in IntuitRead.
"""

import json
import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from difflib import SequenceMatcher
from typing import Any, Protocol
from urllib.parse import quote as percent_encode
from uuid import uuid4

from app.db.models import Notebook
from app.services.markdown_export import FORMATTING, STARTS_BLOCK, NoteItem, as_written, paper_url
from app.services.notebooks import (
    Node,
    footnotes_of,
    link_words,
    numbers_of,
    plain_text,
    side_of,
    statements_of,
)
from app.services.notebooks import _attrs as attrs_of
from app.services.notebooks import _children as children_of

# Lists in lists in quotes: far more than anyone writes, and fewer than Python can follow.
_DEEPEST = 40
_MARKS = {"bold": "**", "italic": "*", "strike": "~~"}
_BLOCK = "block:"


class Work(Protocol):
    title: Any
    authors: Any
    year: Any
    doi: Any
    arxiv_id: Any
    source_url: Any


@dataclass
class CitedWork:
    """As it was when it was cited, for one that has left the library."""

    title: str
    authors: list[str]
    year: int | None
    doi: str | None
    arxiv_id: str | None
    source_url: str | None

    @classmethod
    def kept_in(cls, attrs: Mapping[str, Any]) -> "CitedWork | None":
        work = attrs.get("work")
        if not isinstance(work, dict):
            return None
        authors = work.get("authors")
        year = work.get("year")
        return cls(
            title=str(work.get("title") or ""),
            authors=[str(author) for author in authors] if isinstance(authors, list) else [],
            year=year if isinstance(year, int) else None,
            doi=_text_or_none(work.get("doi")),
            arxiv_id=_text_or_none(work.get("arxiv_id")),
            source_url=_text_or_none(work.get("source_url")),
        )


@dataclass(frozen=True)
class NotebookLinks:
    app_url: str
    # Papers in the library and sources outside it, by id.
    works: Mapping[str, Work]
    papers: frozenset[str]
    # A link to the note on a paper, with these words.
    note: Callable[[str, str], str]
    # The names of the notebooks, by id, as they are now.
    notebooks: Mapping[str, str]
    # The app shows tables that are written in Markdown, and <sup> and <sub>.
    rich: bool = True
    # What this notebook's figures, tables and equations are called, and its footnotes' numbers.
    numbers: Mapping[int, str] = field(default_factory=dict)


def notebook_items(
    notebook: Notebook,
    links: NotebookLinks,
    known: Sequence[tuple[str, str]],
    *,
    front_matter: bool,
) -> list[NoteItem]:
    """The title, the details and every block of the writing.

    Blocks have no names of their own in the editor. ``known`` is how they were written last, by
    key and in order: a block that was changed keeps its key, and so its place and what else is
    known of it."""
    title = " ".join(notebook.title.split())
    address = f"{links.app_url}/notebooks/{notebook.id}"
    heading = NoteItem("title", f"# {title}")
    if front_matter:
        front = {"title": title, "source": address, "intuitread_id": notebook.id}
        lines = [f"{key}: {json.dumps(value, ensure_ascii=False)}" for key, value in front.items()]
        details = "\n".join(["---", *lines, "tags: [notebook]", "---"])
        items = [NoteItem("details", details), heading]
    else:
        items = [heading, NoteItem("details", f"[Open the notebook in IntuitRead]({address})")]
    footnotes = {id(node): str(at) for at, node in enumerate(footnotes_of(notebook.content), 1)}
    numbers = numbers_of(notebook.content) if notebook.numbered else {}
    statements = statements_of(notebook.content)
    links = replace(links, numbers={**numbers, **footnotes, **statements})
    blocks = [text for node in children_of(notebook.content) if (text := _block(node, links, 0))]
    for node in footnotes_of(notebook.content):
        words = _escaped(" ".join(str(attrs_of(node).get("text") or "").split()))
        number = footnotes[id(node)]
        blocks.append(f"[^{number}]: {words}" if links.rich else f"^{number} {words}")
    return items + _keyed([pair for pair in known if pair[0].startswith(_BLOCK)], blocks)


def _keyed(known: Sequence[tuple[str, str]], blocks: Sequence[str]) -> list[NoteItem]:
    # Most often one block has changed, and the rest needs no comparing.
    first, most = 0, min(len(known), len(blocks))
    while first < most and known[first][1] == blocks[first]:
        first += 1
    keys = [key for key, _ in known[:first]]
    all_blocks, known, blocks = blocks, known[first:], blocks[first:]
    before = [markdown for _, markdown in known]
    matcher = SequenceMatcher(None, before, blocks, autojunk=False)
    for _, start, end, new_start, new_end in matcher.get_opcodes():
        same = [key for key, _ in known[start:end]][: new_end - new_start]
        keys += same
        keys += [f"{_BLOCK}{uuid4().hex[:12]}" for _ in range(new_end - new_start - len(same))]
    return [NoteItem(key, block) for key, block in zip(keys, all_blocks, strict=True)]


def _block(node: Node, links: NotebookLinks, depth: int) -> str:
    if depth > _DEEPEST:
        return as_written(plain_text(node))
    attrs = attrs_of(node)
    number = links.numbers.get(id(node), "")
    match node.get("type"):
        case "heading":
            level = min(max(_number(attrs.get("level")) or 1, 1), 5)
            words = _line(node, links).replace("  \n", " ")
            return f"{'#' * (level + 1)} {words}" if words else ""
        case "blockquote":
            return _prefixed(_blocks(node, links, depth), "> ")
        case "passage":
            quote = as_written(" ".join(str(attrs.get("quote") or "").split()))
            return f"> {quote} {_citation(attrs, links)}".rstrip()
        case "figure":
            label = " ".join(str(attrs.get("label") or "").split())
            caption = " ".join(str(attrs.get("caption") or "").split())
            if not caption.lower().startswith(label.lower()):
                caption = f"{label}: {caption}"
            words = _escaped(_numbered(number, caption) or label or "Picture")
            return f"*{words}* {_citation(attrs, links)}".rstrip()
        case "image":
            words = " ".join(str(attrs.get("caption") or attrs.get("alt") or "").split())
            return f"*{_escaped(_numbered(number, words) or 'Picture')}*"
        case "argument":
            return _blocks(_claim_in_bold(node), links, depth)
        case "argumentGroup":
            return f"*{side_of(node)}*\n\n{_blocks(node, links, depth)}"
        case "statement":
            head = f"**{_escaped(number or 'Theorem.')}**"
            first, *rest = children_of(node) or [{}]
            inside = _blocks({**node, "content": rest}, links, depth)
            if first.get("type") == "paragraph":
                start = f"{head} {_line(first, links)}".rstrip()
            else:
                start = "\n\n".join(filter(None, (head, _block(first, links, depth + 1))))
            return "\n\n".join(filter(None, (start, inside)))
        case "bulletList":
            return _list(node, links, depth, None)
        case "orderedList":
            return _list(node, links, depth, _number(attrs.get("start")) or 1)
        case "taskList":
            return _list(node, links, depth, None)
        case "pageBreak" | "contents":
            return ""
        case "codeBlock":
            code = "".join(str(child.get("text", "")) for child in children_of(node))
            fence = "`" * max([3, *(len(run) + 1 for run in re.findall(r"`{3,}", code))])
            language = re.sub(r"[^\w+#-]", "", str(attrs.get("language") or ""))
            return f"{fence}{language}\n{code}\n{fence}"
        case "blockMath":
            latex = re.sub(r"\n\s*\n", "\n", str(attrs.get("latex") or "").strip())
            equation = f"$$\n{latex}\n$$" if latex else ""
            return f"{equation}\n\n({number.split()[-1]})" if number else equation
        case "horizontalRule":
            return "---"
        case "table":
            caption = " ".join(str(attrs.get("caption") or "").split())
            caption = _escaped(_numbered(number, caption))
            table = _table(node, links)
            return f"*{caption}*\n\n{table}" if caption and table else table
        case _:
            return "\n".join(_not_a_mark(line) for line in _line(node, links).split("\n"))


def _claim_in_bold(argument: Node) -> Node:
    claim, *groups = children_of(argument) or [{}]
    words = []
    for child in children_of(claim):
        marks = [mark for mark in child.get("marks") or [] if isinstance(mark, dict)]
        if child.get("type") == "text" and all(mark.get("type") != "bold" for mark in marks):
            child = {**child, "marks": [*marks, {"type": "bold"}]}
        words.append(child)
    return {**argument, "content": [{**claim, "content": words}, *groups]}


def _numbered(number: str, caption: str) -> str:
    return ". ".join(part for part in (number, caption) if part)


def _blocks(node: Node, links: NotebookLinks, depth: int) -> str:
    blocks = (_block(child, links, depth + 1) for child in children_of(node))
    return "\n\n".join(block for block in blocks if block)


def _list(node: Node, links: NotebookLinks, depth: int, start: int | None) -> str:
    items = []
    for index, item in enumerate(children_of(node)):
        mark = "- " if start is None else f"{start + index}. "
        box = ""
        if item.get("type") == "taskItem":
            box = "[x] " if attrs_of(item).get("checked") is True else "[ ] "
        # A list inside follows its item without an empty line.
        text = re.sub(r"\n\n(?=(?:- |\d+\. ))", "\n", _blocks(item, links, depth + 1))
        inside = [" " * len(mark) + line if line else "" for line in text.split("\n")]
        items.append(mark + box + "\n".join(inside)[len(mark) :])
    return "\n".join(item.rstrip() for item in items)


def _table(node: Node, links: NotebookLinks) -> str:
    rows = [
        [" ".join(filter(None, (_line(part, links) for part in children_of(cell)))) for cell in row]
        for row in (children_of(row) for row in children_of(node))
        if row
    ]
    rows = [[cell.replace("  \n", " ") for cell in row] for row in rows]
    if not any(any(row) for row in rows):
        return ""
    if not links.rich:
        return "  \n".join(" · ".join(cell or "–" for cell in row) for row in rows)
    lines = [f"| {' | '.join(_in_cell(cell) or ' ' for cell in row)} |" for row in rows]
    return "\n".join([lines[0], "|" + " --- |" * len(rows[0]), *lines[1:]])


def _in_cell(text: str) -> str:
    # Also in the links between notes, as Obsidian asks for.
    return re.sub(r"(?<!\\)\|", r"\\|", text)


def _line(node: Node, links: NotebookLinks) -> str:
    parts = []
    for child in children_of(node):
        attrs = attrs_of(child)
        match child.get("type"):
            case "text":
                parts.append(_marked(child, links))
            case "citation":
                parts.append(_citation(attrs, links))
            case "notebookLink":
                parts.append(_notebook_link(attrs, links))
            case "ownRef":
                parts.append(_escaped(str(attrs.get("label") or "")))
            case "footnote":
                number = links.numbers.get(id(child), "")
                parts.append(f"[^{number}]" if links.rich else f"^{number}")
            case "inlineMath":
                latex = " ".join(str(attrs.get("latex") or "").split())
                parts.append(f"${latex}$" if latex else "")
            case "hardBreak":
                parts.append("  \n")
            case _:
                parts.append(_escaped(plain_text(child)))
    return "".join(parts).strip()


def _marked(node: Node, links: NotebookLinks) -> str:
    text = re.sub(r"\s+", " ", str(node.get("text", "")))
    marks = node.get("marks")
    found = {
        str(mark.get("type")): attrs_of(mark)
        for mark in (marks if isinstance(marks, list) else [])
        if isinstance(mark, dict)
    }
    # Marks hug the words: "**bold **" is not bold.
    words = text.strip()
    if not words:
        return text
    start = text[: len(text) - len(text.lstrip())]
    end = text[len(text.rstrip()) :]
    if "code" in found:
        fence = "`" * max([1, *(len(run) + 1 for run in re.findall(r"`+", words))])
        space = " " if "`" in words else ""
        words = f"{fence}{space}{words}{space}{fence}"
    else:
        words = _escaped(words)
    for name, mark in _MARKS.items():
        if name in found:
            words = f"{mark}{words}{mark}"
    for name, tag, sign in (("superscript", "sup", "^"), ("subscript", "sub", "\\_")):
        if name in found:
            words = f"<{tag}>{words}</{tag}>" if links.rich else f"{sign}{words}"
    if href := str(found.get("link", {}).get("href") or ""):
        words = f"[{words}]({_address(href)})"
    return start + words + end


def _citation(attrs: Mapping[str, Any], links: NotebookLinks) -> str:
    """ "(Vaswani et al., 2017, p. 3)": the name leads to the note on the paper, or to a source
    outside the library, and the page to the passage in IntuitRead."""
    paper_id = str(attrs.get("paperId") or "")
    cited = paper_id or str(attrs.get("sourceId") or "")
    work: Work | None = links.works.get(cited) or CitedWork.kept_in(attrs)
    if work is None:
        return ""
    page = _number(attrs.get("page"))
    place = str(attrs.get("object") or "") or (f"p. {page}" if page else "")
    if not attrs.get("showPage", True) and not attrs.get("object"):
        place = ""
    place = _escaped(place)
    if place and paper_id in links.papers:
        quote = " ".join(str(attrs.get("quote") or "").split())
        place = f"[{place}]({paper_url(links.app_url, paper_id, page, quote)})"
    names, year = _names(work), str(work.year or "")
    if attrs.get("narrative"):
        inside = ", ".join(filter(None, (year, place)))
        return _to_work(names, paper_id, work, links) + (f" ({inside})" if inside else "")
    called = _to_work(", ".join(filter(None, (names, year))), paper_id, work, links)
    return f"({', '.join(filter(None, (called, place)))})"


def _notebook_link(attrs: Mapping[str, Any], links: NotebookLinks) -> str:
    linked = str(attrs.get("notebookId") or "")
    title = links.notebooks.get(linked, str(attrs.get("title") or ""))
    words = _escaped(link_words(title, str(attrs.get("heading") or "")))
    return f"[{words}]({links.app_url}/notebooks/{linked})" if linked in links.notebooks else words


def _to_work(words: str, paper_id: str, work: Work, links: NotebookLinks) -> str:
    # What would end the link early.
    words = " ".join(re.sub(r"[\[\]|]", " ", words).split())
    if paper_id in links.papers:
        return links.note(paper_id, words)
    if work.doi:
        address = f"https://doi.org/{percent_encode(work.doi, safe='/')}"
    elif work.arxiv_id:
        address = f"https://arxiv.org/abs/{percent_encode(work.arxiv_id, safe='/')}"
    else:
        address = _address(work.source_url or "")
    return f"[{_escaped(words)}]({address})" if address else _escaped(words)


def _names(work: Work) -> str:
    names = [name for author in work.authors or [] if (name := _surname(str(author)))]
    if len(names) > 2:
        return f"{names[0]} et al."
    return " and ".join(names) or " ".join(str(work.title).split())


def _surname(name: str) -> str:
    words = re.sub(r"[{}]", "", name).split(",")[0].split()
    return (" ".join(words) if "," in name else words[-1]) if words else ""


def _escaped(text: str) -> str:
    return re.sub(r"\](?=\()", r"\\]", FORMATTING.sub(lambda match: "\\" + match.group(), text))


def _not_a_mark(line: str) -> str:
    """The start of a line that would make it a list, a heading or a quotation."""
    return STARTS_BLOCK.sub(
        lambda m: m.group() + "\\" if m.group()[0].isdigit() else "\\" + m.group(), line
    )


def _address(url: str) -> str:
    return percent_encode(url, safe=":/?#@!$&'*+,;=%~[]")


def _prefixed(text: str, mark: str) -> str:
    return "\n".join((mark + line).rstrip() for line in text.split("\n")) if text else ""


def _number(value: object) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def _text_or_none(value: object) -> str | None:
    return value if isinstance(value, str) and value else None
