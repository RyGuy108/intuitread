import asyncio

from app.ai.demo_explainer import DemoExplainer
from app.check_recommendations import TOPICS, check_topic, report
from app.domain.paper import PaperMetadata
from app.services.reading_map import ReadingMapFinder
from tests.conftest import FakeTopicSearch

TOPIC = "minimum wage effects on employment"


def test_counts_the_must_have_papers() -> None:
    wanted = TOPICS[TOPIC]
    results = [PaperMetadata(title=t, citation_count=9, year=2000) for t in wanted[:3]]
    finder = ReadingMapFinder(FakeTopicSearch(results))  # type: ignore[arg-type]
    searched = asyncio.run(check_topic(TOPIC, finder, None))
    assert (searched.offered, searched.expected) == (3, len(wanted))
    assert f"- NOT FOUND: {wanted[4]}" in searched.lines
    judged = asyncio.run(check_topic(TOPIC, finder, DemoExplainer()))
    assert judged.picked == 3
    text = report([judged], with_model=True)
    assert f"found: 3 of {len(wanted)}" in text and "(another field)" in text


def test_reports_a_search_that_finds_nothing() -> None:
    finder = ReadingMapFinder(FakeTopicSearch([], failed=["openalex"]))  # type: ignore[arg-type]
    outcome = asyncio.run(check_topic(TOPIC, finder, None))
    assert outcome.offered == 0 and outcome.lines[-1].startswith("FAILED")
