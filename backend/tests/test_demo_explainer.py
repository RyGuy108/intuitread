from fastapi.testclient import TestClient


def test_demo_mode_runs_end_to_end_with_real_citations(client: TestClient, paper_id: str) -> None:
    assert client.get("/api/v1/ai/status").json()["provider"] == "demo"
    body = client.post(
        f"/api/v1/papers/{paper_id}/explain",
        json={
            "target": "paragraph",
            "text": "Our method reduces memory use by a factor of eight on documents of 16k "
            "tokens. We find that global tokens are essential for question answering accuracy.",
            "page_number": 2,
        },
    ).json()
    assert "Demo mode" in body["explanation"]
    assert body["unverified_quotes"] == 0
    assert {c["page_number"] for c in body["citations"]} == {2}

    summary = client.post(f"/api/v1/papers/{paper_id}/explain", json={"target": "paper"}).json()
    assert summary["citations"]

    answer = client.post(
        f"/api/v1/papers/{paper_id}/chat", json={"question": "What about memory use?"}
    ).json()
    assert answer[1]["citations"][0]["page_number"] == 2


def test_demo_cite_and_structured_summary(client: TestClient, paper_id: str) -> None:
    _, found = client.post(
        f"/api/v1/papers/{paper_id}/cite", json={"question": "How much memory does it use?"}
    ).json()
    assert found["citations"][0]["page_number"] == 2
    _, none = client.post(
        f"/api/v1/papers/{paper_id}/cite", json={"question": "Which GPU cluster trained it?"}
    ).json()
    assert none["extra"]["found"] is False

    summary = client.post(f"/api/v1/papers/{paper_id}/structured-summary", json={}).json()
    sections = {p["section"] for p in summary["points"]}
    assert {"problem", "method", "results"} <= sections
    assert all(p["citations"] for p in summary["points"])
