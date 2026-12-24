"""A review's papers as BibTeX, RIS (Zotero, EndNote, Mendeley) or CSV (a screening sheet)."""

import csv
import io
import re
from collections.abc import Sequence
from typing import Any

from app.domain.letters import plain_letters
from app.domain.venue import proceedings_volume, tidy_venue

_SKIP = {"a", "an", "the", "on", "of", "towards", "toward", "in", "for"}


def _ascii(text: str) -> str:
    return re.sub(r"[^A-Za-z0-9]", "", plain_letters(text)).lower()


def _group(author: str) -> str | None:
    """The name of a collaboration, which is stored in braces: "{Open Science Collaboration}"."""
    return author[1:-1] if author.startswith("{") and author.endswith("}") else None


def cite_key(record: dict[str, Any]) -> str:
    """ "vaswani2017attention": first author's surname, year, first real word of the title."""
    first = " ".join((record.get("authors") or [""])[0].split())
    if group := _group(first):
        surname = group.split()[0]
    else:
        surname = (first.split(",")[0].split() or ["unknown"])[-1]
    words = (_ascii(w) for w in record["title"].split())
    word = next((w for w in words if w and w not in _SKIP), "paper")
    return f"{_ascii(surname) or 'unknown'}{record.get('year') or ''}{word}"


def _doi(record: dict[str, Any]) -> str | None:
    """The published paper's DOI. arXiv's own (10.48550/...) names the preprint."""
    doi = record.get("doi") or ""
    return doi if doi and not doi.lower().startswith("10.48550/") else None


def _venue(record: dict[str, Any]) -> str | None:
    """Where the paper was published, or None for a preprint. NeurIPS and ICLR papers have no DOI
    of their own, so the venue decides and not the DOI."""
    venue = tidy_venue(record.get("venue") or "")
    return venue if venue and not re.search(r"\b(arxiv|corr)\b", venue, re.IGNORECASE) else None


def _url(record: dict[str, Any]) -> str:
    if doi := _doi(record):
        return f"https://doi.org/{doi}"
    if record.get("published_url"):
        return str(record["published_url"])
    if record.get("arxiv_id"):
        return f"https://arxiv.org/abs/{record['arxiv_id']}"
    return record.get("landing_page_url") or ""


def escape(text: str) -> str:
    return re.sub(r"([{}&%$#_])", r"\\\1", text)


_CONFERENCE = re.compile(
    r"\b(neural information processing systems|proceedings|proc\.|conference|workshop|symposium"
    r"|neurips|nips|icml|iclr|cvpr|iccv|eccv|acl"
    r"|emnlp|naacl|aaai|ijcai|kdd|sigir|chi|interspeech|icassp|icra|iros|usenix)\b",
    re.IGNORECASE,
)
_JOURNAL = re.compile(r"\b(journal|transactions|proceedings of the (national|royal|ieee$))", re.I)


def is_conference(venue: str) -> bool:
    return bool(_CONFERENCE.search(venue)) and not _JOURNAL.search(venue)


def _volume(record: dict[str, Any]) -> str | None:
    known: str | None = record.get("volume")
    return known or (
        None if _doi(record) else proceedings_volume(_venue(record), record.get("year"))
    )


def _kind(record: dict[str, Any]) -> str:
    """ "article-journal", "paper-conference", ... or "article" for a preprint."""
    venue = _venue(record)
    known: str | None = record.get("entry_type")
    if known and known != "article":
        return known
    if venue is None:
        # Only a preprint has neither a venue nor a publisher's DOI.
        return "article" if known or not _doi(record) else "article-journal"
    return "paper-conference" if is_conference(venue) else "article-journal"


_BIBTEX = {
    "paper-conference": ("inproceedings", "booktitle"),
    "chapter": ("incollection", "booktitle"),
    "book": ("book", "series"),
    "thesis": ("phdthesis", "school"),
    "report": ("techreport", "institution"),
}
_RIS = {
    "paper-conference": "CPAPER",
    "chapter": "CHAP",
    "book": "BOOK",
    "thesis": "THES",
    "report": "RPRT",
    "article": "UNPB",
}


