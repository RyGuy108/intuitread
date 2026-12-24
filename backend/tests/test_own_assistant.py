"""Work handed in by the reader's own assistant: checked and shown like the app's own, with no AI
call."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.ai.base import Explainer
from app.core.config import Settings
from app.db.models import LiteratureReview
from app.main import create_app
from tests.conftest import FakeImporter, _create_schema
from tests.test_reviews import FakeServices, make_crossref, make_search

QUOTE = "We find that global tokens are essential for question answering accuracy."
FROM_ABSTRACT = "We show that sparse attention halves memory use."
RATING = {"score": 9, "reason": "Sparse attention.", "quote": FROM_ABSTRACT}


class NoAI:
    """Fails the test when anything asks the app's AI."""

    name = "none"

    def __getattr__(self, name: str) -> Any:
        async def refuse(*_: Any, **__: Any) -> None:
            raise AssertionError(f"the app's AI was asked: {name}")

        return refuse


@pytest.fixture
def explainer() -> Explainer:
    return NoAI()


@pytest.fixture
def services() -> FakeServices:
    return FakeServices()


@pytest.fixture
def api(settings: Settings, services: FakeServices, importer: FakeImporter) -> Iterator[TestClient]:
    asyncio.run(_create_schema(settings.database_url))
    app = create_app(
        settings,
        explainer=NoAI(),
        importer=importer,  # type: ignore[arg-type]
        literature_search=make_search(services),
        crossref=make_crossref(services),
    )
    with TestClient(app) as client:
        yield client


def post(client: TestClient, path: str, body: dict[str, Any], expect: int = 200) -> Any:
    response = client.post(f"/api/v1/own-assistant{path}", json=body)
    assert response.status_code == expect, response.text
    return response.json()


def get(client: TestClient, path: str) -> Any:
    response = client.get(f"/api/v1{path}")
    assert response.status_code == 200, response.text
    return response.json()


# One paper


def test_summary_shows_where_the_apps_own_does(client: TestClient, paper_id: str) -> None:
    points = [
        {"section": "results", "text": "Global tokens matter.", "quotes": [QUOTE]},
        {"section": "problem", "text": "Attention is costly.", "quotes": ["attention cost grows"]},
    ]
    post(client, f"/papers/{paper_id}/summary", {"level": "grad", "points": points})
    saved = get(client, f"/papers/{paper_id}/structured-summary")
    assert [p["section"] for p in saved["points"]] == ["problem", "results"]
    assert saved["points"][1]["citations"][0]["page_number"] == 2
    assert saved["by_assistant"] and saved["level"] == "grad"


def test_an_invented_quote_saves_nothing(client: TestClient, paper_id: str) -> None:
    point = {"section": "results", "text": "It works.", "quotes": [QUOTE, "It cures all disease."]}
    refused = post(client, f"/papers/{paper_id}/summary", {"points": [point]}, 422)
    assert "It cures all disease." in refused["detail"]
    assert get(client, f"/papers/{paper_id}/structured-summary") is None
    uncited = {"section": "results", "text": "It works.", "quotes": []}
    post(client, f"/papers/{paper_id}/summary", {"points": [uncited]}, 422)
    for path in ("answers", "finds"):
        body = {"question": "Does it?", "answer": "Yes.", "quotes": ["It cures all disease."]}
        post(client, f"/papers/{paper_id}/{path}", body, 422)
    assert get(client, f"/papers/{paper_id}/chat") == []


def test_guide_recommends_only_papers_that_exist(
    client: TestClient, paper_id: str, importer: FakeImporter
) -> None:
    body = {
        "overview": "Builds on attention.",
        "level": "grad",
        "concepts": [{"term": "Attention", "meaning": "Weighs tokens (p. 1)."}],
        "papers": [
            {"title": "Attention Is All You Need", "first_author": "Vaswani", "reason": "Basis."},
            {"title": "A Paper Nobody Ever Wrote", "reason": "Invented."},
        ],
    }
    post(client, f"/papers/{paper_id}/guide", body)
    saved = get(client, f"/papers/{paper_id}/prerequisites")
    assert [p["title"] for p in saved["papers"]] == ["Attention Is All You Need"]
    assert saved["not_found"] == ["A Paper Nobody Ever Wrote"]
    assert saved["by_assistant"]
    assert importer.prefetched == ["1706.03762"]


def test_what_a_newcomer_reads_must_explain_its_terms(client: TestClient, paper_id: str) -> None:
    term = {"term": "global tokens", "meaning": "Words that every other word can see."}
    explained = {**term, "example": "Like a notice board in a hallway."}
    point = {"section": "results", "text": "It needs global tokens.", "quotes": [QUOTE]}
    path = f"/papers/{paper_id}/summary"
    for level in ("high_school", "undergrad"):
        refused = post(client, path, {"level": level, "points": [point]}, 422)
        assert "`terms`" in refused["detail"]
    post(client, path, {"level": "undergrad", "points": [point], "terms": [explained]})
    saved = get(client, f"/papers/{paper_id}/structured-summary")
    assert saved["terms"] == [{**explained, "in_paper": ""}]

    guide = {"level": "high_school", "overview": "Builds on attention.", "papers": []}
    path = f"/papers/{paper_id}/guide"
    refused = post(client, path, {**guide, "concepts": [explained, term]}, 422)
    assert "`example`" in refused["detail"]
    post(client, path, {**guide, "concepts": [explained]})


