"""Notebooks, the notes of every paper to write with, and sources from outside the library."""

from typing import Any

from fastapi.testclient import TestClient

from app.core.viewer import LOCAL_USER_ID, acting_as
from app.db.models import AICall
from app.domain.paper import PaperMetadata
from app.services.notebooks import cited_papers, excerpt_of, plain_text, uses_of, with_attrs
from app.services.web_page import WebPage, read_page
from tests.conftest import PAPER_PAGES, FakeImporter
from tests.pdf_factory import make_pdf

API = "/api/v1"
QUOTE = "We propose a sparse attention pattern that attends to local windows and global tokens."


def _document(paper_id: str, page: int = 1) -> dict[str, Any]:
    return {
        "type": "doc",
        "content": [
            {
                "type": "paragraph",
                "content": [
                    {"type": "text", "text": "Sparse attention helps "},
                    {"type": "citation", "attrs": {"paperId": paper_id, "page": page}},
                    {"type": "text", "text": "."},
                ],
            },
            {"type": "passage", "attrs": {"paperId": paper_id, "page": page, "quote": QUOTE}},
        ],
    }


def _new(client: TestClient, **body: Any) -> dict[str, Any]:
    response = client.post(f"{API}/notebooks", json=body)
    assert response.status_code == 201, response.text
    created: dict[str, Any] = response.json()
    return created


def _save(client: TestClient, notebook: dict[str, Any], content: dict[str, Any]) -> Any:
    return client.put(
        f"{API}/notebooks/{notebook['id']}/content",
        json={"content": content, "revision": notebook["revision"]},
    )


def test_what_a_document_says() -> None:
    document = _document("abc")
    assert plain_text(document) == f"Sparse attention helps . {QUOTE}"
    assert cited_papers(document) == {"abc"}
    changed = with_attrs(document, lambda attrs: {**attrs, "paperId": "new"})
    assert cited_papers(changed) == {"new"} and cited_papers(document) == {"abc"}
    assert excerpt_of("word " * 100).endswith("word…")
    deep: dict[str, Any] = {"type": "text", "text": "in"}
    for _ in range(5000):
        deep = {"type": "blockquote", "content": [deep]}
    assert plain_text(deep) == "in"
    assert plain_text({"type": "doc", "content": "odd", "attrs": 3}) == ""


def test_several_notebooks_are_written_apart(client: TestClient, paper_id: str) -> None:
    first, second = _new(client, title="Related work"), _new(client)
    assert first["content"]["type"] == "doc" and first["pin_question"] is True
    saved = _save(client, first, _document(paper_id))
    assert saved.status_code == 200
    assert saved.json()["revision"] == 1 and saved.json()["words"] == 17
    listed = client.get(f"{API}/notebooks").json()
    assert [n["id"] for n in listed] == [first["id"], second["id"]]
    assert "content" not in listed[0] and listed[0]["excerpt"].startswith("Sparse attention")

    copy = client.post(f"{API}/notebooks/{first['id']}/duplicate").json()
    assert copy["title"] == "Related work (copy)"
    assert client.delete(f"{API}/notebooks/{first['id']}").status_code == 204
    assert client.get(f"{API}/notebooks/{first['id']}").status_code == 404
    content = client.get(f"{API}/notebooks/{copy['id']}").json()["content"]
    assert content == _document(paper_id)


def test_two_windows_do_not_write_over_each_other(client: TestClient, paper_id: str) -> None:
    notebook = _new(client)
    assert _save(client, notebook, _document(paper_id)).status_code == 200
    late = _save(client, notebook, {"type": "doc", "content": []})
    assert late.status_code == 409
    assert client.get(f"{API}/notebooks/{notebook['id']}").json()["content"] == _document(paper_id)
    # A new title is no change to the writing.
    client.patch(f"{API}/notebooks/{notebook['id']}", json={"title": "Chapter 2"})
    assert client.get(f"{API}/notebooks/{notebook['id']}").json()["revision"] == 1


def test_only_a_document_can_be_saved(client: TestClient) -> None:
    notebook = _new(client)
    assert _save(client, notebook, {"type": "text"}).status_code == 422
    huge = {"type": "doc", "content": [{"type": "text", "text": "a" * 3_000_001}]}
    assert _save(client, notebook, huge).status_code == 413


