import io
import zipfile
from urllib.parse import parse_qs, unquote, urlsplit

from fastapi.testclient import TestClient

from app.domain.paper import PaperMetadata
from tests.conftest import FakeImporter, wait_for_details
from tests.pdf_factory import make_pdf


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

    section = client.post(
        "/api/v1/folders", json={"name": "Section 1", "parent_id": chapter["id"]}
    ).json()
    cycle = client.patch(f"/api/v1/folders/{chapter['id']}", json={"parent_id": section["id"]})
    assert cycle.status_code == 400

    assert client.delete(f"/api/v1/folders/{thesis['id']}").status_code == 204
    [left] = client.get("/api/v1/folders").json()
    assert left["name"] == "Unnamed workspace"
    assert client.get(f"/api/v1/papers/{paper_id}").json()["folder_id"] == left["id"]


def test_everyone_has_a_workspace_to_name(client: TestClient) -> None:
    [first] = client.get("/api/v1/folders").json()
    assert (first["name"], first["parent_id"]) == ("Unnamed workspace", None)
    renamed = client.patch(f"/api/v1/folders/{first['id']}", json={"name": "Thesis"})
    assert renamed.status_code == 200
    assert [f["name"] for f in client.get("/api/v1/folders").json()] == ["Thesis"]


def test_what_was_saved_without_a_place_gets_one(client: TestClient, paper_id: str) -> None:
    thesis = client.post("/api/v1/folders", json={"name": "Thesis"}).json()["id"]
    notebook = client.post("/api/v1/notebooks", json={"title": "Draft"}).json()["id"]
    filed = client.post("/api/v1/notebooks", json={"title": "Plan", "folder_id": thesis}).json()
    places = {f["name"]: f["id"] for f in client.get("/api/v1/folders").json()}
    assert places.keys() == {"Thesis", "Unnamed workspace"}
    first = places["Unnamed workspace"]
    assert client.get(f"/api/v1/papers/{paper_id}").json()["folder_id"] == first
    assert client.get(f"/api/v1/notebooks/{notebook}").json()["folder_id"] == first
    assert client.get(f"/api/v1/notebooks/{filed['id']}").json()["folder_id"] == thesis


def test_deleting_a_workspace_moves_what_is_in_it(client: TestClient, paper_id: str) -> None:
    [first] = client.get("/api/v1/folders").json()
    thesis = client.post("/api/v1/folders", json={"name": "Thesis"}).json()["id"]
    inner = client.post("/api/v1/folders", json={"name": "Two", "parent_id": first["id"]}).json()
    client.patch(f"/api/v1/papers/{paper_id}", json={"folder_id": inner["id"]})
    here = f"/api/v1/folders/{first['id']}"
    for gone in ("nowhere", first["id"], inner["id"]):
        assert client.delete(here, params={"move_to": gone}).status_code == 404
    assert client.delete(here, params={"move_to": thesis}).status_code == 204
    assert [f["id"] for f in client.get("/api/v1/folders").json()] == [thesis]
    assert client.get(f"/api/v1/papers/{paper_id}").json()["folder_id"] == thesis


def test_no_workspace_goes_inside_another(client: TestClient) -> None:
    def folder(name: str, parent: str | None = None) -> str:
        made = client.post("/api/v1/folders", json={"name": name, "parent_id": parent})
        return str(made.json()["id"])

    def move(what: str, into: str) -> int:
        return client.patch(f"/api/v1/folders/{what}", json={"parent_id": into}).status_code

    thesis, teaching = folder("Thesis"), folder("Teaching")
    chapter = folder("Chapter 2", thesis)
    assert move(teaching, thesis) == 409
    assert move(teaching, chapter) == 409
    # A folder can go to another workspace, and one that stands by itself is a workspace.
    assert move(chapter, teaching) == 200
    client.patch(f"/api/v1/folders/{chapter}", json={"move_to_root": True})
    assert move(chapter, thesis) == 409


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


def test_why_a_paper_was_saved(client: TestClient, paper_id: str) -> None:
    path = f"/api/v1/papers/{paper_id}"
    assert client.get(path).json()["saved_note"] == ""
    added = client.get(path).json()["created_at"]
    client.patch(path, json={"saved_note": "  Baseline for section 3 "})
    client.patch(path, json={"reading_status": "read"})  # leaves the note as it is
    listed = client.get("/api/v1/papers").json()[0]
    assert (listed["saved_note"], listed["created_at"]) == ("Baseline for section 3", added)
    assert "## Why I saved it\n\nBaseline for section 3" in client.get(f"{path}/export.md").text

    assert client.patch(path, json={"saved_note": "x" * 501}).status_code == 422
    client.patch(path, json={"saved_note": ""})
    assert client.get(path).json()["saved_note"] == ""
    assert "Why I saved it" not in client.get(f"{path}/export.md").text


