"""Copies of one paper: finding them, and merging them without losing the reader's work."""

from typing import Any

from fastapi.testclient import TestClient

from tests.conftest import PAPER_PAGES
from tests.pdf_factory import make_pdf

API = "/api/v1"
TITLE = PAPER_PAGES[0][0]


def _add(client: TestClient, pages: list[list[str]], **details: Any) -> str:
    response = client.post(
        f"{API}/papers/upload",
        files={"file": ("paper.pdf", make_pdf(pages), "application/pdf")},
        data={"allow_duplicate": "true"},
    )
    assert response.status_code == 201, response.text
    paper_id: str = response.json()["id"]
    if details:
        assert client.patch(f"{API}/papers/{paper_id}", json=details).status_code == 200
    return paper_id


def _groups(client: TestClient) -> list[list[str]]:
    return [
        [copy["paper"]["id"] for copy in group["copies"]]
        for group in client.get(f"{API}/duplicates").json()
    ]


def test_copies_are_grouped_with_the_most_used_first(client: TestClient, paper_id: str) -> None:
    assert _groups(client) == []
    used = _add(client, PAPER_PAGES, title=TITLE.upper())
    _add(client, [["Another Paper About Something Else", "Text."]])
    client.post(
        f"{API}/papers/{used}/margin-notes", json={"page_number": 1, "y": 0.2, "text": "Look here"}
    )
    assert _groups(client) == [[used, paper_id]]
    copy = client.get(f"{API}/duplicates").json()[0]["copies"][0]
    assert (copy["margin_notes"], copy["highlights"], copy["messages"]) == (1, 0, 0)


def test_the_same_title_is_not_enough(client: TestClient, paper_id: str) -> None:
    client.patch(f"{API}/papers/{paper_id}", json={"arxiv_id": "2601.00001", "year": 2026})
    other = _add(client, PAPER_PAGES, arxiv_id="1901.00001", year=2026)
    assert _groups(client) == []  # two arXiv papers that share a title
    client.patch(f"{API}/papers/{other}", json={"arxiv_id": "", "year": 2010})
    assert _groups(client) == []  # sixteen years apart
    # Without a year it could be either of them, so nothing is tied together.
    client.patch(f"{API}/papers/{other}", json={"year": None})
    assert len(_groups(client)) == 1


def test_merging_keeps_all_the_readers_work(client: TestClient, paper_id: str) -> None:
    # The kept copy is another version: page 1 is the same, page 2 has a page before it.
    new_page = ["A page this version adds about related work and nothing else."]
    kept = _add(client, [PAPER_PAGES[0], new_page, PAPER_PAGES[1]])
    client.patch(f"{API}/papers/{paper_id}", json={"summary": "My summary.", "doi": "10.1/a"})
    client.patch(f"{API}/papers/{kept}", json={"summary": "Kept summary."})
    rect = {"x": 0.1, "y": 0.4, "w": 0.3, "h": 0.02}
    quotes = [
        (1, "attention cost grows quadratically"),
        (2, "global tokens are essential for question answering accuracy"),
        (2, "words that only the old version has"),
    ]
    for page, quote in quotes:
        made = client.post(
            f"{API}/papers/{paper_id}/highlights",
            json={"page_number": page, "rects": [rect], "quote": quote, "note": "why?"},
        )
        assert made.status_code == 201, made.text
    client.post(
        f"{API}/papers/{paper_id}/margin-notes", json={"page_number": 2, "y": 0.5, "text": "Margin"}
    )
    client.post(f"{API}/papers/{paper_id}/chat", json={"question": "What is the method?"})
    client.put(f"{API}/papers/{paper_id}/memory", json={"notes": "I know calculus."})
    client.post(f"{API}/papers/{paper_id}/opened", json={"page": 2})
    client.patch(
        f"{API}/papers/{paper_id}",
        json={"reading_status": "read", "saved_note": "For related work"},
    )
    client.patch(f"{API}/papers/{kept}", json={"saved_note": "A baseline"})
    first_added = client.get(f"{API}/papers/{paper_id}").json()["created_at"]
    linking = _add(client, [["A Different Paper Entirely", "Text."]])
    client.patch(f"{API}/papers/{linking}", json={"summary": f"See [[paper:{paper_id}|this]]."})
    items = [{"paper_id": p, "reason": p} for p in (paper_id, linking, kept)]
    saved = client.post(f"{API}/reading-maps", json={"topic": "Map", "items": items}).json()

    merged = client.post(f"{API}/duplicates/merge", json={"keep_id": kept, "merge_ids": [paper_id]})
    assert merged.status_code == 200, merged.text
    paper = merged.json()
    assert paper["summary"] == "Kept summary.\n\nMy summary."
    assert paper["saved_note"] == "A baseline / For related work"
    assert paper["created_at"] == first_added
    assert (paper["reading_status"], paper["last_page"], paper["doi"]) == ("read", 2, "10.1/a")

    highlights = client.get(f"{API}/papers/{kept}/highlights").json()
    assert [(h["page_number"], len(h["rects"]), h["note"]) for h in highlights] == [
        (1, 1, "why?"),  # the same page: the mark stays exactly where it was
        (3, 0, "why?"),  # the words moved: the reader finds them on their new page
    ]
    notes = client.get(f"{API}/papers/{kept}/margin-notes").json()
    assert sorted(n["text"] for n in notes) == [
        "Margin",
        "“words that only the old version has”\n\nwhy?",
    ]
    assert len(client.get(f"{API}/papers/{kept}/chat").json()) == 2
    memory = client.get(f"{API}/papers/{kept}/memory").json()
    assert memory["notes"] == "I know calculus."
    assert "What is the method?" in memory["markdown"]

    assert client.get(f"{API}/papers/{paper_id}").status_code == 404
    papers = client.get(f"{API}/reading-maps/{saved['id']}").json()["papers"]
    assert [p["paper_id"] for p in papers] == [kept, linking]
    assert [b["source_paper_id"] for b in client.get(f"{API}/papers/{kept}/backlinks").json()] == [
        linking
    ]
    assert _groups(client) == []


