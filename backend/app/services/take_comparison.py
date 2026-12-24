"""The reader's own summary compared with the paper, saved as JSON in ``<storage>/comparisons``.

The reader writes first and the AI answers: what the paper says differently, what the summary
leaves out, what the paper backs and what it does not mention. Every point but the last kind
needs a sentence found word for word in the paper, and is left out without one.
"""

import re
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path

from pydantic import BaseModel, Field, ValidationError

from app.ai.base import Level, TakePoint, TakeVerdict
from app.services.chat_memory import valid_id
from app.services.evidence_validator import comparable_text, validate_quotes
from app.services.structured_summary import SummaryCitation

_MARKUP = re.compile(r"[*_`#>]")


class CheckedPoint(BaseModel):
    verdict: TakeVerdict
    # The reader's words it is about. Empty for what they missed.
    claim: str = ""
    text: str = ""
    citations: list[SummaryCitation] = []


class TakeComparison(BaseModel):
    # The summary as it was when it was compared, to tell whether it has changed since.
    take: str
    level: Level
    points: list[CheckedPoint] = []
    # Points left out because their quotes could not be found in the paper.
    dropped: int = 0
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class TakeChecker:
    """Checks points as they arrive. Each is checked once, however often the list is sent."""

    def __init__(self, pages: Sequence[tuple[int, str]], take: str, level: Level) -> None:
        self._pages = pages
        self._take = take
        self._plain_take = _plain(take)
        self._level = level
        self._checked: list[tuple[TakePoint, CheckedPoint | None]] = []

    def check(self, points: Sequence[TakePoint]) -> TakeComparison:
        for index, point in enumerate(points):
            if index < len(self._checked) and self._checked[index][0] == point:
                continue
            # New, or another model took over and began again.
            self._checked[index:] = [(point, self._check(point))]
        found = [checked for _, checked in self._checked[: len(points)]]
        return TakeComparison(
            take=self._take,
            level=self._level,
            points=[point for point in found if point is not None],
            dropped=found.count(None),
        )

    def _check(self, point: TakePoint) -> CheckedPoint | None:
        claim = " ".join(point.claim.split())
        if not (words := _plain(claim)) or words not in self._plain_take:
            claim = ""  # never put words in the reader's mouth
        text = point.text.strip()
        if point.verdict is TakeVerdict.NOT_IN_PAPER:
            return CheckedPoint(verdict=point.verdict, claim=claim, text=text) if claim else None
        if point.verdict is TakeVerdict.MISSED:
            claim = ""
        # Backing is shown beside the reader's own words. The others have to say something.
        shown = claim if point.verdict is TakeVerdict.SUPPORTED else text
        citations = validate_quotes(self._pages, point.quotes).citations
        if not shown or not citations:
            return None
        return CheckedPoint(
            verdict=point.verdict,
            claim=claim,
            text=text,
            citations=[SummaryCitation.model_validate(c.as_dict()) for c in citations],
        )


def _plain(text: str) -> str:
    return comparable_text(_MARKUP.sub("", text)).strip(" .\"'")


class ComparisonStore:
    def __init__(self, storage_dir: Path) -> None:
        self._dir = storage_dir / "comparisons"

    def _path(self, paper_id: str) -> Path:
        if not valid_id(paper_id):
            raise ValueError("bad paper id")
        return self._dir / f"{paper_id}.json"

    def read(self, paper_id: str) -> TakeComparison | None:
        try:
            text = self._path(paper_id).read_text(encoding="utf-8")
            return TakeComparison.model_validate_json(text)
        except (FileNotFoundError, ValidationError):
            return None  # none yet, or an older format

    def write(self, paper_id: str, comparison: TakeComparison) -> None:
        path = self._path(paper_id)
        self._dir.mkdir(parents=True, exist_ok=True)
        partial = path.with_suffix(".tmp")
        partial.write_text(comparison.model_dump_json(indent=2), encoding="utf-8")
        partial.replace(path)

    def delete(self, paper_id: str) -> None:
        self._path(paper_id).unlink(missing_ok=True)
