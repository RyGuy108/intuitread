"""Filling an evidence table: every answer that is shown has a quote that is in the paper."""

import asyncio
import json
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.ai.base import (
    AIProviderError,
    EvidenceAnswer,
    EvidenceDraft,
    EvidenceRequest,
    Explainer,
    PaperContext,
    TakePoint,
    TakeVerdict,
)
from app.ai.custom_explainer import CustomExplainer
from app.ai.demo_explainer import DemoExplainer
from app.ai.model_server import Location, ModelClient, ModelServer, ServerKind
from app.ai.prompts import evidence_instruction
from tests.conftest import make_pdf
from tests.test_ai_costs import PAPER, FakeClaude, _explainer

MEMORY = "Our method reduces memory use by a factor of eight on documents of 16k tokens."


class FillingExplainer(DemoExplainer):
    def __init__(self) -> None:
        self.asked: list[EvidenceRequest] = []
        self.answers: list[EvidenceAnswer] = []
        self.fails = False
        self.cost: float | None = 0.0123

    async def find_evidence(self, paper: PaperContext, request: EvidenceRequest) -> EvidenceDraft:
        self.asked.append(request)
        if self.fails:
            raise AIProviderError("the model is busy")
        return EvidenceDraft(answers=self.answers)

    def evidence_cost(self, paper: PaperContext, request: EvidenceRequest) -> float | None:
        assert any(text for _, text in paper.pages)
        return self.cost


@pytest.fixture
def explainer() -> Explainer:
    return FillingExplainer()


def fill(client: TestClient, paper_id: str, *questions: str) -> Any:
    return client.post(f"/api/v1/papers/{paper_id}/evidence", json={"questions": list(questions)})


def answer(number: int, text: str, *quotes: str, reported: bool = True) -> EvidenceAnswer:
    return EvidenceAnswer(question=number, reported=reported, answer=text, quotes=list(quotes))


def test_an_answer_comes_with_its_quote_and_page(
    client: TestClient, paper_id: str, explainer: FillingExplainer
) -> None:
    explainer.answers = [answer(1, " Eight times\n less ", MEMORY)]
    cells = fill(client, paper_id, "How much memory is saved?").json()
    assert cells == [
        {
            "state": "found",
            "answer": "Eight times less",
            "quote": MEMORY,
            "page_number": 2,
            "page_end": None,
        }
    ]
    assert explainer.asked[0].questions == ["How much memory is saved?"]


def test_an_invented_quote_is_rejected_with_its_answer(
    client: TestClient, paper_id: str, explainer: FillingExplainer
) -> None:
    explainer.answers = [
        answer(1, "A hundred times less", "Our method reduces memory use by a factor of 100."),
        answer(2, "No quote at all"),
        answer(3, "One is real", "This sentence was made up by the model.", MEMORY),
    ]
    cells = fill(client, paper_id, "Memory?", "Speed?", "Length?").json()
    assert [cell["state"] for cell in cells] == ["not_found", "not_found", "found"]
    assert cells[0]["answer"] == "" and cells[0]["quote"] is None
    assert cells[2]["quote"] == MEMORY


def test_not_reported_not_found_and_failed_are_told_apart(
    client: TestClient, paper_id: str, explainer: FillingExplainer
) -> None:
    # In another order, with one left out, and one that was not asked for.
    explainer.answers = [
        answer(9, "Nobody asked", MEMORY),
        answer(2, "Made up", "The sample had 40 people."),
        answer(1, "", reported=False),
    ]
    cells = fill(client, paper_id, "Who paid?", "How many people?", "Left out?").json()
    assert [cell["state"] for cell in cells] == ["not_reported", "not_found", "failed"]

    explainer.fails = True
    failed = fill(client, paper_id, "Who paid?")
    assert failed.status_code == 502 and failed.json()["detail"] == "the model is busy"


def test_a_scan_and_a_missing_paper_are_told_without_ai(
    client: TestClient, paper_id: str, explainer: FillingExplainer
) -> None:
    scan = client.post(
        "/api/v1/papers/upload", files={"file": ("scan.pdf", make_pdf([[]]), "application/pdf")}
    ).json()["id"]
    refused = fill(client, scan, "Anything?")
    assert refused.status_code == 422 and "no text layer" in refused.json()["detail"]
    assert fill(client, "0" * 32, "Anything?").status_code == 404
    assert fill(client, paper_id).status_code == 422
    assert fill(client, paper_id, "  ").status_code == 422
    assert explainer.asked == []


