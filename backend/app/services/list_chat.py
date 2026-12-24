"""The chat inside a literature review or a reading map: questions about the papers listed there.

The model names a paper only by its number in the list ("[P3]"). Here each number becomes a link
to that paper, and a number that is not in the list is taken out, so an answer can't point the
reader at a paper that isn't there. Links hold the paper's id rather than its number, because the
order of a list can change after the answer was written.

When the list can't settle a question, the model asks for searches instead of answering. They run
here, and it answers from the records they found, named as "[S3]", which become web links.
"""

import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any

from app.ai.base import FoundPapers, ListedPaper, PaperSuggestion
from app.db.models import ListMessage
from app.services.evidence_validator import validate_quotes
from app.services.literature_review import clean_queries
from app.services.literature_search import (
    Candidate,
    LiteratureSearch,
    SearchUnavailableError,
    Years,
)
from app.services.paper_check import LibraryEntry, library_owner, normalize_title, record_url

# Searches run for one question, and how many of the papers they find the model is shown.
MAX_SEARCHES = 5
MAX_FOUND = 40

_NUMBERS = r"[PS]\d+(?:\s*(?:,|;|and|&)\s*[PS]?\d+)*"
_REFERENCE = re.compile(rf"(\s?)(?:\[\s*({_NUMBERS})\s*\](?!\()|\(\s*({_NUMBERS})\s*\))")
_NUMBER = re.compile(r"([PS]?)(\d+)")
# The start of a reference at the end of an answer that is still being written.
_UNFINISHED = re.compile(r"\s?[\[(]\s*(?:[PS][\dPS,;&\sand]*)?$")
_LINK = re.compile(r"\[[^\]]*\]\(paper:([A-Za-z0-9_-]+)\)")
_MARKDOWN = re.compile(r"[\[\]()$*_`\\<>|]")


@dataclass(frozen=True)
class Found:
    """What the searches for one question found."""

    queries: list[str]
    candidates: list[Candidate]
    failed: list[str]

    def for_model(self) -> FoundPapers:
        papers = [
            ListedPaper(
                paper_id="",
                title=c.record.title,
                authors=list(c.record.authors),
                year=c.record.year,
                venue=c.record.venue or "",
                text=c.record.abstract or "",
                facts=["RETRACTED by the journal" if c.record.retracted else ""],
            )
            for c in self.candidates
        ]
        return FoundPapers(self.queries, papers, self.failed)


def clean_searches(queries: Sequence[str]) -> list[str]:
    return clean_queries(queries, "")[:MAX_SEARCHES]


async def look_further(
    search: LiteratureSearch,
    queries: list[str],
    years: Years,
    listed: Sequence[LibraryEntry],
) -> Found:
    """Run the searches the model asked for. Papers that are in the list already are left out."""
    try:
        pool, report = await search.search(queries, years)
    except SearchUnavailableError:
        return Found(queries, [], ["every paper database"])
    fresh = [c for c in pool.ranked() if library_owner(listed, c.record) is None]
    return Found(queries, fresh[:MAX_FOUND], report.failed)


def split_suggestions(
    answer: str, suggested: Sequence[PaperSuggestion], found: Found | None
) -> tuple[list[tuple[Candidate, str]], list[PaperSuggestion]]:
    """The found papers to offer under the answer, each with the model's reason: those the answer
    names, then others it suggests. Suggestions that no search found are returned apart, as they
    still have to be looked up."""
    if found is None:
        return [], list(suggested)
    titles = {normalize_title(c.record.title): n for n, c in enumerate(found.candidates, 1)}
    reasons: dict[int, str] = {}
    others: list[PaperSuggestion] = []
    for paper in suggested:
        number = titles.get(normalize_title(paper.title))
        if number is None:
            others.append(paper)
        else:
            reasons.setdefault(number, paper.reason)
    named = [
        number
        for match in _REFERENCE.finditer(answer)
        for letter, number in _numbers(match)
        if letter == "S" and number <= len(found.candidates) and number > 0
    ]
    chosen = dict.fromkeys([*named, *reasons])
    return [(found.candidates[n - 1], reasons.get(n, "")) for n in chosen], others