def test_a_notebook_moves_up_when_its_folder_is_deleted(client: TestClient) -> None:
    outer = client.post(f"{API}/folders", json={"name": "Thesis"}).json()["id"]
    inner = client.post(f"{API}/folders", json={"name": "Ch 2", "parent_id": outer}).json()["id"]
    notebook = _new(client, folder_id=inner)
    client.delete(f"{API}/folders/{inner}")
    address = f"{API}/notebooks/{notebook['id']}"
    assert client.get(address).json()["folder_id"] == outer
    client.patch(address, json={"pin_question": False})
    assert client.get(address).json()["folder_id"] == outer
    assert client.patch(address, json={"folder_id": None}).json()["folder_id"] is None
    assert client.patch(address, json={"folder_id": "nowhere"}).status_code == 404


def test_notes_of_every_paper_are_listed(client: TestClient, paper_id: str) -> None:
    client.post(
        f"{API}/papers/{paper_id}/highlights",
        json={"page_number": 1, "quote": QUOTE, "note": "Key claim #method", "color": "green"},
    )
    client.post(
        f"{API}/papers/{paper_id}/margin-notes", json={"page_number": 2, "y": 0.2, "text": "Hm"}
    )
    margin, highlight = client.get(f"{API}/notes").json()
    assert (margin["kind"], margin["text"], margin["quote"]) == ("margin", "Hm", "")
    assert highlight["quote"] == QUOTE and highlight["color"] == "green"
    assert highlight["paper_id"] == paper_id and highlight["page_number"] == 1


def test_a_notebook_has_the_notes_of_its_own_research(client: TestClient) -> None:
    def folder(name: str, parent_id: str | None = None) -> str:
        made = client.post(f"{API}/folders", json={"name": name, "parent_id": parent_id})
        return str(made.json()["id"])

    thesis = folder("Thesis")
    chapter = folder("Chapter 2", thesis)
    places: dict[str, str | None] = {
        "above": thesis,
        "own": chapter,
        "inside": folder("Methods", folder("Reading", chapter)),
        "beside": folder("Chapter 3", thesis),
        "elsewhere": folder("Another project"),
        "unfiled": None,
    }
    for name, folder_id in places.items():
        paper = client.post(
            f"{API}/papers/upload",
            files={"file": (f"{name}.pdf", make_pdf([[name, "Some words."]]), "application/pdf")},
            data={"allow_duplicate": "true"},
        ).json()["id"]
        client.patch(f"{API}/papers/{paper}", json={"folder_id": folder_id})
        margin = {"page_number": 1, "y": 0.2, "text": name}
        assert client.post(f"{API}/papers/{paper}/margin-notes", json=margin).status_code == 201
        quote = {"page_number": 1, "quote": "Some words.", "note": name}
        assert client.post(f"{API}/papers/{paper}/highlights", json=quote).status_code == 201

    def notes(notebook: dict[str, Any], **params: Any) -> list[str]:
        listed = client.get(f"{API}/notebooks/{notebook['id']}/notes", params=params).json()
        assert {note["kind"] for note in listed} == {"margin", "highlight"}
        return sorted({note["text"] for note in listed})

    notebook = _new(client, folder_id=chapter)
    assert notes(notebook) == ["above", "beside", "inside", "own"]
    assert notes(notebook, own_folder=True) == ["own"]
    loose = _new(client)
    assert notes(loose) == notes(loose, own_folder=True) == ["unfiled"]
    # It follows the notebook to another folder.
    elsewhere = places["elsewhere"]
    client.patch(f"{API}/notebooks/{notebook['id']}", json={"folder_id": elsewhere})
    assert notes(notebook) == ["elsewhere"]
    # What is in a notebook already is looked up among all notes.
    assert len(client.get(f"{API}/notes").json()) == 12
    assert client.get(f"{API}/notebooks/nowhere/notes").status_code == 404


def test_merging_copies_moves_the_citations(client: TestClient, paper_id: str) -> None:
    pages = [["A Cover Page", "With nothing on it to cite."], *PAPER_PAGES]
    other = client.post(
        f"{API}/papers/upload",
        files={"file": ("b.pdf", make_pdf(pages), "application/pdf")},
        data={"allow_duplicate": "true"},
    ).json()["id"]
    client.patch(f"{API}/papers/{other}", json={"title": PAPER_PAGES[0][0]})
    notebook = _new(client)
    _save(client, notebook, _document(other, page=2))
    merged = client.post(
        f"{API}/duplicates/merge", json={"keep_id": paper_id, "merge_ids": [other]}
    )
    assert merged.status_code == 200, merged.text
    after = client.get(f"{API}/notebooks/{notebook['id']}").json()
    assert cited_papers(after["content"]) == {paper_id}
    assert after["content"]["content"][1]["attrs"]["page"] == 1
    assert after["revision"] == 2


