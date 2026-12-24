"""The assistant's memory for a paper, kept as one Markdown file per paper.

Explanations and chat answers share a single conversation. After every change the conversation
is written to ``<storage>/memory/<paper id>.md`` together with "Notes for the assistant", which
the reader can edit. Every explain and chat call reads this file, so the assistant remembers what
it already explained and what the reader told it, and any other tool (an MCP server, a coding
agent, Obsidian) can read the same file.
"""

import re
from collections.abc import Sequence
from dataclasses import dataclass, replace
from pathlib import Path

from app.core.viewer import LOCAL_USER_ID

NOTES_HEADING = "## Notes for the assistant"
CONVERSATION_HEADING = "## Conversation"
_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def library_memory_id(user_id: str) -> str:
    """Whose library chat a memory file is of. Paper ids are 32 hex digits, so none is the same."""
    return "library" if user_id == LOCAL_USER_ID else f"library-{user_id}"


def valid_id(paper_id: str) -> bool:
    return bool(_ID.match(paper_id))


@dataclass(frozen=True)
class MemoryTurn:
    role: str  # "user" or "assistant"
    kind: str  # "chat", "explain" or "cite"
    content: str
    label: str | None = None
    page_number: int | None = None


# How much of the conversation is sent in full with each question. All of it is paid for again
# every time, and the paper itself is always there to go back to.
FULL_TURNS = 4  # the last two questions with their answers
SHORT_CHARS = 300


def condensed(turns: Sequence[MemoryTurn]) -> list[MemoryTurn]:
    """The conversation as the model reads it: the latest turns whole, earlier ones cut short."""
    recent = max(0, len(turns) - FULL_TURNS)
    return [
        replace(turn, content=_shortened(turn.content)) if i < recent else turn
        for i, turn in enumerate(turns)
    ]


def _shortened(text: str) -> str:
    text = text.strip()
    if len(text) <= SHORT_CHARS:
        return text
    return f"{text[:SHORT_CHARS].rsplit(maxsplit=1)[0]} … [shortened]"


def _heading(turn: MemoryTurn) -> str:
    if turn.role == "assistant":
        return "### Sentences from the paper" if turn.kind == "cite" else "### IntuitRead"
    if turn.kind == "cite":
        return "### You searched the paper (Find)"
    if turn.kind == "explain":
        where = f", p. {turn.page_number}" if turn.page_number else ""
        return f"### You asked to explain: {turn.label or 'a passage'}{where}"
    return "### You"


def render(title: str, notes: str, turns: Sequence[MemoryTurn], *, omitted: int = 0) -> str:
    lines = [
        f"# IntuitRead memory: {title}",
        "",
        "The assistant reads this file before every explanation and answer about this paper: the "
        "notes and the latest messages in full, earlier messages shortened. Edit the notes below "
        "to tell it what to remember: your background, what you are reading the paper for, or "
        "how you like answers written.",
        "",
        NOTES_HEADING,
        "",
        notes.strip(),
        "",
        CONVERSATION_HEADING,
        "",
    ]
    if omitted:
        lines += [f"_{omitted} earlier messages are left out here._", ""]
    if not turns:
        lines += ["_No messages yet._", ""]
    for turn in turns:
        lines += [_heading(turn), "", turn.content.strip(), ""]
    return "\n".join(lines).rstrip() + "\n"


def notes_from(markdown: str) -> str:
    """The reader's notes section of a memory file ("" when there is none)."""
    start = markdown.find(NOTES_HEADING)
    if start == -1:
        return ""
    body = markdown[start + len(NOTES_HEADING) :]
    end = body.find(f"\n{CONVERSATION_HEADING}\n")
    return (body if end == -1 else body[:end]).strip()


class ChatMemory:
    def __init__(self, root: Path) -> None:
        self._root = root / "memory"
        self._root.mkdir(parents=True, exist_ok=True)

    def path(self, paper_id: str) -> Path:
        if not _ID.match(paper_id):
            raise ValueError("invalid paper id")
        return self._root / f"{paper_id}.md"

    def read(self, paper_id: str) -> str:
        path = self.path(paper_id)
        return path.read_text(encoding="utf-8") if path.exists() else ""

    def notes(self, paper_id: str) -> str:
        return notes_from(self.read(paper_id))

    def write(
        self,
        paper_id: str,
        title: str,
        turns: Sequence[MemoryTurn],
        *,
        notes: str | None = None,
    ) -> str:
        """Rewrite the file. Keeps the reader's notes unless new ones are given."""
        text = render(title, self.notes(paper_id) if notes is None else notes, turns)
        self.path(paper_id).write_text(text, encoding="utf-8")
        return text

    def delete(self, paper_id: str) -> None:
        self.path(paper_id).unlink(missing_ok=True)
