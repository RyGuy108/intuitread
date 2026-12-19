import base64

import pytest
from fastapi.testclient import TestClient

from app.ai.base import ChatDraft, ChatRequest, ExplainDraft, ExplainRequest, PaperContext
from tests.pdf_factory import make_pdf

PNG = base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"\x00" * 16).decode()


class RecordingExplainer:
    name = "recording"

    def __init__(self) -> None:
        self.explains: list[ExplainRequest] = []
        self.chats: list[ChatRequest] = []

    async def explain(self, paper: PaperContext, request: ExplainRequest) -> ExplainDraft:
        self.explains.append(request)
        return ExplainDraft(
            explanation="It cuts memory.",
            quotes=[
                "Our method reduces memory use by a factor of eight",  # real, page 2
                "attention cost grows quadratically",  # real but short-ish, page 1
                "We beat every baseline by 40 points.",  # invented
            ],
        )

    async def chat(self, paper: PaperContext, request: ChatRequest) -> ChatDraft:
        self.chats.append(request)
        return ChatDraft(answer=f"Answer {len(self.chats)}", quotes=["global tokens are essential"])


@pytest.fixture
def explainer() -> RecordingExplainer:
    return RecordingExplainer()


def test_explain_keeps_only_quotes_found_in_the_paper(
    client: TestClient, paper_id: str, explainer: RecordingExplainer
) -> None:
    response = client.post(
        f"/api/v1/papers/{paper_id}/explain",
        json={
            "target": "selection",
            "text": "sparse attention",
            "level": "high_school",
            "page_number": 1,
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert [(c["page_number"]) for c in body["citations"]] == [2, 1]
    assert body["unverified_quotes"] == 1
    assert body["level"] == "high_school"
    assert explainer.explains[0].level == "high_school"


def test_explain_snip_sends_png(
    client: TestClient, paper_id: str, explainer: RecordingExplainer
) -> None:
    response = client.post(
        f"/api/v1/papers/{paper_id}/explain",
        json={"target": "snip", "image_base64": f"data:image/png;base64,{PNG}", "page_number": 2},
    )
    assert response.status_code == 200, response.text
    assert explainer.explains[0].image_png is not None


@pytest.mark.parametrize(
    "payload",
    [
        {"target": "snip"},
        {"target": "snip", "image_base64": base64.b64encode(b"GIF89a").decode()},
        {"target": "selection", "text": "   "},
    ],
)
def test_explain_rejects_bad_requests(
    client: TestClient, paper_id: str, payload: dict[str, str]
) -> None:
    assert client.post(f"/api/v1/papers/{paper_id}/explain", json=payload).status_code == 422


def test_scanned_pdf_without_text_asks_for_snip(client: TestClient) -> None:
    blank = make_pdf([[]])
    paper = client.post(
        "/api/v1/papers/upload", files={"file": ("scan.pdf", blank, "application/pdf")}
    ).json()
    response = client.post(
        f"/api/v1/papers/{paper['id']}/explain", json={"target": "paragraph", "text": "x"}
    )
    assert response.status_code == 422
    assert "snip" in response.json()["detail"]


def test_chat_keeps_history_and_citations(
    client: TestClient, paper_id: str, explainer: RecordingExplainer
) -> None:
    first = client.post(f"/api/v1/papers/{paper_id}/chat", json={"question": "What is new?"})
    assert first.status_code == 200
    assert first.json()[1]["citations"] == [
        {"quote": "global tokens are essential", "page_number": 2}
    ]
    client.post(
        f"/api/v1/papers/{paper_id}/chat",
        json={"question": "Why globals?", "focus_text": "global tokens", "level": "expert"},
    )
    second_request = explainer.chats[1]
    assert [(t.role, t.content) for t in second_request.history] == [
        ("user", "What is new?"),
        ("assistant", "Answer 1"),
    ]
    assert second_request.focus_text == "global tokens"

    history = client.get(f"/api/v1/papers/{paper_id}/chat").json()
    assert [m["role"] for m in history] == ["user", "assistant", "user", "assistant"]
    assert client.delete(f"/api/v1/papers/{paper_id}/chat").status_code == 204
    assert client.get(f"/api/v1/papers/{paper_id}/chat").json() == []


def test_ai_status_reports_provider(client: TestClient) -> None:
    assert client.get("/api/v1/ai/status").json() == {"provider": "recording", "model": None}