def test_an_outside_source_is_looked_up_and_kept(
    client: TestClient, importer: FakeImporter
) -> None:
    importer.looked_up = PaperMetadata(title="Deep learning", year=2015, doi="10.1038/nature14539")
    found = client.post(f"{API}/outside-sources/lookup", json={"query": "10.1038/nature14539"})
    assert found.json()["title"] == "Deep learning" and found.json()["source_url"] is None

    class Pages:
        async def read(self, url: str) -> WebPage:
            return WebPage(title="Attention? Attention!", site="Lil'Log", authors=["Lilian Weng"])

    client.app.state.web_pages = Pages()  # type: ignore[attr-defined]
    page = client.post(f"{API}/outside-sources/lookup", json={"query": "lilianweng.github.io/a"})
    details = page.json()
    assert details["entry_type"] == "webpage" and details["authors"] == ["Lilian Weng"]
    assert details["source_url"] == "https://lilianweng.github.io/a"

    source = client.post(f"{API}/outside-sources", json=details)
    assert source.status_code == 201, source.text
    address = f"{API}/outside-sources/{source.json()['id']}"
    assert client.patch(address, json={"year": 2018}).json()["year"] == 2018
    kept = client.get(f"{API}/outside-sources").json()
    assert [(s["title"], s["venue"], s["year"]) for s in kept] == [
        ("Attention? Attention!", "Lil'Log", 2018)
    ]
    assert client.patch(address, json={"source_url": "javascript:alert(1)"}).status_code == 422
    assert client.delete(address).status_code == 204
    assert client.get(f"{API}/outside-sources").json() == []


def test_who_wrote_a_page_and_when() -> None:
    html = b"""<title>Post</title><meta name="author" content="By Ada Lovelace and Alan Turing">
      <meta property="article:published_time" content="2018-06-24T00:00:00Z">"""
    page = read_page("https://x.org", "https://x.org", html)
    assert page.authors == ["Ada Lovelace", "Alan Turing"] and page.year == 2018
    profile = b"""<title>Post</title><meta property="article:author" content="https://fb.com/a">"""
    assert read_page("https://x.org", "https://x.org", profile).authors == []


def test_notes_are_tagged(client: TestClient, paper_id: str) -> None:
    made = client.post(
        f"{API}/papers/{paper_id}/highlights",
        json={
            "page_number": 1,
            "quote": "a",
            "tags": ["#critiques", " open  question ", "Critiques"],
        },
    ).json()
    assert made["tags"] == ["critiques", "open question"]
    margin = client.post(
        f"{API}/papers/{paper_id}/margin-notes", json={"page_number": 1, "y": 0.5, "text": "b"}
    ).json()
    assert margin["tags"] == []
    changed = client.patch(f"{API}/margin-notes/{margin['id']}", json={"tags": ["observations"]})
    assert changed.json()["tags"] == ["observations"] and changed.json()["text"] == "b"
    assert client.patch(f"{API}/highlights/{made['id']}", json={"note": "c"}).json()["tags"]
    assert {tag for note in client.get(f"{API}/notes").json() for tag in note["tags"]} == {
        "critiques",
        "open question",
        "observations",
    }
    assert "Tags: observations" in client.get(f"{API}/papers/{paper_id}/export.md").text


def test_notes_are_pinned_to_one_notebook(client: TestClient, paper_id: str) -> None:
    notebook, other = _new(client), _new(client)
    ids = [
        client.post(
            f"{API}/papers/{paper_id}/highlights", json={"page_number": 1, "quote": quote}
        ).json()["id"]
        for quote in "ab"
    ]
    pins = f"{API}/notebooks/{notebook['id']}/pins"
    for note_id in [*ids, ids[0]]:
        assert client.put(f"{pins}/{note_id}").status_code == 200
    assert client.put(f"{pins}/nothing").status_code == 404
    assert set(client.get(pins).json()["note_ids"]) == set(ids)
    assert client.get(f"{API}/notebooks/{other['id']}/pins").json() == {"note_ids": []}
    copy = client.post(f"{API}/notebooks/{notebook['id']}/duplicate").json()
    assert client.delete(f"{pins}/{ids[0]}").json() == {"note_ids": [ids[1]]}
    client.delete(f"{API}/highlights/{ids[1]}")
    assert client.get(pins).json() == {"note_ids": []}
    left = client.get(f"{API}/notebooks/{copy['id']}/pins").json()
    assert left == {"note_ids": [ids[0]]}


