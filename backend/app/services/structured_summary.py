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

from app.ai.base import KeyTerm, Level, ResearchTopic, SummaryPoint, SummarySection
from app.services.chat_memory import valid_id
from app.services.evidence_validator import validate_quotes


class SummaryCitation(BaseModel):
    quote: str
    page_number: int
    page_end: int | None = None

    @property
    def pages(self) -> str:
        end = self.page_end
        return f"pp. {self.page_number}-{end}" if end else f"p. {self.page_number}"


class CitedPoint(BaseModel):
    section: SummarySection
    text: str
    citations: list[SummaryCitation]


class StructuredSummary(BaseModel):
    level: Level
    points: list[CitedPoint] = []
    # The terms and ideas the points rest on. The app underlines them in the points.
    terms: list[KeyTerm] = []
    # What the reader was researching when it was written, for its points on that topic.
    topic: ResearchTopic | None = None
    # Points the AI wrote whose quotes could not be found in the paper, so were left out.
    dropped: int = 0
    # Written by the cheaper model for first drafts: the reader can ask for a deeper version.
    first_draft: bool = False
    # Written by the reader's own assistant (Claude, say) and handed in, not by IntuitRead's AI.
    by_assistant: bool = False
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


SECTION_ORDER = list(SummarySection)


def cite_points(
    pages: list[tuple[int, str]],
    points: list[SummaryPoint],
    level: Level,
    topic: ResearchTopic | None = None,
) -> StructuredSummary:
    """Keep each point with the quotes found in the paper; drop points left with none."""
    if topic is None:
        points = [p for p in points if p.section is not SummarySection.TOPIC]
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
                citations=[SummaryCitation.model_validate(c.as_dict()) for c in checked.citations],
            )
        )
    kept.sort(key=lambda p: SECTION_ORDER.index(p.section))  # stable: keeps the AI's order
    return StructuredSummary(level=level, points=kept, dropped=dropped, topic=topic)


def recite(pages: list[tuple[int, str]], summary: StructuredSummary) -> StructuredSummary:
    """The same summary with every quote looked up again, in this text of the paper."""
    points = [
        SummaryPoint(section=p.section, text=p.text, quotes=[c.quote for c in p.citations])
        for p in summary.points
    ]
    found = cite_points(pages, points, summary.level, summary.topic)
    return found.model_copy(
        update={
            "created_at": summary.created_at,
            "terms": summary.terms,
            "dropped": summary.dropped + found.dropped,
            "first_draft": summary.first_draft,
            "by_assistant": summary.by_assistant,
        }
    )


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
