"""Obsidian-style [[links]] between notes and papers.

A link names a paper by title (`[[Attention Is All You Need]]`), optionally with display text
(`[[Attention Is All You Need|the transformer paper]]`), or by id (`[[paper:3f2a...]]`). Either
can name a page too (`[[Attention Is All You Need#3|(Vaswani et al., 2017, p. 3)]]`).
"""

import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass

WIKILINK = re.compile(r"\[\[([^\[\]|\n]+?)(?:\|([^\[\]\n]+?))?\]\]")


@dataclass(frozen=True)
class WikiLink:
    target: str
    label: str | None


def find_links(text: str) -> list[WikiLink]:
    return [
        WikiLink(target=match.group(1).strip(), label=(match.group(2) or "").strip() or None)
        for match in WIKILINK.finditer(text or "")
        if match.group(1).strip()
    ]


# The page at the end of what a link names.
PAGE = re.compile(r"#\d+\s*$")


def paper_id_in(target: str) -> str:
    """The id in "paper:<id>" or "paper:<id>#<page>"."""
    return target.removeprefix("paper:").partition("#")[0].strip()


def title_key(title: str) -> str:
    return " ".join(title.split()).casefold()


class LinkResolver:
    def __init__(self, papers: Iterable[tuple[str, str]]) -> None:
        self._ids: set[str] = set()
        self._by_title: dict[str, str] = {}
        for paper_id, title in papers:
            self._ids.add(paper_id)
            self._by_title.setdefault(title_key(title), paper_id)

    def resolve(self, target: str) -> str | None:
        if target.startswith("paper:"):
            candidate = paper_id_in(target)
            return candidate if candidate in self._ids else None
        named = self._by_title.get(title_key(target))
        return named or self._by_title.get(title_key(PAGE.sub("", target)))

    def links_to(self, text: str, paper_id: str) -> bool:
        return any(self.resolve(link.target) == paper_id for link in find_links(text))


def excerpt_around_link(text: str, resolver: LinkResolver, paper_id: str, width: int = 160) -> str:
    for match in WIKILINK.finditer(text):
        if resolver.resolve(match.group(1).strip()) == paper_id:
            start = max(0, match.start() - width // 2)
            end = min(len(text), match.end() + width // 2)
            prefix = "…" if start else ""
            suffix = "…" if end < len(text) else ""
            return prefix + " ".join(text[start:end].split()) + suffix
    return " ".join(text.split())[:width]


def rewrite_for_export(text: str, titles: Mapping[str, str]) -> str:
    """Turn id links into title links so an exported file reads well in any notes app."""

    def replace(match: re.Match[str]) -> str:
        target, label = match.group(1).strip(), match.group(2)
        if target.startswith("paper:"):
            title = titles.get(paper_id_in(target))
            if title:
                target = safe_filename(title)
        else:
            target = safe_filename(PAGE.sub("", target))
        return f"[[{target}|{label.strip()}]]" if label else f"[[{target}]]"

    return WIKILINK.sub(replace, text)


def safe_filename(title: str) -> str:
    cleaned = re.sub(r'[\\/:*?"<>|#^\[\]]+', " ", title)
    return " ".join(cleaned.split())[:150] or "Untitled"
