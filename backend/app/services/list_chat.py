"""The chat inside a literature review or a reading map: questions about the papers listed there.

The model names a paper only by its number in the list ("[P3]"). Here each number becomes a link
to that paper, and a number that is not in the list is taken out, so an answer can't point the
reader at a paper that isn't there. Links hold the paper's id rather than its number, because the
order of a list can change after the answer was written.
"""

import re
from collections.abc import Callable, Sequence
from typing import Any

from app.ai.base import ListedPaper
from app.db.models import ListMessage
from app.services.evidence_validator import validate_quotes

_NUMBERS = r"P\d+(?:\s*(?:,|;|and|&)\s*P?\d+)*"
_REFERENCE = re.compile(rf"(\s?)(?:\[\s*({_NUMBERS})\s*\](?!\()|\(\s*({_NUMBERS})\s*\))")
# The start of a reference at the end of an answer that is still being written.
_UNFINISHED = re.compile(r"\s?[\[(]\s*(?:P[\dP,;&\sand]*)?$")
_LINK = re.compile(r"\[[^\]]*\]\(paper:([A-Za-z0-9_-]+)\)")
_MARKDOWN = re.compile(r"[\[\]()$*_`\\<>|]")


def link_papers(text: str, papers: Sequence[ListedPaper]) -> str:
    """The model's text with every "[P3]" as a link to that paper."""

    def replace(match: re.Match[str]) -> str:
        numbers = [int(n) for n in re.findall(r"\d+", match.group(2) or match.group(3))]
        links = [
            f"[{_MARKDOWN.sub('', papers[n - 1].title)}](paper:{papers[n - 1].paper_id})"
            for n in dict.fromkeys(numbers)
            if 1 <= n <= len(papers)
        ]
        return match.group(1) + ", ".join(links) if links else ""

    return _REFERENCE.sub(replace, text)


def link_papers_so_far(text: str, papers: Sequence[ListedPaper]) -> str:
    """The same for an answer still being written: a reference is held back until it is whole."""
    return link_papers(_UNFINISHED.sub("", text), papers)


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
        turns.append(f"{'Reader' if message.role == 'user' else 'You'}: {content}")
    return "\n\n".join(turns)


def linking_watcher(
    on_text: Callable[[str], None] | None, papers: Sequence[ListedPaper]
) -> Callable[[str], None] | None:
    if on_text is None:
        return None
    return lambda answer: on_text(link_papers_so_far(answer, papers))
