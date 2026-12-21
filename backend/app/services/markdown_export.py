import json
from collections.abc import Mapping, Sequence

from app.db.models import Highlight, MarginNote, Paper
from app.services.wikilinks import rewrite_for_export


def paper_markdown(
    paper: Paper,
    highlights: Sequence[Highlight],
    margin_notes: Sequence[MarginNote],
    titles: Mapping[str, str],
) -> str:
    """One Markdown file per paper: YAML front matter, summary, highlights, notes."""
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
    lines += ["tags: [paper]", "---", "", f"# {paper.title}", ""]
    if paper.summary.strip():
        lines += ["## Summary", "", rewrite_for_export(paper.summary.strip(), titles), ""]
    if highlights:
        lines += ["## Highlights", ""]
        for highlight in sorted(highlights, key=lambda h: (h.page_number, h.created_at)):
            quote = " ".join(highlight.quote.split())
            lines.append(f"> {quote} (p. {highlight.page_number})")
            if highlight.note.strip():
                lines += ["", rewrite_for_export(highlight.note.strip(), titles)]
            lines.append("")
    if margin_notes:
        lines += ["## Margin notes", ""]
        for note in sorted(margin_notes, key=lambda n: (n.page_number, n.y)):
            lines += [
                f"**p. {note.page_number}.** {rewrite_for_export(note.text.strip(), titles)}",
                "",
            ]
    return "\n".join(lines).rstrip() + "\n"