def _bibtex_author(author: str) -> str:
    # Braces keep BibTeX from reading a group's name as a person's.
    group = _group(author)
    return "{" + escape(group) + "}" if group else escape(author)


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
            fields.append(("author", " and ".join(_bibtex_author(a) for a in record["authors"])))
        if record.get("year"):
            fields.append(("year", str(record["year"])))
        kind, venue_field = _BIBTEX.get(_kind(record), ("article", "journal"))
        venue = _venue(record)
        if venue:
            fields.append((venue_field, escape(venue)))
        elif record.get("arxiv_id"):
            fields.append(("journal", f"arXiv preprint arXiv:{record['arxiv_id']}"))
        if volume := _volume(record):
            fields.append(("volume", escape(volume)))
        if record.get("issue"):
            fields.append(("number", escape(record["issue"])))
        if record.get("page_range"):
            fields.append(("pages", re.sub(r"\s*[-–]+\s*", "--", escape(record["page_range"]))))
        if record.get("arxiv_id") and not _doi(record):
            fields += [("eprint", record["arxiv_id"]), ("archivePrefix", "arXiv")]
        if doi := _doi(record):
            fields.append(("doi", doi))
        if _url(record):
            fields.append(("url", _url(record)))
        body = ",\n".join(f"  {name} = {{{value}}}" for name, value in fields)
        entries.append(f"@{kind}{{{key},\n{body}\n}}")
    return "\n\n".join(entries) + "\n"


def ris(records: Sequence[dict[str, Any]]) -> str:
    lines: list[str] = []
    for record in records:
        kind = _kind(record)
        lines.append(f"TY  - {_RIS.get(kind, 'JOUR')}")
        lines.append(f"TI  - {record['title']}")
        # A trailing comma marks a group's name, which has no first name to look for.
        lines += [
            f"AU  - {group + ',' if (group := _group(author)) else author}"
            for author in record.get("authors") or []
        ]
        if record.get("year"):
            lines.append(f"PY  - {record['year']}")
        if venue := _venue(record):
            lines.append(f"{'T2' if kind != 'article-journal' else 'JO'}  - {venue}")
        elif record.get("arxiv_id"):
            lines.append(f"PB  - arXiv\nM1  - arXiv:{record['arxiv_id']}")
        if volume := _volume(record):
            lines.append(f"VL  - {volume}")
        if record.get("issue"):
            lines.append(f"IS  - {record['issue']}")
        if record.get("page_range"):
            first, *last = re.split(r"\s*[-–]+\s*", record["page_range"], maxsplit=1)
            lines.append(f"SP  - {first}")
            lines += [f"EP  - {page}" for page in last if page]
        if doi := _doi(record):
            lines.append(f"DO  - {doi}")
        if _url(record):
            lines.append(f"UR  - {_url(record)}")
        if record.get("abstract"):
            lines.append(f"AB  - {' '.join(record['abstract'].split())}")
        lines.append("ER  - ")
        lines.append("")
    return "\n".join(lines)


CSV_COLUMNS = (
    "title", "authors", "year", "venue", "doi", "arxiv_id", "url", "citations", "retracted",
    "relevance", "rating", "theme", "decision", "found_by", "why", "quote", "abstract",
)  # fmt: skip


def _cell(value: object) -> str:
    """A spreadsheet runs a cell that starts with = + - or @ as a formula; a quote stops it."""
    text = "" if value is None else str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


def _rating_kind(row: dict[str, Any]) -> str:
    if row.get("score") is None:
        return ""
    return "checked" if row.get("checked", True) else "first rating only"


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
                "; ".join(_group(a) or a for a in record.get("authors") or []),
                record.get("year"),
                tidy_venue(record.get("venue") or ""),
                record.get("doi"),
                record.get("arxiv_id"),
                _url(record),
                record.get("citation_count"),
                "yes" if record.get("retracted") else "",
                row.get("score"),
                _rating_kind(row),
                row.get("theme"),
                row.get("decision"),
                row.get("found_by"),
                row.get("reason"),
                row.get("quote"),
                " ".join((record.get("abstract") or "").split()),
            )
        )
    return out.getvalue()
