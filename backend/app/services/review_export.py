"""A review's papers as BibTeX, RIS (Zotero, EndNote, Mendeley) or CSV (a screening sheet)."""

import csv
import io
import re
import unicodedata
from collections.abc import Sequence
from typing import Any

_SKIP = {"a", "an", "the", "on", "of", "towards", "toward", "in", "for"}


def _ascii(text: str) -> str:
    plain = unicodedata.normalize("NFKD", text)
    return re.sub(r"[^A-Za-z0-9]", "", plain).lower()


def cite_key(record: dict[str, Any]) -> str:
    """ "vaswani2017attention": first author's surname, year, first real word of the title."""
    authors = record.get("authors") or []
    author = _ascii(authors[0].split()[-1]) if authors and authors[0].split() else "unknown"
    words = (_ascii(w) for w in record["title"].split())
    word = next((w for w in words if w and w not in _SKIP), "paper")
    return f"{author}{record.get('year') or ''}{word}"


def _url(record: dict[str, Any]) -> str:
    if record.get("doi"):
        return f"https://doi.org/{record['doi']}"
    if record.get("arxiv_id"):
        return f"https://arxiv.org/abs/{record['arxiv_id']}"
    return record.get("landing_page_url") or ""


def _is_arxiv_only(record: dict[str, Any]) -> bool:
    doi = (record.get("doi") or "").lower()
    return bool(record.get("arxiv_id")) and (not doi or doi.startswith("10.48550/"))


def escape(text: str) -> str:
    return re.sub(r"([{}&%$#_])", r"\\\1", text)


_CONFERENCE = re.compile(
    r"\b(proceedings|proc\.|conference|workshop|symposium|neurips|nips|icml|iclr|cvpr|iccv|eccv|acl"
    r"|emnlp|naacl|aaai|ijcai|kdd|sigir|chi|interspeech|icassp|icra|iros|usenix)\b",
    re.IGNORECASE,
)
_JOURNAL = re.compile(r"\b(journal|transactions|proceedings of the (national|royal|ieee$))", re.I)


def is_conference(venue: str) -> bool:
    return bool(_CONFERENCE.search(venue)) and not _JOURNAL.search(venue)


def bibtex(records: Sequence[dict[str, Any]]) -> str:
    entries: list[str] = []
    used: dict[str, int] = {}
    for record in records:
        key = cite_key(record)
        used[key] = used.get(key, 0) + 1
        if used[key] > 1:  # two papers by one author in one year: vaswani2017attentionb
            key += chr(ord("a") + used[key] - 1)
        fields = [("title", "{" + escape(record["title"]) + "}")]
        if record.get("authors"):
            fields.append(("author", " and ".join(escape(a) for a in record["authors"])))
        if record.get("year"):
            fields.append(("year", str(record["year"])))
        if _is_arxiv_only(record):
            fields += [
                ("journal", f"arXiv preprint arXiv:{record['arxiv_id']}"),
                ("eprint", record["arxiv_id"]),
                ("archivePrefix", "arXiv"),
            ]
        elif record.get("venue"):
            conference = is_conference(record["venue"])
            fields.append(("booktitle" if conference else "journal", escape(record["venue"])))
        if record.get("doi"):
            fields.append(("doi", record["doi"]))
        if _url(record):
            fields.append(("url", _url(record)))
        body = ",\n".join(f"  {name} = {{{value}}}" for name, value in fields)
        kind = "inproceedings" if any(name == "booktitle" for name, _ in fields) else "article"
        entries.append(f"@{kind}{{{key},\n{body}\n}}")
    return "\n\n".join(entries) + "\n"


def ris(records: Sequence[dict[str, Any]]) -> str:
    lines: list[str] = []
    for record in records:
        lines.append("TY  - JOUR")
        lines.append(f"TI  - {record['title']}")
        lines += [f"AU  - {author}" for author in record.get("authors") or []]
        if record.get("year"):
            lines.append(f"PY  - {record['year']}")
        if record.get("venue"):
            lines.append(f"JO  - {record['venue']}")
        if record.get("doi"):
            lines.append(f"DO  - {record['doi']}")
        if _url(record):
            lines.append(f"UR  - {_url(record)}")
        if record.get("abstract"):
            lines.append(f"AB  - {' '.join(record['abstract'].split())}")
        lines.append("ER  - ")
        lines.append("")
    return "\n".join(lines)


CSV_COLUMNS = (
    "title", "authors", "year", "venue", "doi", "arxiv_id", "url", "citations", "relevance",
    "theme", "decision", "found_by", "why", "quote", "abstract",
)  # fmt: skip


def _cell(value: object) -> str:
    """A spreadsheet runs a cell that starts with = + - or @ as a formula; a quote stops it."""
    text = "" if value is None else str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


def screening_csv(rows: Sequence[dict[str, Any]]) -> str:
    """One row per paper. Each row is a record plus the review's own columns."""
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(CSV_COLUMNS)
    for row in rows:
        record = row["record"]
        writer.writerow(
            _cell(value)
            for value in (
                record["title"],
                "; ".join(record.get("authors") or []),
                record.get("year"),
                record.get("venue"),
                record.get("doi"),
                record.get("arxiv_id"),
                _url(record),
                record.get("citation_count"),
                row.get("score"),
                row.get("theme"),
                row.get("decision"),
                row.get("found_by"),
                row.get("reason"),
                row.get("quote"),
                " ".join((record.get("abstract") or "").split()),
            )
        )
    return out.getvalue()
