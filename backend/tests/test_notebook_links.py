"""Links from one notebook to another, and to a heading in it."""

from typing import Any

from fastapi.testclient import TestClient

from app.services.notebooks import links_to, plain_text

API = "/api/v1"


def _text(words: str) -> dict[str, Any]:
    return {"type": "text", "text": words}


def _link(to: str, title: str, heading: str | None = None, **attrs: Any) -> dict[str, Any]:
    named = {"notebookId": to, "title": title, "heading": heading, **attrs}
    return {"type": "notebookLink", "attrs": named}


def _line(*inside: dict[str, Any]) -> dict[str, Any]:
    return {"type": "paragraph", "content": list(inside)}


def _heading(words: str, anchor: str | None = None) -> dict[str, Any]:
    attrs = {"level": 2, "anchor": anchor}
    return {"type": "heading", "attrs": attrs, "content": [_text(words)]}


def _doc(*blocks: dict[str, Any]) -> dict[str, Any]:
    return {"type": "doc", "content": list(blocks)}


def _make(client: TestClient, title: str, *blocks: dict[str, Any]) -> str:
    made = str(client.post(f"{API}/notebooks", json={"title": title}).json()["id"])
    _save(client, made, _doc(*blocks))
    return made


def _save(client: TestClient, notebook: str, doc: dict[str, Any], **more: Any) -> dict[str, Any]:
    revision = client.get(f"{API}/notebooks/{notebook}").json()["revision"]
    body = {"content": doc, "revision": revision, **more}
    saved = client.put(f"{API}/notebooks/{notebook}/content", json=body)
    assert saved.status_code == 200, saved.text
    return dict(saved.json())


def _linked_from(client: TestClient, notebook: str) -> list[dict[str, Any]]:
    answer = client.get(f"{API}/notebooks/{notebook}/linked-from")
    assert answer.status_code == 200
    return list(answer.json())


def test_the_sentences_that_link_to_a_notebook() -> None:
    doc = _doc(
        _line(_link("other", "Other")),
        _line(_text("It holds. See "), _link("n1", "Methods", "Sampling"), _text(". Then go on.")),
        {"type": "blockquote", "content": [_line(_link("n1", ""))]},
    )
    assert [(each.at, each.block, each.sentence) for each in links_to(doc, "n1")] == [
        (1, 1, "See Methods › Sampling."),
        (2, 2, "Untitled notebook"),
    ]
    assert plain_text(doc).startswith("Other It holds. See Methods › Sampling. Then")


def test_footnotes_and_references_are_read_with_the_writing(client: TestClient) -> None:
    note = {"type": "footnote", "attrs": {"text": "But see Lee"}}
    ref = {"type": "ownRef", "attrs": {"to": "f1", "kind": "Figure", "label": "Figure 1"}}
    doc = _doc(_line(_text("As "), ref, _text(" shows"), note, _text(".")))
    assert plain_text(doc) == "As Figure 1 shows (But see Lee) ."
    made = _make(client, "Draft", *doc["content"])
    assert client.get(f"{API}/notebooks/{made}").json()["numbered"] is False
    changed = client.patch(f"{API}/notebooks/{made}", json={"numbered": True}).json()
    assert changed["numbered"] is True
    assert client.post(f"{API}/notebooks/{made}/duplicate").json()["numbered"] is True


def test_linked_from_follows_renames_and_the_trash(client: TestClient) -> None:
    target = _make(client, "Methods", _heading("Sampling", "h1"), _line(_text("Ten people.")))
    assert _linked_from(client, target) == []
    source = _make(client, "Chapter", _line(_text("As in "), _link(target, "Methods")))
    itself = _doc(_heading("Sampling", "h1"), _line(_link(target, "Methods", "Sampling")))
    _save(client, target, itself)

    client.patch(f"{API}/notebooks/{source}", json={"title": "Chapter 2"})
    (found,) = _linked_from(client, target)
    assert (found["notebook_id"], found["notebook_title"]) == (source, "Chapter 2")
    assert found["sentence"] == "As in Methods"

    # One in the trash links to nothing until it is back.
    client.delete(f"{API}/notebooks/{source}")
    assert _linked_from(client, target) == []
    client.post(f"{API}/notebook-trash/{source}/recover")
    assert len(_linked_from(client, target)) == 1


def test_places_say_what_is_in_the_trash(client: TestClient) -> None:
    kept = _make(client, "Methods", _heading("Sampling", "h1"), _heading(""))
    gone = _make(client, "Old ideas")
    client.delete(f"{API}/notebooks/{gone}")
    places = {each["notebook_id"]: each for each in client.get(f"{API}/notebook-places").json()}
    assert places[kept]["headings"] == [
        {"text": "Sampling", "level": 2, "anchor": "h1"},
        {"text": "", "level": 2, "anchor": None},
    ]
    assert (places[kept]["deleted"], places[gone]["deleted"]) == (False, True)
    client.delete(f"{API}/notebook-trash/{gone}")
    assert gone not in {each["notebook_id"] for each in client.get(f"{API}/notebook-places").json()}


def test_naming_a_heading_is_not_writing(client: TestClient) -> None:
    notebook = _make(client, "Methods", _heading("Sampling"))
    before = client.get(f"{API}/notebooks/{notebook}").json()
    saved = _save(client, notebook, _doc(_heading("Sampling", "h1")), unwritten=True)
    assert saved["updated_at"] == before["updated_at"]
    assert saved["revision"] == before["revision"] + 1
    # Words that changed are writing, whatever the request says.
    saved = _save(client, notebook, _doc(_heading("Samples", "h1")), unwritten=True)
    assert saved["updated_at"] > before["updated_at"]


def test_a_copy_links_to_its_own_headings(client: TestClient) -> None:
    other = _make(client, "Other")
    original = _make(client, "Methods")
    links = _line(_link(original, "Methods", "Sampling", headingId="h1"), _link(other, "Other"))
    _save(client, original, _doc(_heading("Sampling", "h1"), links))
    copy = client.post(f"{API}/notebooks/{original}/duplicate").json()["id"]

    def led_to(notebook: str) -> list[str]:
        content = client.get(f"{API}/notebooks/{notebook}").json()["content"]
        return [link["attrs"]["notebookId"] for link in content["content"][1]["content"]]

    assert led_to(copy) == [copy, other]
    assert led_to(original) == [original, other]