def test_only_copies_of_one_paper_can_be_merged(client: TestClient, paper_id: str) -> None:
    other = _add(client, [["Another Paper About Something Else", "Text."]])
    for keep, gone in ((paper_id, [other]), (paper_id, [paper_id]), ("missing", [paper_id])):
        response = client.post(f"{API}/duplicates/merge", json={"keep_id": keep, "merge_ids": gone})
        assert response.status_code == 422
    assert client.get(f"{API}/papers/{other}").status_code == 200


def _folder(client: TestClient, name: str, parent: str | None = None) -> str:
    made = client.post(f"{API}/folders", json={"name": name, "parent_id": parent})
    folder_id: str = made.json()["id"]
    return folder_id


def test_a_paper_in_another_research_keeps_notes_of_its_own(
    client: TestClient, paper_id: str
) -> None:
    one, two = _folder(client, "One"), _folder(client, "Two")
    inner = _folder(client, "Inside two", two)
    url = f"{API}/papers/{paper_id}"
    client.patch(url, json={"folder_id": one, "summary": "Mine", "saved_note": "Why", "year": 2024})
    client.post(f"{url}/margin-notes", json={"page_number": 1, "y": 0.2, "text": "For one"})

    made = client.post(f"{url}/copies", json={"folder_id": inner})
    assert made.status_code == 201, made.text
    copy = made.json()
    assert copy["id"] != paper_id
    assert (copy["folder_id"], copy["year"], copy["page_count"]) == (inner, 2024, 2)
    assert (copy["summary"], copy["saved_note"], copy["reading_status"]) == ("", "", "not_started")
    other = f"{API}/papers/{copy['id']}"
    assert client.get(f"{other}/text").json()["pages"] == client.get(f"{url}/text").json()["pages"]
    assert "For one" not in client.get(f"{other}/export.md").text
    client.post(f"{other}/margin-notes", json={"page_number": 1, "y": 0.2, "text": "For two"})
    assert "For two" not in client.get(f"{url}/export.md").text

    # It is meant to be there twice, so nothing asks to merge it, and once in each is enough.
    assert _groups(client) == []
    again = client.post(f"{url}/copies", json={"folder_id": two})
    assert (again.status_code, again.json()["id"]) == (200, copy["id"])
    assert again.json()["already_in_library"]
    # Moved to where the first one is, it is a duplicate after all.
    client.patch(other, json={"folder_id": one})
    assert len(_groups(client)) == 1

    # Each has its own file.
    assert client.delete(url).status_code == 204
    assert client.get(f"{other}/pdf").status_code == 200


def test_adding_finds_the_copy_of_the_same_research(client: TestClient, paper_id: str) -> None:
    one, two = _folder(client, "One"), _folder(client, "Two")
    client.patch(f"{API}/papers/{paper_id}", json={"folder_id": one})
    copies = f"{API}/papers/{paper_id}/copies"
    copy = client.post(copies, json={"folder_id": two}).json()["id"]
    for folder, expected in ((one, paper_id), (two, copy)):
        added = client.post(
            f"{API}/papers/upload",
            files={"file": ("paper.pdf", make_pdf(PAPER_PAGES), "application/pdf")},
            data={"folder_id": folder},
        )
        assert (added.status_code, added.json()["id"]) == (200, expected)


def test_a_paper_of_another_workspace_is_added_to_this_one_too(
    client: TestClient, paper_id: str
) -> None:
    one, two = _folder(client, "One"), _folder(client, "Two")
    inner = _folder(client, "Inside two", two)
    url = f"{API}/papers/{paper_id}"

    def add(folder: str) -> tuple[int, dict[str, Any]]:
        added = client.post(
            f"{API}/papers/upload",
            files={"file": ("paper.pdf", make_pdf(PAPER_PAGES), "application/pdf")},
            data={"folder_id": folder},
        )
        return added.status_code, added.json()

    # What is in no folder is not anyone's yet: it can be moved here.
    assert add(inner)[1]["id"] == paper_id
    client.patch(url, json={"folder_id": one, "summary": "Mine"})
    status, copy = add(inner)
    assert (status, copy["already_in_library"], copy["folder_id"]) == (201, False, inner)
    assert copy["id"] != paper_id and copy["summary"] == ""
    assert client.get(url).json()["folder_id"] == one
    assert add(two) == (200, {**copy, "already_in_library": True})


def test_a_title_in_a_note_means_the_copy_of_its_own_research(
    client: TestClient, paper_id: str
) -> None:
    one, two = _folder(client, "One"), _folder(client, "Two")
    client.patch(f"{API}/papers/{paper_id}", json={"folder_id": one})
    copies = f"{API}/papers/{paper_id}/copies"
    copy = client.post(copies, json={"folder_id": two}).json()["id"]
    source = _add(client, [["Another Paper About Something Else", "Text."]], folder_id=two)
    client.patch(f"{API}/papers/{source}", json={"summary": f"See [[{TITLE}]]."})
    assert client.get(f"{API}/papers/{paper_id}/backlinks").json() == []
    links = client.get(f"{API}/papers/{copy}/backlinks").json()
    assert [link["source_paper_id"] for link in links] == [source]
