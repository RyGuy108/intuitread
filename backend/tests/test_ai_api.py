import base64
import time

import pytest
from fastapi.testclient import TestClient

from app.ai.base import (
    AIProviderError,
    ChatDraft,
    ChatRequest,
    DigestRequest,
    ExplainDraft,
    ExplainRequest,
    PaperContext,
)
from tests.pdf_factory import make_pdf

PNG = base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"\x00" * 16).decode()


class RecordingExplainer:
    name = "recording"

    def __init__(self) -> None:
        self.explains: list[ExplainRequest] = []
        self.chats: list[ChatRequest] = []
        self.chat_digests: list[str] = []
        self.digests: list[DigestRequest] = []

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
        self.chat_digests.append(paper.digest)
        return ChatDraft(answer=f"Answer {len(self.chats)}", quotes=["global tokens are essential"])

    async def digest(self, paper: PaperContext, request: DigestRequest) -> str:
        self.digests.append(request)
        return f"Notes from the {request.stage.value} pass on {paper.title}."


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


def test_only_a_novice_gets_a_short_version_first() -> None:
    from app.ai.base import ExplainRequest, Level, Target
    from app.ai.prompts import LONGER_HEADING, explain_instruction

    def prompt(level: Level) -> str:
        return explain_instruction(ExplainRequest(Target.SELECTION, level, text="attention"))

    assert LONGER_HEADING in prompt(Level.HIGH_SCHOOL)
    assert all(LONGER_HEADING not in prompt(v) for v in Level if v is not Level.HIGH_SCHOOL)


def test_explain_snip_sends_png(
    client: TestClient, paper_id: str, explainer: RecordingExplainer
) -> None:
    response = client.post(
        f"/api/v1/papers/{paper_id}/explain",
        json={"target": "snip", "image_base64": f"data:image/png;base64,{PNG}", "page_number": 2},
    )
    assert response.status_code == 200, response.text
    assert explainer.explains[0].image_png is not None


def test_snip_with_a_question_asks_it_and_saves_it_to_chat(
    client: TestClient, paper_id: str, explainer: RecordingExplainer
) -> None:
    question = "Does this attention pattern support the authors' reading?"
    response = client.post(
        f"/api/v1/papers/{paper_id}/explain",
        json={
            "target": "snip",
            "image_base64": f"data:image/png;base64,{PNG}",
            "page_number": 2,
            "question": question,
            "label": "Figure",
            "save_to_chat": True,
        },
    )
    assert response.status_code == 200, response.text
    assert explainer.explains[0].question == question
    asked = response.json()["messages"][0]
    assert question in asked["content"]
    assert asked["extra"]["question"] == question

    from app.ai.prompts import explain_instruction

    prompt = explain_instruction(explainer.explains[0])
    assert "<question>" in prompt and question in prompt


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
    assert first.json()[0]["kind"] == "chat"
    assert explainer.chats[0].memory == ""
    client.post(
        f"/api/v1/papers/{paper_id}/chat",
        json={"question": "Why globals?", "focus_text": "global tokens", "level": "expert"},
    )
    second_request = explainer.chats[1]
    assert second_request.memory is not None
    assert "### You\n\nWhat is new?" in second_request.memory
    assert "### IntuitRead\n\nAnswer 1" in second_request.memory
    assert second_request.focus_text == "global tokens"

    history = client.get(f"/api/v1/papers/{paper_id}/chat").json()
    assert [m["role"] for m in history] == ["user", "assistant", "user", "assistant"]
    assert client.delete(f"/api/v1/papers/{paper_id}/chat").status_code == 204
    assert client.get(f"/api/v1/papers/{paper_id}/chat").json() == []


def test_explanations_and_chat_share_one_memory_file(
    client: TestClient, paper_id: str, explainer: RecordingExplainer
) -> None:
    explained = client.post(
        f"/api/v1/papers/{paper_id}/explain",
        json={
            "target": "selection",
            "text": "sparse attention",
            "page_number": 1,
            "save_to_chat": True,
            "label": "Selection",
        },
    )
    assert explained.status_code == 200, explained.text
    asked, answer = explained.json()["messages"]
    assert asked["kind"] == "explain" and asked["extra"]["source"] == "sparse attention"
    assert answer["content"].startswith("It cuts memory.")
    assert len(answer["citations"]) == 2  # the invented quote never reaches the chat

    # The reader's notes go in the same file and survive new messages.
    notes = client.put(f"/api/v1/papers/{paper_id}/memory", json={"notes": "I am a chemist."})
    assert notes.status_code == 200
    client.post(f"/api/v1/papers/{paper_id}/chat", json={"question": "And then?"})
    memory = explainer.chats[0].memory or ""
    assert "I am a chemist." in memory
    assert "### You asked to explain: Selection, p. 1" in memory
    assert "It cuts memory." in memory

    # A later explanation reads the chat too.
    client.post(f"/api/v1/papers/{paper_id}/explain", json={"target": "selection", "text": "x"})
    assert "And then?" in (explainer.explains[-1].memory or "")

    stored = client.get(f"/api/v1/papers/{paper_id}/memory").json()
    assert stored["notes"] == "I am a chemist."
    assert stored["markdown"].count("### IntuitRead") == 2
    download = client.get(f"/api/v1/papers/{paper_id}/memory.md")
    assert download.headers["content-type"].startswith("text/markdown")

    # Clearing the chat keeps the notes.
    client.delete(f"/api/v1/papers/{paper_id}/chat")
    cleared = client.get(f"/api/v1/papers/{paper_id}/memory").json()
    assert cleared["notes"] == "I am a chemist." and "### IntuitRead" not in cleared["markdown"]


