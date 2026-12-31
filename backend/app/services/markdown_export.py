import json
import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from urllib.parse import quote as percent_encode

from app.db.models import Highlight, MarginNote, Paper, WebLink

# Long enough to find the passage again; a whole page of text would make an unwieldy address.
_LINKED_QUOTE = 300

# What Markdown, Obsidian or Notion would read as formatting in the words of a paper: "p*", "$5",
# "<s>", "[[1]]", "x_i_" and the like.
_FORMATTING = re.compile(r"[\\`*$<|]|\[(?=\[)|(?<!\w)_|_(?!\w)|~(?=~)|=(?==)|%(?=%)|(?<!\S)#(?=\S)")
_STARTS_BLOCK = re.compile(r"^(?:[-+>]|#+(?=\s)|\d+(?=[.)]\s))")


@dataclass(frozen=True)
class NoteItem:
    """A part of a paper's note that is added, changed and removed as one."""

    # Stays the same when the words change: "summary", or "highlight:<id>".
    key: str
    markdown: str


def paper_markdown(
    paper: Paper,
    highlights: Sequence[Highlight],
    margin_notes: Sequence[MarginNote],
    links: Callable[[str], str],
    *,
    app_url: str | None = None,
    front_matter: bool = True,
) -> str:
    """One Markdown file per paper: its details, summary, highlights and margin notes.

    ``links`` rewrites the [[links]] in the reader's own notes. With ``app_url``, page numbers link
    to their passage in IntuitRead. The details are YAML front matter, or a list under the title
    for an app that does not read that."""
    items = paper_items(
        paper, highlights, margin_notes, links, app_url=app_url, front_matter=front_matter
    )
    return "\n\n".join(item.markdown for item in items) + "\n"


def paper_items(
    paper: Paper,
    highlights: Sequence[Highlight],
    margin_notes: Sequence[MarginNote],
    links: Callable[[str], str],
    *,
    app_url: str | None = None,
    front_matter: bool = True,
) -> list[NoteItem]:
    """The parts of ``paper_markdown``, in order. None of them is empty."""
    title = NoteItem("title", f"# {' '.join(paper.title.split())}")
    details = "\n".join(_front_matter(paper) if front_matter else _details(paper, app_url))
    items = [NoteItem("details", details)] if details else []
    items.insert(1 if front_matter else 0, title)
    if paper.saved_note.strip():
        items.append(NoteItem("why", f"## Why I saved it\n\n{links(paper.saved_note.strip())}"))
    if paper.summary.strip():
        items.append(NoteItem("summary", f"## Summary\n\n{links(paper.summary.strip())}"))
    if highlights:
        items.append(NoteItem("highlights", "## Highlights"))
        for highlight in sorted(highlights, key=lambda h: (h.page_number, h.created_at)):
            text = " ".join(highlight.quote.split())
            page = _page(paper, highlight.page_number, app_url, text)
            written = f"> {as_written(text)} ({page})"
            if highlight.note.strip():
                written += f"\n\n{links(highlight.note.strip())}"
            if highlight.tags:
                written += f"\n\nTags: {', '.join(highlight.tags)}"
            items.append(NoteItem(f"highlight:{highlight.id}", written))
    if margin_notes:
        items.append(NoteItem("margin_notes", "## Margin notes"))
        for note in sorted(margin_notes, key=lambda n: (n.page_number, n.y)):
            page = _page(paper, note.page_number, app_url)
            written = f"**{page}.** {links(note.text.strip())}".rstrip()
            if note.tags:
                written += f"\n\nTags: {', '.join(note.tags)}"
            items.append(NoteItem(f"margin_note:{note.id}", written))
    return items


def websites_markdown(
    heading: str, websites: Sequence[WebLink], links: Callable[[str], str]
) -> str:
    """The websites kept in one folder, each with the reader's note on it."""
    lines = [f"# {heading}", ""]
    for website in websites:
        title = " ".join((website.title or website.url).split())
        # The words are the page's own, so none of them may end the link or start formatting.
        text = re.sub(r"[\\`*$<|\[\]_~]", r"\\\g<0>", title)
        address = percent_encode(website.url, safe=":/?#@!$&'*+,;=%~")
        lines += [f"## [{text}]({address})", ""]
        if website.note.strip():
            lines += [links(website.note.strip()), ""]
    return "\n".join(lines).rstrip() + "\n"


def as_written(text: str) -> str:
    """A paper's words, escaped so that a notes app shows them as they are."""
    escaped = _FORMATTING.sub(lambda match: "\\" + match.group(), text)
    # "1. " would start a list: the dot is escaped, as a digit can't be.
    return _STARTS_BLOCK.sub(
        lambda m: m.group() + "\\" if m.group()[0].isdigit() else "\\" + m.group(), escaped
    )


def paper_url(app_url: str, paper_id: str, page: int | None = None, quote: str = "") -> str:
    """Where the reader opens a paper, at a passage (read by frontend/src/lib/passage-link.ts)."""
    address = f"{app_url}/papers/{paper_id}"
    if page is not None:
        address += f"?page={page}"
        if len(quote) > _LINKED_QUOTE:
            quote = quote[:_LINKED_QUOTE].rsplit(" ", 1)[0]
        if quote:
            address += f"&quote={percent_encode(quote, safe='')}"
    return address


def _page(paper: Paper, page: int, app_url: str | None, quote: str = "") -> str:
    label = f"p. {page}"
    return f"[{label}]({paper_url(app_url, paper.id, page, quote)})" if app_url else label


def _front_matter(paper: Paper) -> list[str]:
    front = {
        "title": paper.title,
        "authors": list(paper.authors),
        "year": paper.year,
        "venue": paper.venue,
        "doi": paper.doi,
        "arxiv": paper.arxiv_id,
        "source": paper.source_url,
        "intuitread_id": paper.id,
    }
    lines = ["---"]
    for key, value in front.items():
        if value in (None, [], ""):
            continue
        lines.append(f"{key}: {json.dumps(value, ensure_ascii=False)}")
    return [*lines, "tags: [paper]", "---"]


def _details(paper: Paper, app_url: str | None) -> list[str]:
    details = {
        "Authors": as_written(", ".join(paper.authors)),
        "Year": str(paper.year or ""),
        "Venue": as_written(paper.venue or ""),
        "DOI": _link(paper.doi, "https://doi.org/"),
        "arXiv": _link(paper.arxiv_id, "https://arxiv.org/abs/"),
        "IntuitRead": f"[Open the paper]({paper_url(app_url, paper.id)})" if app_url else "",
    }
    return [f"- **{name}:** {value}" for name, value in details.items() if value]


def _link(identifier: str | None, site: str) -> str:
    return f"[{identifier}]({site}{percent_encode(identifier, safe='/')})" if identifier else ""
