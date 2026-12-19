import io
import json
import zipfile
from collections.abc import Mapping, Sequence

from app.db.models import Folder, Highlight, MarginNote, Paper
from app.services.wikilinks import rewrite_for_export, safe_filename


def paper_markdown(
    paper: Paper,
    highlights: Sequence[Highlight],
    margin_notes: Sequence[MarginNote],
    titles: Mapping[str, str],
) -> str:
    """One Obsidian-compatible note per paper: YAML front matter, summary, highlights, notes."""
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


def vault_zip(
    papers: Sequence[Paper],
    folders: Sequence[Folder],
    highlights: Mapping[str, Sequence[Highlight]],
    margin_notes: Mapping[str, Sequence[MarginNote]],
) -> bytes:
    titles = {paper.id: paper.title for paper in papers}
    by_id = {folder.id: folder for folder in folders}

    def folder_path(folder_id: str | None) -> str:
        parts: list[str] = []
        seen: set[str] = set()
        while folder_id and folder_id in by_id and folder_id not in seen:
            seen.add(folder_id)
            parts.append(safe_filename(by_id[folder_id].name))
            folder_id = by_id[folder_id].parent_id
        return "/".join(reversed(parts))

    buffer = io.BytesIO()
    used: set[str] = set()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for paper in papers:
            directory = folder_path(paper.folder_id)
            name = safe_filename(paper.title)
            path = f"IntuitRead/{directory + '/' if directory else ''}{name}.md"
            if path in used:
                path = path.removesuffix(".md") + f" ({paper.id[:6]}).md"
            used.add(path)
            archive.writestr(
                path,
                paper_markdown(
                    paper, highlights.get(paper.id, ()), margin_notes.get(paper.id, ()), titles
                ),
            )
    return buffer.getvalue()
