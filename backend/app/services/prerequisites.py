"""What to know before reading a paper, saved per paper as JSON in ``<storage>/prereqs``.

Written once per paper (and again when the reader asks for another level), so opening the
"Before you read" tab costs one Claude call per paper, not one per visit.
"""

from datetime import UTC, datetime
from pathlib import Path

from pydantic import BaseModel, Field, ValidationError

from app.ai.base import KeyTerm, Level, ResearchTopic
from app.services.chat_memory import valid_id
from app.services.paper_check import CheckedPaper
from app.services.structured_summary import CitedPoint


class Prerequisites(BaseModel):
    level: Level
    overview: str
    concepts: list[KeyTerm] = []
    papers: list[CheckedPaper] = []
    # What the reader was researching when it was written, and where the paper bears on that.
    topic: ResearchTopic | None = None
    topic_points: list[CitedPoint] = []
    not_found: list[str] = []
    unchecked: list[str] = []
    # As in StructuredSummary.
    first_draft: bool = False
    by_assistant: bool = False
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class PrereqStore:
    def __init__(self, storage_dir: Path) -> None:
        self._dir = storage_dir / "prereqs"

    def _path(self, paper_id: str) -> Path:
        if not valid_id(paper_id):
            raise ValueError("bad paper id")
        return self._dir / f"{paper_id}.json"

    def read(self, paper_id: str) -> Prerequisites | None:
        path = self._path(paper_id)
        if not path.is_file():
            return None
        try:
            return Prerequisites.model_validate_json(path.read_text(encoding="utf-8"))
        except ValidationError:
            return None  # an older format: write it again

    def write(self, paper_id: str, found: Prerequisites) -> None:
        self._dir.mkdir(parents=True, exist_ok=True)
        path = self._path(paper_id)
        partial = path.with_suffix(".tmp")
        partial.write_text(found.model_dump_json(indent=2), encoding="utf-8")
        partial.replace(path)

    def delete(self, paper_id: str) -> None:
        self._path(paper_id).unlink(missing_ok=True)
