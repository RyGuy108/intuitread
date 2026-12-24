"""Terms taught to the reader, and the baseline that every summary and Guide explains its own."""

import asyncio
import json
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.ai.base import (
    AIProviderError,
    ConceptDraft,
    ConceptRequest,
    Explainer,
    KeyTerm,
    Level,
    PaperContext,
    PrereqRequest,
    SimplerIdea,
    SummaryRequest,
)
from app.ai.custom_explainer import CustomExplainer
from app.ai.demo_explainer import DemoExplainer
from app.ai.model_server import Location, ModelClient, ModelServer, ServerKind
from app.ai.prompts import (
    GROUND_UP,
    SYSTEM_PROMPT,
    concept_instruction,
    prerequisites_instruction,
    summary_instruction,
)
from app.services.passages import paper_passages
from app.services.prerequisites import Prerequisites
from app.services.structured_summary import StructuredSummary
from tests.conftest import PAPER_PAGES

PAGES = [(n, "\n".join(lines)) for n, lines in enumerate(PAPER_PAGES, 1)]


class TeachingExplainer(DemoExplainer):
    def __init__(self) -> None:
        self.asked: list[ConceptRequest] = []
        self.fails = False

    async def teach(self, paper_id: str, request: ConceptRequest) -> ConceptDraft:
        self.asked.append(request)
        if self.fails:
            raise AIProviderError("the model is busy")
        if request.on_text:
            request.on_text("A word that")
        return ConceptDraft(
            answer=f"A word that every other word sees, take {len(self.asked)}.",
            builds_on=[SimplerIdea(term="token", meaning="A piece of a word.")],
        )


@pytest.fixture
def explainer() -> Explainer:
    return TeachingExplainer()


def teach(client: TestClient, paper_id: str, **body: Any) -> list[dict[str, Any]]:
    response = client.post(
        f"/api/v1/papers/{paper_id}/concepts/stream",
        json={"term": "global tokens", "level": "undergrad", **body},
    )
    assert response.status_code == 200, response.text
    return [json.loads(line) for line in response.text.splitlines()]


def test_a_term_is_taught_once_from_the_papers_passages(
    client: TestClient, paper_id: str, explainer: TeachingExplainer
) -> None:
    first = teach(client, paper_id, meaning="Seen by all.", context="It needs global tokens.")
    assert first[0]["text"] == "A word that"
    lesson = first[-1]["result"]
    assert lesson["explanation"].endswith("take 1.")
    assert lesson["builds_on"] == [{"term": "token", "meaning": "A piece of a word."}]
    asked = explainer.asked[0]
    assert (asked.meaning, asked.context) == ("Seen by all.", "It needs global tokens.")
    assert any(page == 2 and "global tokens are essential" in text for page, text in asked.passages)

    # However it is written, it is saved; another level is another explanation.
    again = teach(client, paper_id, term="Global  Tokens")
    assert [line["result"] for line in again] == [lesson]
    teach(client, paper_id, level="expert")
    assert len(explainer.asked) == 2


def test_a_simpler_explanation_starts_from_the_one_that_did_not_help(
    client: TestClient, paper_id: str, explainer: TeachingExplainer
) -> None:
    teach(client, paper_id)
    simpler = teach(client, paper_id, simpler=True)[-1]["result"]
    assert simpler["simpler"] and simpler["explanation"].endswith("take 2.")
    assert explainer.asked[1].earlier.endswith("take 1.")
    assert "did not help" in concept_instruction(explainer.asked[1])
    assert teach(client, paper_id)[-1]["result"]["explanation"].endswith("take 1.")


def test_a_failure_is_told_and_not_saved(
    client: TestClient, paper_id: str, explainer: TeachingExplainer
) -> None:
    explainer.fails = True
    assert teach(client, paper_id)[-1]["error"] == "the model is busy"
    explainer.fails = False
    assert teach(client, paper_id)[-1]["result"]
    assert teach(client, "0" * 32)[-1]["status"] == 404


