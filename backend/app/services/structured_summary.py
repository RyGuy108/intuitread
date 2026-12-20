"""One structured summary per paper (problem, method, key results, limitations), saved as JSON
in ``<storage>/summaries``.

Every point keeps only the quotes that were found word for word in the paper, and a point with
none is left out, so each point the reader sees is cited. Worked out once per paper (and again
when the reader asks for another level): opening the Summary tab costs one Claude call per
paper, not one per visit.
"""

from datetime import UTC, datetime
from pathlib import Path

from pydantic import BaseModel, Field, ValidationError

from app.ai.base import Level, SummaryPoint, SummarySection
from app.services.chat_memory import valid_id
from app.services.evidence_validator import validate_quotes


class SummaryCitation(BaseModel):
    quote: str
    page_number: int


class CitedPoint(BaseModel):
    section: SummarySection
    text: str
    citations: list[SummaryCitation]


class StructuredSummary(BaseModel):
    level: Level
    points: list[CitedPoint] = []
    # Points the AI wrote whose quotes could not be found in the paper, so were left out.
    dropped: int = 0
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


SECTION_ORDER = list(SummarySection)


def cite_points(
    pages: list[tuple[int, str]], points: list[SummaryPoint], level: Level
) -> StructuredSummary:
    """Keep each point with the quotes found in the paper; drop points left with none."""
    kept: list[CitedPoint] = []
    dropped = 0
    for point in points:
        checked = validate_quotes(pages, point.quotes)
        if not point.text.strip() or not checked.citations:
            dropped += 1
            continue
        kept.append(
            CitedPoint(
                section=point.section,
                text=point.text.strip(),
                citations=[
                    SummaryCitation(quote=c.quote, page_number=c.page_number)
                    for c in checked.citations
                ],
            )
        )
    kept.sort(key=lambda p: SECTION_ORDER.index(p.section))  # stable: keeps the AI's order
    return StructuredSummary(level=level, points=kept, dropped=dropped)


class SummaryStore:
    def __init__(self, storage_dir: Path) -> None:
        self._dir = storage_dir / "summaries"

    def _path(self, paper_id: str) -> Path:
        if not valid_id(paper_id):
            raise ValueError("bad paper id")
        return self._dir / f"{paper_id}.json"

    def read(self, paper_id: str) -> StructuredSummary | None:
        path = self._path(paper_id)
        if not path.is_file():
            return None
        try:
            return StructuredSummary.model_validate_json(path.read_text(encoding="utf-8"))
        except ValidationError:
            return None  # an older format: write it again

    def write(self, paper_id: str, summary: StructuredSummary) -> None:
        self._dir.mkdir(parents=True, exist_ok=True)
        path = self._path(paper_id)
        partial = path.with_suffix(".tmp")
        partial.write_text(summary.model_dump_json(indent=2), encoding="utf-8")
        partial.replace(path)

    def delete(self, paper_id: str) -> None:
        self._path(paper_id).unlink(missing_ok=True)
