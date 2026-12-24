import asyncio

import httpx

from app.ai.demo_explainer import DemoExplainer
from app.check_recommendations import TOPICS, Outcome, _find, check_topic, openalex_problem, report
from app.domain.paper import PaperMetadata
from app.providers.openalex import OpenAlexProvider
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
    assert outcome.offered == 0 and outcome.lines[-1].startswith("NOT TESTED")


def test_a_topic_openalex_did_not_answer_is_untested_not_missing() -> None:
    results = [PaperMetadata(title=TOPICS[TOPIC][0], year=2000)]
    search = FakeTopicSearch(results, failed=["openalex"], problems={"openalex": "Add a key."})
    explainer = DemoExplainer()
    explainer.reading_map = None  # type: ignore[assignment,method-assign]  # not to be paid for
    outcome = asyncio.run(check_topic(TOPIC, ReadingMapFinder(search), explainer))  # type: ignore[arg-type]
    assert outcome.untested == "Add a key."
    text = report([outcome], with_model=True)
    assert "1 of 1 topics could not be tested" in text and "Add a key." in text
    assert "NOT FOUND" not in text and "found: 0 of 0" in text


def test_says_when_another_service_failed() -> None:
    search = FakeTopicSearch(
        [PaperMetadata(title=TOPICS[TOPIC][0], year=2000)], failed=["semantic_scholar"]
    )
    outcome = asyncio.run(check_topic(TOPIC, ReadingMapFinder(search), None))  # type: ignore[arg-type]
    assert outcome.untested == "" and outcome.offered == 1
    fine = Outcome("another topic", [])
    text = report([outcome, fine], with_model=False)
    assert "- In 1 of 2 topics, Semantic Scholar did not answer any search." in text


def _problem(response: httpx.Response, topics: int) -> str | None:
    async def run() -> str | None:
        client = httpx.AsyncClient(
            base_url="https://api.openalex.org", transport=httpx.MockTransport(lambda _: response)
        )
        return await openalex_problem(OpenAlexProvider(client, api_key=None), topics, 0.02)

    return asyncio.run(run())


def test_asks_openalex_before_spending_anything() -> None:
    left = httpx.Response(
        200, json={"results": []}, headers={"X-RateLimit-Remaining-USD": "0.0999"}
    )
    assert _problem(left, 4) is None
    short = _problem(left, 9)
    assert short is not None and "$0.18" in short and "at most 4 today" in short
    spent = _problem(httpx.Response(429, json={"reason": "daily_budget"}), 1)
    assert spent is not None and "OPENALEX_API_KEY" in spent


def test_a_subtitle_does_not_hide_a_paper() -> None:
    title = "Mindfulness-Based Stress Reduction vs Escitalopram for the Treatment of Adults"
    assert _find(title, ["Another", f"{title}: A Randomized Clinical Trial of Two Hundred"]) == 1
    # Too few words to tell a subtitle from another paper.
    assert _find("Minimum Wages and Employment", ["Minimum Wages and Employment: A Case"]) is None
