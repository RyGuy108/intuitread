import pytest
from fastapi.testclient import TestClient

from app.ai.base import (
    Explainer,
    KeyTerm,
    LibraryChatDraft,
    LibraryChatRequest,
    LibraryContext,
    PaperContext,
    PaperSuggestion,
    PrereqDraft,
    PrereqRequest,
)
from app.ai.demo_explainer import DemoExplainer
from tests.conftest import FakeLookup


class RecommendingExplainer(DemoExplainer):
    """Recommends one real paper, one invented one and (for the library) one already owned."""

    def __init__(self) -> None:
        self.libraries: list[LibraryContext] = []
        self.requests: list[LibraryChatRequest] = []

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

    async def library_chat(
        self, library: LibraryContext, request: LibraryChatRequest
    ) -> LibraryChatDraft:
        self.libraries.append(library)
        self.requests.append(request)
        return LibraryChatDraft(
            answer="Start with the basics, then long-document attention.",
            papers=[
                PaperSuggestion(title="Attention Is All You Need", reason="foundation"),
                PaperSuggestion(title="Sparse Attention for Long Documents", reason="you have it"),
                PaperSuggestion(title="Longformer: The Long-Document Transformer", reason="next"),
                PaperSuggestion(title="Imaginary Transformers", reason="invented"),
            ],
        )


@pytest.fixture
def explainer() -> Explainer:
    return RecommendingExplainer()


def test_prerequisites_are_saved_and_only_real_papers_offered(
    client: TestClient, paper_id: str, lookup: FakeLookup
) -> None:
    url = f"/api/v1/papers/{paper_id}/prerequisites"
    assert client.get(url, params={"wait": True}).json()["level"] == "undergrad"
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


def test_library_chat_sees_every_paper_and_recommends_a_checked_path(
    client: TestClient, paper_id: str, explainer: RecommendingExplainer
) -> None:
    response = client.post(
        "/api/v1/library/chat", json={"question": "What should I read on long-context attention?"}
    )
    assert response.status_code == 200, response.text
    question, answer = response.json()
    assert question["role"] == "user"
    assert [p["title"] for p in answer["papers"]] == [
        "Attention Is All You Need",
        "Sparse Attention for Long Documents",
        "Longformer: The Long-Document Transformer",
    ]
    owned = answer["papers"][1]
    assert owned["library_paper_id"] == paper_id and owned["source"] == "library"
    assert answer["extra"]["not_found"] == ["Imaginary Transformers"]
    assert [p.title for p in explainer.libraries[0].papers] == [
        "Sparse Attention for Long Documents"
    ]

    # The second message sees the first exchange, including what was recommended.
    client.post("/api/v1/library/chat", json={"question": "Why that order?"})
    memory = explainer.requests[1].memory or ""
    assert "long-context attention" in memory and "1. Attention Is All You Need" in memory
    assert len(client.get("/api/v1/library/chat").json()) == 4

    assert client.delete("/api/v1/library/chat").status_code == 204
    assert client.get("/api/v1/library/chat").json() == []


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
    chat = asyncio.run(demo.library_chat(LibraryContext([]), LibraryChatRequest("hi", Level.GRAD)))
    assert "empty" in chat.answer
