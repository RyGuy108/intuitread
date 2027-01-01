"""The reader's own pictures in their notebooks."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api.routes import notebook_images
from app.services import storage_room
from app.services.notebooks import written
from app.services.pictures import picture_kind

API = "/api/v1"
PNG = b"\x89PNG\r\n\x1a\n and the rest of it"


def _add(client: TestClient, data: bytes = PNG) -> str:
    response = client.post(f"{API}/notebook-images", files={"file": ("a.png", data, "image/png")})
    assert response.status_code == 201, response.text
    image_id: str = response.json()["id"]
    return image_id


def _notebook(client: TestClient, *images: str) -> str:
    notebook_id: str = client.post(f"{API}/notebooks", json={}).json()["id"]
    content = {
        "type": "doc",
        "content": [{"type": "image", "attrs": {"imageId": i}} for i in images],
    }
    saved = client.put(
        f"{API}/notebooks/{notebook_id}/content", json={"content": content, "revision": 0}
    )
    assert saved.status_code == 200, saved.text
    return notebook_id


def _delete_for_good(client: TestClient, notebook_id: str) -> None:
    client.delete(f"{API}/notebooks/{notebook_id}")
    assert client.delete(f"{API}/notebook-trash/{notebook_id}").status_code == 204


def _shown(client: TestClient, image_id: str) -> bool:
    return client.get(f"{API}/notebook-images/{image_id}").status_code == 200


def test_a_picture_comes_back_as_it_was(client: TestClient) -> None:
    response = client.get(f"{API}/notebook-images/{_add(client)}")
    assert response.content == PNG
    assert response.headers["content-type"] == "image/png"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert not _shown(client, "0" * 32)


@pytest.mark.parametrize(
    ("data", "kind"),
    [
        (PNG, "png"),
        (b"\xff\xd8\xff\xe0", "jpg"),
        (b"GIF89a", "gif"),
        (b"RIFF\x00\x00\x00\x00WEBPVP8 ", "webp"),
        (b"RIFF\x00\x00\x00\x00WAVE", None),
        (b"<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>", None),
        (b"", None),
    ],
)
def test_a_picture_is_known_by_its_contents(data: bytes, kind: str | None) -> None:
    assert picture_kind(data) == kind


def test_only_pictures_of_a_fair_size_are_taken(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    page = {"file": ("a.png", b"<html><script>", "image/png")}
    assert client.post(f"{API}/notebook-images", files=page).status_code == 422
    monkeypatch.setattr(notebook_images, "MAX_PICTURE", 10)
    big = client.post(f"{API}/notebook-images", files={"file": ("a.png", PNG, "image/png")})
    assert big.status_code == 413
    assert "10 MB" in big.json()["detail"]


def test_pictures_count_toward_the_space_of_a_person(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(storage_room, "KEPT_FREE", 0)
    storage = client.app.state.storage  # type: ignore[attr-defined]
    monkeypatch.setattr(storage, "per_person", len(PNG) + 5)
    _add(client)
    full = client.post(f"{API}/notebook-images", files={"file": ("a.png", PNG, "image/png")})
    assert full.status_code == 413
    assert "this picture doesn’t fit" in full.json()["detail"]


def test_a_picture_goes_with_the_last_notebook_that_shows_it(client: TestClient) -> None:
    shared, own, unplaced = _add(client), _add(client), _add(client)
    first, second = _notebook(client, shared, own), _notebook(client, shared)
    root: Path = client.app.state.storage.root  # type: ignore[attr-defined]
    _delete_for_good(client, first)
    assert [_shown(client, i) for i in (shared, own, unplaced)] == [True, False, True]
    _delete_for_good(client, second)
    # What was only just added may be on its way into a notebook.
    assert [_shown(client, i) for i in (shared, unplaced)] == [False, True]
    assert len(list(root.glob("*.png"))) == 1


def test_an_ai_reads_the_captions() -> None:
    cell = {"type": "tableCell", "content": [{"type": "paragraph"}]}
    document = {
        "type": "doc",
        "content": [
            {"type": "image", "attrs": {"imageId": "a", "caption": "My setup"}},
            {
                "type": "table",
                "attrs": {"caption": "Scores"},
                "content": [{"type": "tableRow", "content": [cell]}],
            },
        ],
    }
    assert written(document, {}) == ["(the writer's own picture: My setup)", "(table: Scores)"]