def test_deleting_the_paper_deletes_its_explanations(client: TestClient, paper_id: str) -> None:
    teach(client, paper_id)
    store = client.app.state.concepts  # type: ignore[attr-defined]
    assert store.read(paper_id, "global tokens", Level.UNDERGRAD)
    assert client.delete(f"/api/v1/papers/{paper_id}").status_code == 204
    assert store.read(paper_id, "global tokens", Level.UNDERGRAD) is None


def test_passages_are_only_those_on_the_term() -> None:
    found = paper_passages(PAGES, "global tokens", max_chars=2_000)
    assert {page for page, _ in found} == {1, 2}
    assert paper_passages(PAGES, "Bayesian prior", max_chars=2_000) == []
    assert paper_passages(PAGES, "??", max_chars=2_000) == []


def test_a_summary_is_saved_with_its_terms(client: TestClient, paper_id: str) -> None:
    url = f"/api/v1/papers/{paper_id}/structured-summary"
    written = client.post(url, json={"level": "undergrad"}).json()
    assert written["terms"] and written["terms"] == client.get(url).json()["terms"]
    text = " ".join(point["text"] for point in written["points"])
    assert all(term["term"] in text for term in written["terms"])


def test_what_was_saved_before_terms_had_examples_still_opens() -> None:
    old = {"level": "grad", "points": [], "created_at": "2026-12-20T10:00:00Z"}
    assert StructuredSummary.model_validate(old).terms == []
    concept = {"term": "Attention", "meaning": "Weighs tokens."}
    guide = Prerequisites.model_validate({"level": "grad", "overview": "", "concepts": [concept]})
    assert guide.concepts == [KeyTerm(term="Attention", meaning="Weighs tokens.")]


@pytest.mark.parametrize("level", list(Level))
def test_every_model_is_asked_to_explain_from_the_ground_up(level: Level) -> None:
    assert GROUND_UP in SYSTEM_PROMPT
    for instruction in (
        summary_instruction(SummaryRequest(level)),
        prerequisites_instruction(PrereqRequest(level)),
    ):
        assert "`key_terms`" in instruction and "`in_paper`" in instruction


# The reader's own model -----------------------------------------------------------------------


def own_model(replies: list[dict[str, Any]], seen: list[dict[str, Any]]) -> CustomExplainer:
    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        reply = {"role": "assistant", "content": json.dumps(replies.pop(0))}
        return httpx.Response(200, json={"message": reply, "done": True, "done_reason": "stop"})

    server = ModelServer(
        ServerKind.OLLAMA, "http://localhost:11434", "m", 16_384, Location.COMPUTER
    )
    http = httpx.AsyncClient(transport=httpx.MockTransport(answer))
    return CustomExplainer(ModelClient(http), server)


POINT = {"section": "problem", "text": "Attention is costly.", "quotes": ["attention cost grows"]}
TERM = {"term": "Attention", "meaning": "Weighs words.", "example": "He is Ada.", "in_paper": ""}


@pytest.mark.parametrize(
    ("level", "calls"), [(Level.HIGH_SCHOOL, 2), (Level.UNDERGRAD, 2), (Level.EXPERT, 1)]
)
def test_a_small_model_that_forgot_the_terms_is_asked_for_them(level: Level, calls: int) -> None:
    seen: list[dict[str, Any]] = []
    model = own_model([{"points": [POINT]}, {"key_terms": [TERM]}], seen)
    paper = PaperContext("p1", "T", [], PAGES)
    draft = asyncio.run(model.structured_summary(paper, SummaryRequest(level)))
    assert len(seen) == calls and len(draft.points) == 1
    assert [t.term for t in draft.terms] == (["Attention"] if calls == 2 else [])
    if calls == 2:
        assert "- Attention is costly." in seen[1]["messages"][-1]["content"]