def test_ai_status_reports_provider(client: TestClient) -> None:
    status = client.get("/api/v1/ai/status").json()
    assert (status["provider"], status["model"]) == ("recording", None)


def _wait_until_read(client: TestClient, paper_id: str) -> dict[str, object]:
    for _ in range(200):
        body: dict[str, object] = client.get(f"/api/v1/papers/{paper_id}/prep").json()
        if body["state"] not in ("reading", "idle"):
            return body
        time.sleep(0.01)
    raise AssertionError("the paper was never read")


def test_paper_is_read_on_upload_and_answers_use_the_notes(
    client: TestClient, paper_id: str, explainer: RecordingExplainer
) -> None:
    status = _wait_until_read(client, paper_id)
    status.pop("writing")
    assert status == {
        "state": "ready",
        "stages_done": 2,
        "stages_total": 2,
        "stage": None,
        "error": None,
        "details_pending": False,
    }
    # Read once, map then deep, with no question asked.
    assert [d.stage for d in explainer.digests] == ["map", "deep"]
    assert explainer.chats == []

    client.post(f"/api/v1/papers/{paper_id}/chat", json={"question": "What is new?"})
    notes = explainer.chat_digests[0]
    assert "map pass" in notes and "deep pass" in notes
    assert notes.index("map pass") < notes.index("deep pass")

    memory = client.get(f"/api/v1/papers/{paper_id}/memory").json()
    assert "deep pass" in memory["reading_notes"]

    # Opening the paper again does not read it again.
    client.get(f"/api/v1/papers/{paper_id}/prep")
    assert len(explainer.digests) == 2

    assert client.delete(f"/api/v1/papers/{paper_id}").status_code == 204
    assert not list((client.app.state.settings.storage_dir / "digest").glob("*.md"))  # type: ignore[attr-defined]


def test_failed_read_is_reported_and_not_retried_at_once(
    client: TestClient, paper_id: str, explainer: RecordingExplainer
) -> None:
    _wait_until_read(client, paper_id)
    prep = client.app.state.prep  # type: ignore[attr-defined]
    prep.forget(paper_id)

    async def broken(paper: PaperContext, request: DigestRequest) -> str:
        raise AIProviderError("Claude is rate limited; try again in a moment")

    explainer.digest = broken  # type: ignore[method-assign]
    status = _wait_until_read(client, paper_id)
    assert status["state"] == "failed"
    assert "rate limited" in str(status["error"])
    # Questions still work while the read is failing; they just go without notes.
    response = client.post(f"/api/v1/papers/{paper_id}/chat", json={"question": "What is new?"})
    assert response.status_code == 200
    assert explainer.chat_digests[-1] == ""
    assert client.get(f"/api/v1/papers/{paper_id}/prep").json()["state"] == "failed"


def test_chat_passes_attached_documents_and_cites_only_the_paper(
    client: TestClient, paper_id: str, explainer: RecordingExplainer
) -> None:
    response = client.post(
        f"/api/v1/papers/{paper_id}/chat",
        json={
            "question": "How does my draft compare?",
            "attachments": [{"name": "draft.pdf", "text": "My draft uses dense attention."}],
        },
    )
    assert response.status_code == 200, response.text
    question, answer = response.json()
    assert question["extra"]["attachments"] == ["draft.pdf"]
    assert explainer.chats[0].attachments == [("draft.pdf", "My draft uses dense attention.")]
    # Quotes are still checked against the paper alone.
    assert answer["citations"] == [{"quote": "global tokens are essential", "page_number": 2}]


def test_chat_limits_attachments(client: TestClient, paper_id: str) -> None:
    files = [{"name": f"{n}.txt", "text": "x"} for n in range(6)]
    response = client.post(
        f"/api/v1/papers/{paper_id}/chat", json={"question": "Hi", "attachments": files}
    )
    assert response.status_code == 422


def test_chat_prompt_keeps_attachments_apart_from_the_paper() -> None:
    from app.ai.base import Level
    from app.ai.prompts import chat_instruction

    text = chat_instruction(
        ChatRequest(question="Compare", level=Level.GRAD, attachments=[("notes.md", "Mine")])
    )
    assert '<attachment name="notes.md">\nMine\n</attachment>' in text
    assert "never quote them as the paper" in text
