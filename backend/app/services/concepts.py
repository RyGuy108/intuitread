"""Terms and ideas taught to the reader, saved per paper as JSON in ``<storage>/concepts``.

The Guide and the summary explain their terms in a sentence or two. When that is not enough, or the
word is one they left out, the reader has it taught: one short AI call, whose result is kept, so
opening the same term again costs nothing.
"""

from datetime import UTC, datetime
from pathlib import Path

from pydantic import BaseModel, Field, TypeAdapter, ValidationError

from app.ai.base import Level, SimplerIdea
from app.services.chat_memory import valid_id


class Lesson(BaseModel):
    term: str
    level: Level
    # Written because the usual explanation did not help.
    simpler: bool = False
    explanation: str
    # More basic ideas it leans on, which the reader can open next.
    builds_on: list[SimplerIdea] = []
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))

    def is_on(self, term: str, level: Level, simpler: bool) -> bool:
        return (_plain(self.term), self.level, self.simpler) == (_plain(term), level, simpler)


_LESSONS = TypeAdapter(list[Lesson])


def _plain(term: str) -> str:
    return " ".join(term.split()).casefold()


class ConceptStore:
    def __init__(self, storage_dir: Path) -> None:
        self._dir = storage_dir / "concepts"

    def _path(self, paper_id: str) -> Path:
        if not valid_id(paper_id):
            raise ValueError("bad paper id")
        return self._dir / f"{paper_id}.json"

    def _all(self, paper_id: str) -> list[Lesson]:
        path = self._path(paper_id)
        if not path.is_file():
            return []
        try:
            return _LESSONS.validate_json(path.read_bytes())
        except ValidationError:
            return []  # an older format: they are taught again when asked for

    def read(self, paper_id: str, term: str, level: Level, simpler: bool = False) -> Lesson | None:
        lessons = self._all(paper_id)
        return next((found for found in lessons if found.is_on(term, level, simpler)), None)

    def write(self, paper_id: str, lesson: Lesson) -> None:
        others = [
            found
            for found in self._all(paper_id)
            if not found.is_on(lesson.term, lesson.level, lesson.simpler)
        ]
        self._dir.mkdir(parents=True, exist_ok=True)
        path = self._path(paper_id)
        partial = path.with_suffix(".tmp")
        partial.write_bytes(_LESSONS.dump_json([*others, lesson], indent=2))
        partial.replace(path)

    def delete(self, paper_id: str) -> None:
        self._path(paper_id).unlink(missing_ok=True)