def test_markdown_export(client: TestClient, paper_id: str) -> None:
    other = client.post(
        "/api/v1/papers/import", json={"link": "2608.00001", "allow_duplicate": True}
    ).json()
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


def _exported(client: TestClient, folder_id: str, app: str, opened_at: str) -> dict[str, str]:
    response = client.get(
        f"/api/v1/folders/{folder_id}/export/{app}.zip", params={"opened_at": opened_at}
    )
    assert response.status_code == 200, response.text
    archive = zipfile.ZipFile(io.BytesIO(response.content))
    return {name: archive.read(name).decode() for name in archive.namelist()}


def test_folder_export(client: TestClient, paper_id: str) -> None:
    def folder(name: str, parent: str | None = None) -> str:
        made = client.post("/api/v1/folders", json={"name": name, "parent_id": parent})
        return str(made.json()["id"])

    def paper(title: str, folder_id: str | None) -> str:
        added = client.post(
            "/api/v1/papers/import", json={"link": "2608.00001", "allow_duplicate": True}
        ).json()
        change = {"title": title, "folder_id": folder_id}
        client.patch(f"/api/v1/papers/{added['id']}", json=change)
        return str(added["id"])

    top = folder("Thesis: ch. 2")
    inner = folder("..", folder("Methods", top))
    client.patch(f"/api/v1/papers/{paper_id}", json={"folder_id": top})
    paper("Why (and How)? 50% [Faster]", inner)
    copy = paper("Sparse attention for long documents", inner)
    elsewhere = paper("Longformer", None)
    summary = "See [[paper:" + copy + "|the copy]], [[Longformer]] and [[Not added]]."
    client.patch(f"/api/v1/papers/{paper_id}", json={"summary": summary})
    words = "global *tokens* cost $5 & x_i, (see [[1]])"
    client.post(
        f"/api/v1/papers/{paper_id}/highlights",
        json={"page_number": 2, "quote": words, "note": "Key [[paper:" + copy + "]]"},
    )
    client.post(
        f"/api/v1/papers/{paper_id}/margin-notes",
        json={"page_number": 1, "y": 0.5, "text": "Check $n^2$"},
    )

    client.post(
        "/api/v1/web-links",
        json={"url": "https://a.example/x_(y)", "folder_id": top, "note": "See [[Longformer]]"},
    ).raise_for_status()

    site = "http://localhost:3000"
    main = "Thesis ch. 2/Sparse Attention for Long Documents.md"
    second = f"Sparse attention for long documents ({copy[:6]})"
    names = {
        main,
        "Thesis ch. 2/Methods/Untitled/Why (and How) 50% Faster.md",
        f"Thesis ch. 2/Methods/Untitled/{second}.md",
        "Thesis ch. 2/Websites in Thesis ch. 2.md",
    }

    obsidian = _exported(client, top, "obsidian", site)
    assert set(obsidian) == names
    note = obsidian[main]
    assert note.startswith('---\ntitle: "Sparse Attention for Long Documents"')
    assert f"[[{second}|the copy]], [[Longformer]] and [[Not added]]." in note
    assert f"Key [[{second}]]" in note
    assert f"**[p. 1]({site}/papers/{paper_id}?page=1).** Check $n^2$" in note
    # The words of the paper are not formatting, and the page opens the reader at the passage.
    line = next(line for line in note.splitlines() if line.startswith("> "))
    shown, _, address = line.removeprefix("> ").rpartition(" ([p. 2](")
    assert shown == r"global \*tokens\* cost \$5 & x_i, (see \[[1]])"
    assert parse_qs(urlsplit(address.removesuffix("))")).query) == {"page": ["2"], "quote": [words]}

    websites = obsidian["Thesis ch. 2/Websites in Thesis ch. 2.md"]
    assert "](https://a.example/x_%28y%29)\n\nSee [[Longformer]]\n" in websites

    notion = _exported(client, top, "notion", site)
    assert set(notion) == names
    note = notion[main]
    assert note.startswith("# Sparse Attention for Long Documents\n")
    assert "\n---" not in note
    assert f"[Longformer]({site}/papers/{elsewhere}) and [[Not added]]." in note
    target = note.split("[the copy](")[1].split(")")[0]
    assert f"Thesis ch. 2/{unquote(target)}" == f"Thesis ch. 2/Methods/Untitled/{second}.md"

    # An address IntuitRead does not run at never gets into the files.
    assert "evil" not in "".join(_exported(client, top, "notion", "https://evil.example").values())
    assert client.get(f"/api/v1/folders/{top}/export/word.zip").status_code == 422
    assert client.get("/api/v1/folders/none/export/notion.zip").status_code == 404