def test_answers_explanations_and_finds_join_the_papers_chat(
    client: TestClient, paper_id: str
) -> None:
    question = {"question": "What matters?", "quotes": [QUOTE]}
    post(client, f"/papers/{paper_id}/answers", {**question, "answer": "Global tokens."})
    explanation = {
        "passage": "local windows and global tokens",
        "page_number": 1,
        "explanation": "Most tokens look nearby.",
        "key_terms": [{"term": "window", "meaning": "a stretch of text"}],
    }
    post(client, f"/papers/{paper_id}/explanations", explanation)
    post(client, f"/papers/{paper_id}/finds", question)
    chat = get(client, f"/papers/{paper_id}/chat")
    assert [(m["role"], m["kind"]) for m in chat] == [
        ("user", "chat"),
        ("assistant", "chat"),
        ("user", "explain"),
        ("assistant", "explain"),
        ("user", "cite"),
        ("assistant", "cite"),
    ]
    assert chat[1]["citations"] == [{"quote": QUOTE, "page_number": 2}]
    assert chat[2]["extra"]["source"] == "local windows and global tokens"
    assert "**window**" in chat[3]["content"]
    assert all(m["extra"]["by_assistant"] for m in chat if m["role"] == "assistant")
    # The app's own AI reads the memory file, so it can follow up on them.
    assert "Global tokens." in get(client, f"/papers/{paper_id}/memory")["markdown"]


def test_comparison_is_of_the_readers_own_words(client: TestClient, paper_id: str) -> None:
    path = f"/papers/{paper_id}/comparison"
    backed = {"verdict": "supported", "claim": "global tokens matter", "quotes": [QUOTE]}
    assert "not written" in post(client, path, {"points": [backed]}, 422)["detail"]
    summary = {"summary": "I think global tokens matter most."}
    client.patch(f"/api/v1/papers/{paper_id}", json=summary)
    post(client, path, {"points": [backed]})
    saved = get(client, f"/papers/{paper_id}/comparison")
    assert saved["take"] == summary["summary"]
    assert saved["points"][0]["claim"] == "global tokens matter"
    not_theirs = {**backed, "claim": "local tokens are useless"}
    post(client, path, {"points": [not_theirs]}, 422)


# Several papers


def test_folder_answer_links_to_the_sentences(client: TestClient, paper_id: str) -> None:
    folder = client.post("/api/v1/folders", json={"name": "Attention"}).json()["id"]
    path = f"/folders/{folder}/answers"
    body = {
        "question": "What matters?",
        "answer": f"[This paper](paper:{paper_id}) needs global tokens [E1].",
        "citations": [{"paper_id": paper_id, "quote": QUOTE}],
    }
    post(client, path, body, 422)  # the paper is not in the folder yet
    client.patch(f"/api/v1/papers/{paper_id}", json={"folder_id": folder})
    post(client, path, body)
    answer = get(client, f"/folders/{folder}/chat")[1]
    assert "](cite:0)" in answer["content"] and "[E1]" not in answer["content"]
    assert f"(paper:{paper_id})" in answer["content"]
    assert answer["quotes"][0] | {"note": ""} == {
        "quote": QUOTE,
        "paper_id": paper_id,
        "page_number": 2,
        "page_end": None,
        "kind": "text",
        "note": "",
    }
    for bad in ("It is so [E2].", "[X](paper:nope) says so.", "[P1] says so."):
        post(client, path, {**body, "answer": bad}, 422)
    assert len(get(client, f"/folders/{folder}/chat")) == 2


def test_map_candidates_then_an_answer_about_the_map(client: TestClient, paper_id: str) -> None:
    found = post(client, "/reading-maps/candidates", {"topic": "long documents", "queries": []})
    by_title = {c["title"]: c for c in found["candidates"]}
    assert by_title["Attention Is All You Need"]["link"] == "1706.03762"
    made = client.post(
        "/api/v1/reading-maps",
        json={"topic": "Long documents", "items": [{"paper_id": paper_id, "reason": "Start."}]},
    ).json()
    body = {
        "question": "Where do I start?",
        "answer": f"With [it](paper:{paper_id}).",
        "papers": [{"title": "Longformer: The Long-Document Transformer", "reason": "Next."}],
    }
    post(client, f"/reading-maps/{made['id']}/answers", body)
    chat = get(client, f"/reading-maps/{made['id']}/chat")
    assert chat[1]["papers"][0]["arxiv_id"] == "2004.05150"
    post(client, f"/reading-maps/{made['id']}/answers", {**body, "quotes": ["Made up words."]}, 422)


