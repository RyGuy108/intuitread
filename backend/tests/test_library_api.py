from fastapi.testclient import TestClient

from app.domain.paper import PaperMetadata
from tests.conftest import FakeImporter


def test_health(client: TestClient) -> None:
    assert client.get("/api/v1/health").json()["status"] == "healthy"


def test_upload_extracts_title_pages_and_serves_pdf(
    client: TestClient, paper_id: str, paper_pdf: bytes
) -> None:
    paper = client.get(f"/api/v1/papers/{paper_id}").json()
    assert paper["title"] == "Sparse Attention for Long Documents"
    assert paper["page_count"] == 2
    pdf = client.get(f"/api/v1/papers/{paper_id}/pdf")
    assert pdf.status_code == 200
    assert pdf.content == paper_pdf


def test_upload_rejects_non_pdf(client: TestClient) -> None:
    response = client.post(
        "/api/v1/papers/upload", files={"file": ("notes.pdf", b"hello", "application/pdf")}
    )
    assert response.status_code == 422


def test_import_link_uses_metadata(client: TestClient, importer: FakeImporter) -> None:
    response = client.post("/api/v1/papers/import", json={"link": "arxiv.org/abs/2608.00001"})
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["arxiv_id"] == "2608.00001"
    assert body["authors"] == ["Ada Researcher"]
    assert importer.links == ["arxiv.org/abs/2608.00001"]


def test_folders_organize_papers_and_deleting_keeps_papers(
    client: TestClient, paper_id: str
) -> None:
    thesis = client.post("/api/v1/folders", json={"name": "Thesis"}).json()
    chapter = client.post(
        "/api/v1/folders", json={"name": "Chapter 2", "parent_id": thesis["id"]}
    ).json()
    moved = client.patch(f"/api/v1/papers/{paper_id}", json={"folder_id": chapter["id"]})
    assert moved.json()["folder_id"] == chapter["id"]
    listed = client.get("/api/v1/papers", params={"folder_id": chapter["id"]}).json()
    assert [p["id"] for p in listed] == [paper_id]

    cycle = client.patch(f"/api/v1/folders/{thesis['id']}", json={"parent_id": chapter["id"]})
    assert cycle.status_code == 400

    assert client.delete(f"/api/v1/folders/{thesis['id']}").status_code == 204
    assert client.get("/api/v1/folders").json() == []
    assert client.get(f"/api/v1/papers/{paper_id}").json()["folder_id"] is None


def test_search_and_summary_update(client: TestClient, paper_id: str) -> None:
    client.patch(f"/api/v1/papers/{paper_id}", json={"summary": "Local windows plus globals."})
    assert len(client.get("/api/v1/papers", params={"q": "windows"}).json()) == 1
    assert client.get("/api/v1/papers", params={"q": "diffusion"}).json() == []


def test_page_text_range(client: TestClient, paper_id: str) -> None:
    whole = client.get(f"/api/v1/papers/{paper_id}/text").json()
    assert whole["page_count"] == 2
    assert [page["page_number"] for page in whole["pages"]] == [1, 2]
    assert "sparse attention pattern" in whole["pages"][0]["text"]

    second = client.get(f"/api/v1/papers/{paper_id}/text", params={"start_page": 2}).json()
    assert [page["page_number"] for page in second["pages"]] == [2]
    past_end = client.get(
        f"/api/v1/papers/{paper_id}/text", params={"start_page": 1, "end_page": 99}
    ).json()
    assert len(past_end["pages"]) == 2
    assert client.get("/api/v1/papers/missing/text").status_code == 404


def test_delete_paper_removes_it(client: TestClient, paper_id: str) -> None:
    assert client.delete(f"/api/v1/papers/{paper_id}").status_code == 204
    assert client.get(f"/api/v1/papers/{paper_id}").status_code == 404


def test_markdown_export(client: TestClient, paper_id: str) -> None:
    other = client.post("/api/v1/papers/import", json={"link": "2608.00001"}).json()
    client.patch(f"/api/v1/papers/{other['id']}", json={"title": "Longformer Revisited"})
    client.patch(
        f"/api/v1/papers/{paper_id}",
        json={
            "summary": "Builds on [[Longformer Revisited]] and [[paper:" + other["id"] + "|it]]."
        },
    )
    client.post(
        f"/api/v1/papers/{paper_id}/highlights",
        json={
            "page_number": 2,
            "rects": [{"x": 0.1, "y": 0.1, "w": 0.5, "h": 0.02}],
            "quote": "global tokens are essential",
            "note": "Key ablation",
        },
    )

    markdown = client.get(f"/api/v1/papers/{paper_id}/export.md").text
    assert markdown.startswith('---\ntitle: "Sparse Attention for Long Documents"')
    assert "[[Longformer Revisited]]" in markdown
    assert "[[Longformer Revisited|it]]" in markdown
    assert "> global tokens are essential (p. 2)" in markdown


def test_write_key_guards_changes(client: TestClient) -> None:
    from pydantic import SecretStr

    client.app.state.settings.write_api_key = SecretStr("s3cret")  # type: ignore[attr-defined]
    assert client.get("/api/v1/papers").status_code == 200
    assert client.post("/api/v1/folders", json={"name": "x"}).status_code == 401
    ok = client.post("/api/v1/folders", json={"name": "x"}, headers={"X-API-Key": "s3cret"})
    assert ok.status_code == 201


def test_upload_uses_the_arxiv_record(
    client: TestClient, importer: FakeImporter, paper_pdf: bytes
) -> None:
    importer.identified = PaperMetadata(
        title="Sparse Attention", authors=("Ada Researcher",), year=2026, arxiv_id="2608.00001"
    )
    files = {"file": ("sparse.pdf", paper_pdf, "application/pdf")}
    paper = client.post("/api/v1/papers/upload", files=files).json()
    assert (paper["title"], paper["authors"], paper["year"], paper["arxiv_id"]) == (
        "Sparse Attention",
        ["Ada Researcher"],
        2026,
        "2608.00001",
    )