def test_tags_are_set_up_before_any_note_has_them(client: TestClient) -> None:
    address = f"{API}/note-tags"
    assert client.get(address).json() == {"tags": []}
    sent = {"tags": ["critiques", "#Critiques", " to  cite ", "observations"]}
    assert client.put(address, json=sent).json() == {
        "tags": ["critiques", "to cite", "observations"]
    }
    assert client.get(address).json() == {"tags": ["critiques", "to cite", "observations"]}
    assert client.put(address, json={"tags": ["x" * 41]}).status_code == 422
    assert client.put(address, json={"tags": []}).json() == {"tags": []}


def test_every_notebook_s_pins_are_listed_at_once(client: TestClient, paper_id: str) -> None:
    note = client.post(
        f"{API}/papers/{paper_id}/highlights", json={"page_number": 1, "quote": QUOTE}
    ).json()["id"]
    first, second, _ = (_new(client, title=title)["id"] for title in ("One", "Two", "Three"))
    for notebook in (first, second):
        assert client.put(f"{API}/notebooks/{notebook}/pins/{note}").status_code == 200
    listed = client.get(f"{API}/notebook-pins").json()
    assert sorted((pin["notebook_id"], pin["note_id"]) for pin in listed) == sorted(
        [(first, note), (second, note)]
    )
    client.delete(f"{API}/notebooks/{first}/pins/{note}")
    assert client.get(f"{API}/notebook-pins").json() == [{"notebook_id": second, "note_id": note}]
    client.delete(f"{API}/highlights/{note}")
    assert client.get(f"{API}/notebook-pins").json() == []


def _line(*parts: str | dict[str, Any]) -> dict[str, Any]:
    nodes = [
        {"type": "text", "text": part}
        if isinstance(part, str)
        else {"type": "citation", "attrs": part}
        for part in parts
    ]
    return {"type": "paragraph", "content": nodes}


def test_finds_the_sentence_a_source_stands_behind() -> None:
    own, other = {"paperId": "abc", "noteId": "n1", "page": 2}, {"paperId": "other"}
    document = {
        "type": "doc",
        "content": [
            _line("First, a claim ", own, ". A second one ", other, " goes on. A third. ", own),
            {"type": "passage", "attrs": {"paperId": "abc", "page": 3, "quote": QUOTE}},
            {"type": "figure", "attrs": {"paperId": "abc", "page": 4, "label": "Figure 2"}},
        ],
    }
    uses = uses_of(document, "abc")
    assert [(use.at, use.sentence) for use in uses] == [
        (0, "First, a claim."),
        (2, "A third."),
        (3, ""),
        (4, ""),
    ]
    assert (uses[0].note_id, uses[2].quote, uses[3].label) == ("n1", QUOTE, "Figure 2")
    assert [use.sentence for use in uses_of(document, "other")] == ["A second one goes on."]
    short = {
        "type": "doc",
        "content": [_line("So. He et al. show, e.g. in Fig. 2, that ", own, " it works.")],
    }
    assert [use.sentence for use in uses_of(short, "abc")] == [
        "He et al. show, e.g. in Fig. 2, that it works."
    ]
    odd = {"type": "doc", "content": [_line({"paperId": "abc", "page": "x"}), 3]}
    assert [(use.page, use.sentence) for use in uses_of(odd, "abc")] == [(None, "")]


def test_a_paper_says_where_it_is_used(client: TestClient, paper_id: str) -> None:
    first, second = _new(client, title="Related work"), _new(client, title="Elsewhere")
    assert client.get(f"{API}/papers/{paper_id}/notebook-uses").json() == []
    _save(client, first, _document(paper_id))
    _save(client, second, _document("another"))
    uses = client.get(f"{API}/papers/{paper_id}/notebook-uses").json()
    assert [(use["notebook_title"], use["at"], use["sentence"]) for use in uses] == [
        ("Related work", 0, "Sparse attention helps."),
        ("Related work", 1, ""),
    ]
    assert client.get(f"{API}/papers/nothing/notebook-uses").status_code == 404


def test_what_ai_was_used_for_around_a_notebook(client: TestClient, paper_id: str) -> None:
    async def called(task: str, paper: str | None, model: str = "m") -> None:
        async with client.app.state.session_factory() as session:  # type: ignore[attr-defined]
            with acting_as(LOCAL_USER_ID):
                session.add(
                    AICall(
                        task=task,
                        paper_id=paper,
                        model=model,
                        input_tokens=0,
                        output_tokens=0,
                        cache_write_5m_tokens=0,
                        cache_write_1h_tokens=0,
                        cache_read_tokens=0,
                    )
                )
                await session.commit()

    assert client.portal is not None
    call = client.portal.call
    call(called, "review", None)  # before the notebook was started
    notebook = _new(client, title="Related work")
    call(called, "question", paper_id)
    address = f"{API}/notebooks/{notebook['id']}/ai-use"
    # Until a paper is cited, what was asked about it is no part of the notebook.
    assert client.get(address).json()["papers"] == []
    _save(client, notebook, _document(paper_id))
    call(called, "question", paper_id, "n")
    call(called, "map", None)
    call(called, "notebook", None)
    used = client.get(address).json()
    assert [(u["task"], u["times"], u["models"]) for u in used["papers"]] == [
        ("question", 2, ["m", "n"])
    ]
    assert used["papers"][0]["first"] < used["papers"][0]["last"]
    assert [u["task"] for u in used["elsewhere"]] == ["map"]
    assert (used["questions"], used["first_question"]) == (0, None)
    client.post(f"{API}/notebooks/{notebook['id']}/chat/stream", json={"question": "Why?"})
    assert client.get(address).json()["questions"] == 1