def _numbers(match: re.Match[str]) -> list[tuple[str, int]]:
    """The papers a reference names. "[S1, 3]" means S1 and S3."""
    letter, numbers = "P", []
    for found, number in _NUMBER.findall(match.group(2) or match.group(3)):
        letter = found or letter
        numbers.append((letter, int(number)))
    return list(dict.fromkeys(numbers))


def _web_link(candidate: Candidate) -> str:
    record = candidate.record
    surnames = [_MARKDOWN.sub("", a).split()[-1] for a in record.authors if a.split()]
    if not surnames:
        label = _MARKDOWN.sub("", record.title)
    elif len(surnames) > 2:
        label = f"{surnames[0]} et al."
    else:
        label = " & ".join(surnames)
    if surnames and record.year:
        label += f" ({record.year})"
    url = record_url(record)
    return f"[{label}](<{url}>)" if url else label


def link_papers(text: str, papers: Sequence[ListedPaper], found: Sequence[Candidate] = ()) -> str:
    """The model's text with every "[P3]" and "[S3]" as a link to that paper."""

    def link(letter: str, number: int) -> str | None:
        if letter == "S":
            return _web_link(found[number - 1]) if 1 <= number <= len(found) else None
        if not 1 <= number <= len(papers):
            return None
        paper = papers[number - 1]
        return f"[{_MARKDOWN.sub('', paper.title)}](paper:{paper.paper_id})"

    def replace(match: re.Match[str]) -> str:
        links = [text for named in _numbers(match) if (text := link(*named))]
        if links:
            return match.group(1) + ", ".join(links)
        # "(S3)" may be something else, such as a figure in a supplement.
        return match.group(0) if (match.group(3) or "").startswith("S") else ""

    return _REFERENCE.sub(replace, text)


def link_papers_so_far(
    text: str, papers: Sequence[ListedPaper], found: Sequence[Candidate] = ()
) -> str:
    """The same for an answer still being written: a reference is held back until it is whole."""
    return link_papers(_UNFINISHED.sub("", text), papers, found)


def number_papers(content: str, papers: Sequence[ListedPaper]) -> str:
    """A saved answer as the model wrote it, by the papers' numbers now."""
    numbers = {paper.paper_id: n for n, paper in enumerate(papers, 1)}

    def replace(match: re.Match[str]) -> str:
        number = numbers.get(match.group(1))
        return f"[P{number}]" if number else "(a paper no longer listed)"

    return _LINK.sub(replace, content)


def check_quotes(papers: Sequence[ListedPaper], quotes: Sequence[str]) -> list[dict[str, Any]]:
    """The quotes that are in a listed paper's own words, each with that paper."""
    found: list[dict[str, Any]] = []
    for quote in quotes:
        for paper in papers:
            # One paper at a time, so that a quote can't be pieced together from two.
            checked = validate_quotes([(1, paper.text)], [quote])
            if checked.citations:
                item = {"quote": checked.citations[0].quote, "paper_id": paper.paper_id}
                if item not in found:
                    found.append(item)
                break
    return found


def conversation(messages: Sequence[ListMessage], papers: Sequence[ListedPaper]) -> str:
    turns: list[str] = []
    for message in messages:
        content = number_papers(message.content, papers).strip()
        if message.papers:
            titles = "; ".join(str(p.get("title")) for p in message.papers)
            content += f"\n(Suggested from outside the list: {titles})"
        if message.extra.get("searched"):
            content += f"\n(Searches run for this: {'; '.join(message.extra['searched'])})"
        turns.append(f"{'Reader' if message.role == 'user' else 'You'}: {content}")
    return "\n\n".join(turns)


def linking_watcher(
    on_text: Callable[[str], None] | None,
    papers: Sequence[ListedPaper],
    found: Sequence[Candidate] = (),
) -> Callable[[str], None] | None:
    if on_text is None:
        return None
    return lambda answer: on_text(link_papers_so_far(answer, papers, found))
