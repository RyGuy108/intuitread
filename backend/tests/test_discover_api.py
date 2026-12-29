import pytest
from fastapi.testclient import TestClient

from app.ai.base import (
    Explainer,
    KeyTerm,
    PaperContext,
    PaperSuggestion,
    PrereqDraft,
    PrereqRequest,
)
from app.ai.demo_explainer import DemoExplainer
from tests.conftest import FakeLookup


class RecommendingExplainer(DemoExplainer):
    """Recommends one real paper and one invented one."""

    async def prerequisites(self, paper: PaperContext, request: PrereqRequest) -> PrereqDraft:
        return PrereqDraft(
            overview=f"Builds on transformers. Level {request.level.value}.",
            concepts=[KeyTerm(term="Self-attention", meaning="Used throughout (p. 1).")],
            papers=[
                PaperSuggestion(
                    title="Attention Is All You Need", first_author="Vaswani", reason="Origin"
                ),
                PaperSuggestion(title="A Paper That Does Not Exist", reason="invented"),
            ],
        )


@pytest.fixture
def explainer() -> Explainer:
    return RecommendingExplainer()


def test_prerequisites_are_saved_and_only_real_papers_offered(
    client: TestClient, paper_id: str, lookup: FakeLookup
) -> None:
    url = f"/api/v1/papers/{paper_id}/prerequisites"
    response = client.post(url, json={"level": "grad"})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["level"] == "grad"
    assert body["concepts"][0]["term"] == "Self-attention"
    assert [p["title"] for p in body["papers"]] == ["Attention Is All You Need"]
    assert body["papers"][0]["link"] == "1706.03762"
    assert body["papers"][0]["library_paper_id"] is None
    assert body["not_found"] == ["A Paper That Does Not Exist"]
    assert "A Paper That Does Not Exist" in lookup.titles

    # Saved: reading it again makes no AI call and no lookups.
    lookup.titles.clear()
    assert client.get(url).json()["papers"][0]["title"] == "Attention Is All You Need"
    assert lookup.titles == []

    # Once added, the saved list says so.
    added = client.post("/api/v1/papers/import", json={"link": "1706.03762"}).json()
    client.patch(f"/api/v1/papers/{added['id']}", json={"title": "Attention Is All You Need"})
    assert client.get(url).json()["papers"][0]["library_paper_id"] == added["id"]

    client.delete(f"/api/v1/papers/{paper_id}")
    assert client.get(url).status_code == 404


def test_demo_mode_works_without_a_key(client: TestClient, paper_id: str) -> None:
    # The default fixture explainer is overridden above; use the demo explainer directly.
    import asyncio

    from app.ai.base import Level

    demo = DemoExplainer()
    paper = PaperContext(
        paper_id, "T", [], [(1, "Some text. References “A Real Sounding Paper Title Here,” 2020.")]
    )
    draft = asyncio.run(demo.prerequisites(paper, PrereqRequest(Level.GRAD)))
    assert [p.title for p in draft.papers] == ["A Real Sounding Paper Title Here"]