def test_the_estimate_uses_no_ai(
    client: TestClient, paper_id: str, explainer: FillingExplainer
) -> None:
    def estimate() -> Any:
        rows = [{"paper_id": paper_id, "questions": ["Memory?"]}] * 2
        rows.append({"paper_id": "0" * 32, "questions": ["Gone?"]})
        return client.post("/api/v1/evidence/estimate", json={"rows": rows}).json()["credits"]

    assert estimate() == pytest.approx(2.46)
    explainer.cost = None
    assert estimate() is None
    assert explainer.asked == []


def test_what_the_models_are_asked_and_how_it_is_read() -> None:
    asked = evidence_instruction(EvidenceRequest(["How many people?", "Which drug?"]))
    assert "1. How many people?\n2. Which drug?" in asked
    draft = EvidenceDraft.read(
        [
            TakePoint(verdict=TakeVerdict.SUPPORTED, claim="2.", text="Aspirin", quotes=["A."]),
            TakePoint(verdict=TakeVerdict.NOT_IN_PAPER, claim="1"),
            TakePoint(verdict=TakeVerdict.SUPPORTED, claim="Which?", text="Lost"),
        ]
    )
    assert [(a.question, a.reported, a.answer) for a in draft.answers] == [
        (2, True, "Aspirin"),
        (1, False, ""),
    ]


def test_a_hosted_model_reads_the_saved_copy_of_the_paper_and_says_what_it_costs() -> None:
    claude = FakeClaude()
    point = {"verdict": "supported", "claim": "1", "text": "One", "quotes": ["First page."]}
    claude.answer = json.dumps({"answer": "", "comparison": [point]})
    uses: list[Any] = []
    explainer = _explainer(claude, uses)
    request = EvidenceRequest(["How many?"])
    draft = asyncio.run(explainer.find_evidence(PAPER, request))
    assert draft.answers == [answer(1, "One", "First page.")]
    assert [use.task.value for use in uses] == ["evidence"]
    assert len(claude.calls) == 1

    short = explainer.evidence_cost(PAPER, request)
    long = PaperContext("p2", "Long", ["Ada"], [(1, "Many words. " * 20_000)])
    costly = explainer.evidence_cost(long, request)
    assert short and costly and 0 < short < costly < 1
    assert len(claude.calls) == 1


def test_the_readers_own_model_reads_all_of_a_long_paper() -> None:
    """Otherwise it would say "not reported" of what is on a page it never saw."""
    seen: list[str] = []

    def reply(request: httpx.Request) -> httpx.Response:
        prompt = json.dumps(json.loads(request.content)["messages"])
        seen.append(prompt)
        there = "needle in the haystack" in prompt
        point = {
            "verdict": "supported" if there else "not_in_paper",
            "claim": "1",
            "text": "Here" if there else "",
            "quotes": ["The needle in the haystack is here."] if there else [],
        }
        message = {"role": "assistant", "content": json.dumps({"comparison": [point]})}
        return httpx.Response(200, json={"message": message, "done": True, "done_reason": "stop"})

    server = ModelServer(
        ServerKind.OLLAMA, "http://localhost:11434", "m", 16_384, Location.COMPUTER
    )
    client = ModelClient(httpx.AsyncClient(transport=httpx.MockTransport(reply)))
    explainer = CustomExplainer(client, server)
    pages = [(n, "Plain words about hay. " * 200) for n in range(1, 31)]
    pages[14] = (15, "The needle in the haystack is here.")
    paper = PaperContext("p", "Long", ["Ada"], pages)
    draft = asyncio.run(explainer.find_evidence(paper, EvidenceRequest(["Where?"])))
    assert len(seen) > 1
    assert draft.answers == [answer(1, "Here", "The needle in the haystack is here.")]
    assert explainer.evidence_cost(paper, EvidenceRequest(["Where?"])) == 0