def test_a_paper_is_not_added_twice(client: TestClient, importer: FakeImporter) -> None:
    link = {"link": "https://arxiv.org/abs/2608.00001v2"}
    first = client.post("/api/v1/papers/import", json=link)
    assert first.status_code == 201 and first.json()["already_in_library"] is False
    importer.links.clear()
    again = client.post("/api/v1/papers/import", json=link)
    assert again.status_code == 200 and again.json()["already_in_library"] is True
    assert again.json()["id"] == first.json()["id"]
    assert importer.links == []  # known by its arXiv ID, so nothing was downloaded
    # A link that doesn't say which paper it is: found by the downloaded paper's details.
    other = client.post("/api/v1/papers/import", json={"link": "https://a.org/x.pdf"})
    assert other.json()["already_in_library"] is True
    assert len(client.get("/api/v1/papers").json()) == 1

    second = client.post("/api/v1/papers/import", json={**link, "allow_duplicate": True})
    assert second.status_code == 201 and second.json()["id"] != first.json()["id"]


def test_a_link_to_a_paper_of_another_workspace_adds_it_here(
    client: TestClient, importer: FakeImporter
) -> None:
    one, two = (
        client.post("/api/v1/folders", json={"name": name}).json()["id"] for name in ("One", "Two")
    )
    for link in ("https://arxiv.org/abs/2608.00001", "https://a.org/x.pdf"):
        for folder in (one, two):
            client.post("/api/v1/papers/import", json={"link": link, "folder_id": folder})
    papers = client.get("/api/v1/papers").json()
    assert sorted(p["folder_id"] for p in papers) == sorted([one, two])


def test_uploading_the_same_file_or_paper_again(
    client: TestClient, importer: FakeImporter, paper_id: str, paper_pdf: bytes
) -> None:
    def upload(data: bytes, **form: str) -> tuple[int, str]:
        response = client.post(
            "/api/v1/papers/upload", files={"file": ("b.pdf", data, "application/pdf")}, data=form
        )
        return response.status_code, response.json()["id"]

    assert upload(paper_pdf) == (200, paper_id)
    # Another file of the paper is known by the title printed on it, without asking any service.
    other_file = make_pdf([["Another scan."]], title="Sparse attention for long documents.")
    assert upload(other_file) == (200, paper_id)
    # A title too short to tell papers apart proves nothing.
    client.patch(f"/api/v1/papers/{paper_id}", json={"title": "Sparse attention"})
    assert upload(make_pdf([["Another."]], title="Sparse attention"))[0] == 201
    assert upload(paper_pdf, allow_duplicate="true")[0] == 201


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
    added = client.post("/api/v1/papers/upload", files=files).json()
    assert added["title"] == "Sparse Attention for Long Documents"  # as printed, for now
    paper = client.get(f"/api/v1/papers/{wait_for_details(client, added['id'])}").json()
    assert (paper["title"], paper["authors"], paper["year"], paper["arxiv_id"]) == (
        "Sparse Attention",
        ["Ada Researcher"],
        2026,
        "2608.00001",
    )


def test_a_summary_never_replaces_one_written_elsewhere(client: TestClient, paper_id: str) -> None:
    url = f"/api/v1/papers/{paper_id}"

    def save(text: str, *over: str) -> int:
        body = {"summary": text, "summary_over": list(over)}
        return client.patch(url, json=body).status_code

    assert save("From one window.", "") == 200
    assert save("From another window.", "") == 409
    assert client.get(url).json()["summary"] == "From one window."
    # Sent again because the answer got lost: it is already saved.
    assert save("From one window.", "") == 200
    assert save("Both.", "", "From one window.") == 200
    assert client.get(url).json()["summary"] == "Both."