def test_finds_the_same_matter_in_other_notebooks(client: TestClient, paper_id: str) -> None:
    def folder(name: str, parent: str | None = None) -> str:
        made = client.post(f"{API}/folders", json={"name": name, "parent_id": parent}).json()
        return str(made["id"])

    research = folder("Attention")
    inner, other = folder("Sparse", research), folder("Mosses")
    cited = _document(paper_id)
    listed = {
        "type": "bulletList",
        "content": [
            {"type": "listItem", "content": [_line("Mosses grow slowly.")]},
            {"type": "listItem", "content": [_line("Sparse attention drops far tokens.")]},
        ],
    }
    heading = {"type": "heading", "content": [{"type": "text", "text": "Sparse attention"}]}
    here = _new(client, title="Here", folder_id=research)
    _save(client, here, cited)
    near = _new(client, title="Near", folder_id=inner)
    _save(client, near, {"type": "doc", "content": [heading, *cited["content"], listed]})
    far = _new(client, title="Far", folder_id=other)
    _save(client, far, {"type": "doc", "content": [_line("Sparse attention again.")]})

    def find(text: str, **body: Any) -> list[dict[str, Any]]:
        answer = client.post(f"{API}/notebooks/{here['id']}/find", json={"text": text, **body})
        assert answer.status_code == 200, answer.text
        found: list[dict[str, Any]] = answer.json()
        return found

    found = find("sparse attention")
    # Of the same research, without this notebook itself and without bare headings.
    assert {part["notebook_title"] for part in found} == {"Near"}
    assert {part["at"] for part in found} == {1, 2, 3}
    # The sentence comes with its citation, and one item of a list without the others.
    assert cited["content"][0] in [node for part in found for node in part["content"]]
    assert all("Mosses" not in part["text"] for part in found)
    assert {part["notebook_title"] for part in find("sparse attention", everywhere=True)} == {
        "Near",
        "Far",
    }
    assert find("volcanoes") == [] and find("the of and") == []
    assert client.post(f"{API}/notebooks/gone/find", json={"text": "x"}).status_code == 404
    assert client.post(f"{API}/notebooks/{here['id']}/find", json={"text": " "}).status_code == 422


def test_search_notebooks_for_words(client: TestClient) -> None:
    research = client.post(f"{API}/folders", json={"name": "Attention"}).json()["id"]
    heading = {"type": "heading", "content": [{"type": "text", "text": "Sparse attention"}]}
    here = _new(client, title="Here", folder_id=research)
    _save(client, here, {"type": "doc", "content": [_line("Attention is costly.")]})
    near = _new(client, title="Near", folder_id=research)
    lines = [heading, _line("Mosses grow."), _line("With attention, tokens are weighed.")]
    _save(client, near, {"type": "doc", "content": lines})
    far = _new(client, title="Far")
    _save(client, far, {"type": "doc", "content": [_line("Attention again.")]})

    def search(q: str, **params: Any) -> list[dict[str, Any]]:
        answer = client.get(f"{API}/notebooks/{here['id']}/search", params={"q": q, **params})
        assert answer.status_code == 200, answer.text
        return list(answer.json())

    found = search("attention")
    # This one first, then those of the same research, each place with the word marked.
    assert [each["notebook_title"] for each in found] == ["Here", "Near"]
    assert [match["at"] for match in found[1]["matches"]] == [0, 2] and found[1]["total"] == 2
    marked = [part["text"] for part in found[1]["matches"][1]["parts"] if part["hit"]]
    assert marked == ["attention"]
    assert len(search("attention", everywhere=True)) == 3
    # Every word has to be there, and half a word is enough while typing goes on.
    assert search("attention mosses") == [] and search("  ") == []
    assert client.get(f"{API}/notebooks/gone/search", params={"q": "x"}).status_code == 404
