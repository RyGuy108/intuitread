"""The reader's own recordings and files, beside their pictures."""

import pytest
from fastapi.testclient import TestClient

from app.services.media import kind_of, name_of

API = "/api/v1"
PNG = b"\x89PNG\r\n\x1a\n and the rest of it"
MP4 = b"\x00\x00\x00\x18ftypmp42" + bytes(range(256)) * 40
DOCX = b"PK\x03\x04 and the rest"


def _add(client: TestClient, name: str, data: bytes, **form: str) -> dict[str, object]:
    response = client.post(f"{API}/media", files={"file": (name, data)}, data=form)
    assert response.status_code == 201, response.text
    kept: dict[str, object] = response.json()
    return kept


@pytest.mark.parametrize(
    ("name", "beginning", "kind"),
    [
        ("plot", PNG, ("picture", "png")),
        ("a.MP4", MP4, ("video", "mp4")),
        ("a.webm", b"\x1a\x45\xdf\xa3", ("video", "webm")),
        ("a.mp3", b"ID3\x04", ("audio", "mp3")),
        ("a.mp3", b"\xff\xfb\x90", ("audio", "mp3")),
        ("a.wav", b"RIFF\x00\x00\x00\x00WAVE", ("audio", "wav")),
        ("talk.pptx", DOCX, ("document", "pptx")),
        ("old.xls", b"\xd0\xcf\x11\xe0", ("document", "xls")),
        ("data.csv", b"a,b\n1,2", ("document", "csv")),
        ("data.csv", b"a\0b", None),
        ("talk.pptx", b"<html>", None),
        ("a.mp4", b"<html><script>", None),
        ("page.html", b"<html>", None),
        ("drawing.svg", b"<svg>", None),
        ("paper.pdf", b"%PDF-1.7", None),
        ("run.exe", b"MZ", None),
        ("a.mp3", b"", None),
    ],
)
def test_the_name_and_the_beginning_agree(
    name: str, beginning: bytes, kind: tuple[str, str] | None
) -> None:
    assert kind_of(name, beginning) == kind


def test_a_name_has_no_folders_and_nothing_hidden() -> None:
    assert name_of("C:\\Users\\me\\my\x00 talk.pptx") == "my talk.pptx"
    assert name_of("../../etc/plot.png") == "plot.png"
    assert name_of(None) == ""


def test_a_file_is_kept_in_its_folder(client: TestClient) -> None:
    folder = client.post(f"{API}/folders", json={"name": "Thesis"}).json()["id"]
    film = _add(client, "Experiment 1.mp4", MP4, folder_id=folder)
    figure = _add(client, "plot.png", PNG)
    assert (film["kind"], film["name"], film["size"]) == ("video", "Experiment 1.mp4", len(MP4))
    assert film["folder_id"] == folder
    listed = {each["id"] for each in client.get(f"{API}/media").json()}
    assert listed == {film["id"], figure["id"]}
    # Only the picture can stand in a notebook.
    assert client.get(f"{API}/notebook-images/{figure['id']}").status_code == 200
    assert client.get(f"{API}/notebook-images/{film['id']}").status_code == 404

    missing = client.post(
        f"{API}/media", files={"file": ("plot.png", PNG)}, data={"folder_id": "0" * 32}
    )
    assert missing.status_code == 404


def test_a_film_is_sent_in_parts_and_a_document_to_be_saved(client: TestClient) -> None:
    film = _add(client, "Experiment 1.mp4", MP4)
    address = f"{API}/media/{film['id']}/file"
    part = client.get(address, headers={"Range": "bytes=4-7"})
    assert (part.status_code, part.content) == (206, b"ftyp")
    assert part.headers["content-type"] == "video/mp4"
    assert part.headers["content-disposition"].startswith("inline")
    saved = client.get(address, params={"download": True})
    assert saved.content == MP4
    assert saved.headers["content-disposition"].startswith("attachment")

    words = _add(client, "notes.md", b"<script>alert(1)</script>")
    answer = client.get(f"{API}/media/{words['id']}/file")
    assert answer.headers["content-type"] == "application/octet-stream"
    assert answer.headers["content-disposition"].startswith("attachment")
    assert answer.headers["x-content-type-options"] == "nosniff"


def test_a_deleted_file_is_gone(client: TestClient) -> None:
    kept = _add(client, "talk.pptx", DOCX)
    assert client.delete(f"{API}/media/{kept['id']}").status_code == 204
    assert client.get(f"{API}/media").json() == []
    assert client.get(f"{API}/media/{kept['id']}/file").status_code == 404


def test_what_is_too_large_is_refused(client: TestClient) -> None:
    settings = client.app.state.settings  # type: ignore[attr-defined]
    settings.max_media_bytes = 1024**2
    answer = client.post(f"{API}/media", files={"file": ("a.mp4", MP4 + b"0" * 1024**2)})
    assert answer.status_code == 413
    assert "1 MB" in answer.json()["detail"]