# Literature reviews


def start(api: TestClient) -> Any:
    body = {
        "question": "Does sparse attention scale to long documents?",
        "queries": ["sparse attention"],
        "criteria": ["Studies attention on long inputs"],
    }
    return post(api, "/reviews", body, 201)


def rate_all(api: TestClient, work: Any) -> Any:
    ratings = [
        {"number": p["number"], **RATING}
        if "Mosses" not in p["title"]
        else {"number": p["number"], "score": 0, "reason": "About mosses."}
        for p in work["to_rate"]
    ]
    return post(api, f"/reviews/{work['review_id']}/ratings", {"ratings": ratings})


def test_a_whole_review(api: TestClient) -> None:
    work = start(api)
    path = f"/reviews/{work['review_id']}"
    assert work["next_step"] == "rate" and len(work["to_rate"]) == 3
    # The reader can watch it.
    seen = get(api, path)
    assert (seen["status"], seen["stage"], seen["stats"]["to_read"]) == ("running", "screening", 3)
    post(api, f"{path}/finish", {"themes": []}, 409)
    post(api, f"{path}/citations", {}, 409)

    work = rate_all(api, work)
    assert work["next_step"] == "follow_citations"
    work = post(api, f"{path}/citations", {})
    added = [p["title"] for p in work["to_rate"]]
    assert sorted(added) == ["Attention Is All You Need", "Longer Documents with Sparse Attention"]
    post(api, f"{path}/citations", {}, 409)
    work = rate_all(api, work)
    assert work["next_step"] == "finish"
    numbers = [p["number"] for p in work["to_group"]]
    assert len(numbers) == 4

    themes = [{"name": "Sparse patterns", "summary": "Fewer pairs.", "numbers": numbers[:3]}]
    assert post(api, f"{path}/finish", {"themes": themes})["next_step"] == "done"
    review = get(api, path)
    assert (review["status"], review["relevant"], review["stage"]) == ("done", 4, "done")
    stats = review["stats"]
    assert (stats["screened"], stats["from_citations"], stats["unrated"]) == (5, 2, 0)
    assert stats["by_assistant"] and "order" not in stats
    assert [t["name"] for t in review["themes"]] == ["Sparse patterns"]
    assert sum(p["theme"] == "Sparse patterns" for p in review["papers"]) == 3
    top = next(p for p in review["papers"] if p["title"].startswith("Sparse Attention"))
    assert top["quote"] == FROM_ABSTRACT
    assert top["venue"] == "Journal of Tests"  # the publisher's details
    post(api, f"{path}/ratings", {"ratings": [{"number": 1, **RATING}]}, 409)

    answer = {
        "question": "Which first?",
        "answer": f"[It](paper:{top['id']}).",
        "quotes": [FROM_ABSTRACT],
    }
    saved = post(api, f"{path}/answers", answer)
    assert saved[1]["quotes"][0]["quote"] == FROM_ABSTRACT


def test_ratings_are_checked(api: TestClient) -> None:
    work = start(api)
    path = f"/reviews/{work['review_id']}/ratings"
    invented = {"number": 1, "score": 9, "reason": "r", "quote": "A sentence nobody wrote."}
    after = post(api, path, {"ratings": [invented]})
    assert after["quotes_not_found"] == [1] and after["rated"] == 1
    post(api, path, {"ratings": [{**invented, "number": 99}]}, 409)
    # A rating can be put right.
    after = post(api, path, {"ratings": [{"number": 1, **RATING}]})
    assert after["quotes_not_found"] == [] and after["rated"] == 1


def test_an_abandoned_review_says_so_and_can_be_carried_on(api: TestClient) -> None:
    work = start(api)
    path = f"/reviews/{work['review_id']}"

    async def forget() -> None:
        async with api.app.state.session_factory() as session:  # type: ignore[attr-defined]
            review = await session.get(LiteratureReview, work["review_id"])
            long_ago = (datetime.now(UTC) - timedelta(hours=2)).isoformat()
            review.stats = {**review.stats, "touched": long_ago}
            await session.commit()

    api.portal.call(forget)  # type: ignore[union-attr]
    assert get(api, path)["status"] == "failed"
    assert "assistant stopped" in get(api, "/reviews")[0]["error"]
    assert len(get(api, f"/own-assistant{path}")["to_rate"]) == 3
    rate_all(api, work)
    assert get(api, path)["status"] == "running"


def test_a_review_by_the_apps_own_ai_is_left_alone(api: TestClient) -> None:
    async def add() -> str:
        async with api.app.state.session_factory() as session:  # type: ignore[attr-defined]
            review = LiteratureReview(question="Whose is it?", depth="quick", stats={})
            session.add(review)
            await session.commit()
            return review.id

    review_id = api.portal.call(add)  # type: ignore[union-attr]
    post(api, f"/reviews/{review_id}/ratings", {"ratings": [{"number": 1, **RATING}]}, 409)
