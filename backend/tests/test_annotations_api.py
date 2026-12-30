from fastapi.testclient import TestClient

RECT = {"x": 0.1, "y": 0.2, "w": 0.4, "h": 0.02}


def test_highlight_lifecycle(client: TestClient, paper_id: str) -> None:
    created = client.post(
        f"/api/v1/papers/{paper_id}/highlights",
        json={"page_number": 1, "rects": [RECT], "quote": "sparse attention pattern"},
    )
    assert created.status_code == 201
    highlight = created.json()
    assert highlight["note"] == "" and highlight["color"] == "yellow"

    updated = client.patch(
        f"/api/v1/highlights/{highlight['id']}", json={"note": "**Main idea**", "color": "green"}
    ).json()
    assert updated["note"] == "**Main idea**" and updated["color"] == "green"
    assert len(client.get(f"/api/v1/papers/{paper_id}/highlights").json()) == 1

    assert client.delete(f"/api/v1/highlights/{highlight['id']}").status_code == 204
    assert client.get(f"/api/v1/papers/{paper_id}/highlights").json() == []


def test_highlight_validation(client: TestClient, paper_id: str) -> None:
    past_end = client.post(
        f"/api/v1/papers/{paper_id}/highlights",
        json={"page_number": 9, "rects": [RECT], "quote": "x"},
    )
    assert past_end.status_code == 422
    bad_rect = client.post(
        f"/api/v1/papers/{paper_id}/highlights",
        json={"page_number": 1, "rects": [{**RECT, "x": 1.5}], "quote": "x"},
    )
    assert bad_rect.status_code == 422


def test_margin_notes_sorted_by_position(client: TestClient, paper_id: str) -> None:
    for page, y, text in [(2, 0.1, "third"), (1, 0.8, "second"), (1, 0.2, "first")]:
        response = client.post(
            f"/api/v1/papers/{paper_id}/margin-notes",
            json={"page_number": page, "y": y, "text": text},
        )
        assert response.status_code == 201
    notes = client.get(f"/api/v1/papers/{paper_id}/margin-notes").json()
    assert [n["text"] for n in notes] == ["first", "second", "third"]

    moved = client.patch(f"/api/v1/margin-notes/{notes[0]['id']}", json={"y": 0.9}).json()
    assert moved["y"] == 0.9
    assert client.delete(f"/api/v1/margin-notes/{notes[0]['id']}").status_code == 204


def test_backlinks_find_notes_that_link_to_a_paper(client: TestClient, paper_id: str) -> None:
    other = client.post(
        "/api/v1/papers/import", json={"link": "2608.00001", "allow_duplicate": True}
    ).json()
    client.patch(f"/api/v1/papers/{other['id']}", json={"title": "Follow-up Study"})
    client.post(
        f"/api/v1/papers/{other['id']}/margin-notes",
        json={
            "page_number": 1,
            "y": 0.5,
            "text": "Contrast with [[sparse attention for long documents]]",
        },
    )
    client.post(
        f"/api/v1/papers/{other['id']}/highlights",
        json={
            "page_number": 1,
            "rects": [RECT],
            "quote": "local windows",
            "note": f"Same trick as [[paper:{paper_id}|the sparse paper]]",
        },
    )
    client.patch(f"/api/v1/papers/{other['id']}", json={"summary": "Unrelated [[Nothing]]"})

    links = client.get(f"/api/v1/papers/{paper_id}/backlinks").json()
    assert sorted(link["kind"] for link in links) == ["highlight", "margin_note"]
    assert all(link["source_paper_title"] == "Follow-up Study" for link in links)
    assert any("Contrast with" in link["excerpt"] for link in links)


def test_a_null_character_does_not_lose_a_note(client: TestClient, paper_id: str) -> None:
    # Text copied out of a PDF can have one, and PostgreSQL refuses it.
    note = {"page_number": 1, "y": 0.5, "text": "before\x00 after"}
    saved = client.post(f"/api/v1/papers/{paper_id}/margin-notes", json=note)
    assert saved.status_code == 201
    assert saved.json()["text"] == "before after"
