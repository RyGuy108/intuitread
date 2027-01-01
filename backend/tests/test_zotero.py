import asyncio
import json
from collections.abc import Iterator

import httpx
import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app
from app.providers.zotero import ZoteroClient, item_metadata
from app.services.zotero_notes import PageBox, note_text, position
from tests.conftest import PAPER_PAGES, FakeImporter, _create_schema
from tests.pdf_factory import make_pdf

KEY = "secretkey123"
ITEMS = [
    {  # PDF stored in Zotero
        "key": "AAAA1111",
        "data": {
            "itemType": "journalArticle",
            "title": "Stored PDF Paper",
            "creators": [{"creatorType": "author", "firstName": "Ada", "lastName": "Lovelace"}],
            "date": "March 2021",
            "publicationTitle": "Journal of Tests",
            "DOI": "10.1000/stored",
        },
    },
    {  # no PDF, but an arXiv ID to fall back on
        "key": "BBBB2222",
        "data": {
            "itemType": "preprint",
            "title": "Preprint Without File",
            "creators": [{"creatorType": "author", "name": "Grace Hopper"}],
            "archiveID": "arXiv:2608.00001",
        },
    },
    {  # nothing to download
        "key": "CCCC3333",
        "data": {"itemType": "book", "title": "A Book With No Identifiers", "creators": []},
    },
    {"key": "DDDD4444", "data": {"itemType": "note", "title": "", "note": "hi"}},
]


def annotation(key: str, kind: str, page: int, **fields: str) -> dict[str, object]:
    place = {"pageIndex": page, "rects": [[72, 700, 372, 712]]}
    data = {"itemType": "annotation", "annotationType": kind, "annotationColor": "#5fb236"}
    data |= {"annotationPosition": json.dumps(place), "annotationSortIndex": f"0000{page}|{key}"}
    return {"key": key, "data": data | {f"annotation{k}": v for k, v in fields.items()}}


QUOTE = "We find that global tokens are essential for question answering accuracy."
ANNOTATIONS = [
    annotation("HIGH0001", "highlight", 1, Text=QUOTE, Comment="Only on <i>QA</i>?"),
    annotation("STIC0001", "note", 0, Comment="Read the appendix"),
    annotation("AREA0001", "image", 0),
]


def zotero_handler(request: httpx.Request) -> httpx.Response:
    if request.url.host == "storage.example":
        # Where Zotero keeps files is not Zotero, and has no business with the reader's key.
        leaked = "Zotero-API-Key" in request.headers
        return httpx.Response(400 if leaked else 200, content=make_pdf(PAPER_PAGES))
    if request.headers.get("Zotero-API-Key") != KEY:
        return httpx.Response(403, text="Forbidden")
    path = request.url.path
    if path == "/users/42/collections":
        rows = [{"key": "COLL0001", "data": {"name": "Reading group"}, "meta": {"numItems": 3}}]
        return httpx.Response(200, json=rows)
    if path in ("/users/42/items/top", "/users/42/collections/COLL0001/items/top"):
        return httpx.Response(200, json=ITEMS)
    if path == "/users/42/items/AAAA1111/children":
        attachment = {
            "itemType": "attachment",
            "contentType": "application/pdf",
            "linkMode": "imported_file",
        }
        note = {"itemType": "note", "note": "<p>Compare with <strong>Longformer</strong></p>"}
        rows = [{"key": "FILE0001", "data": attachment}, {"key": "NOTE0001", "data": note}]
        return httpx.Response(200, json=rows)
    if path == "/users/42/items/FILE0001/children":
        start = int(request.url.params["start"])
        return httpx.Response(200, json=ANNOTATIONS[start : start + 100])
    if path.endswith("/children"):
        return httpx.Response(200, json=[])
    if path == "/users/42/items/FILE0001/file":
        return httpx.Response(302, headers={"location": "https://storage.example/f.pdf"})
    return httpx.Response(404)


@pytest.fixture
def zclient(settings: Settings, importer: FakeImporter) -> Iterator[TestClient]:
    asyncio.run(_create_schema(settings.database_url))
    http = httpx.AsyncClient(
        base_url="https://api.zotero.test", transport=httpx.MockTransport(zotero_handler)
    )
    zotero = ZoteroClient(http, max_bytes=settings.max_pdf_bytes)
    app = create_app(settings, importer=importer, zotero=zotero)  # type: ignore[arg-type]
    with TestClient(app) as test_client:
        yield test_client


def test_metadata_mapping() -> None:
    meta = item_metadata(ITEMS[0]["data"])  # type: ignore[arg-type]
    assert meta.authors == ("Ada Lovelace",)
    assert (meta.year, meta.venue, meta.doi) == (2021, "Journal of Tests", "10.1000/stored")
    assert item_metadata(ITEMS[1]["data"]).arxiv_id == "2608.00001"  # type: ignore[arg-type]


def test_lists_collections(zclient: TestClient) -> None:
    response = zclient.post(
        "/api/v1/import/zotero/collections", json={"user_id": "42", "api_key": KEY}
    )
    assert response.status_code == 200
    assert response.json() == [{"key": "COLL0001", "name": "Reading group", "item_count": 3}]


def test_bad_key_is_401(zclient: TestClient) -> None:
    response = zclient.post(
        "/api/v1/import/zotero/collections", json={"user_id": "42", "api_key": "wrongkey99"}
    )
    assert response.status_code == 401
    assert "zotero.org/settings/keys" in response.json()["detail"]


def test_imports_into_collection_folder(zclient: TestClient, importer: FakeImporter) -> None:
    body = {
        "user_id": "42",
        "api_key": KEY,
        "collection_key": "COLL0001",
        "collection_name": "Reading group",
    }
    response = zclient.post("/api/v1/import/zotero", json=body)
    assert response.status_code == 200, response.text
    result = response.json()
    titles = sorted(p["title"] for p in result["imported"])
    assert titles == ["Preprint Without File", "Stored PDF Paper"]
    assert importer.links == ["arXiv:2608.00001"]
    assert result["skipped"] == [
        {"title": "A Book With No Identifiers", "reason": "no PDF in Zotero and no DOI or arXiv ID"}
    ]
    folders = zclient.get("/api/v1/folders").json()
    assert [f["name"] for f in folders] == ["Reading group"]
    assert all(p["folder_id"] == result["folder_id"] for p in result["imported"])

    assert (result["notes"], result["left_out"], result["notes_failed"]) == (3, 1, [])

    again = zclient.post("/api/v1/import/zotero", json=body).json()
    assert (again["notes"], again["noted_before"]) == (0, 0)
    assert again["imported"] == []
    assert {s["reason"] for s in again["skipped"]} >= {"already in your library"}
    assert json.dumps(again).count(KEY) == 0


def test_imports_into_a_workspace_apart_from_the_others(zclient: TestClient) -> None:
    one, two = (
        zclient.post("/api/v1/folders", json={"name": name}).json()["id"] for name in ("One", "Two")
    )
    body = {"user_id": "42", "api_key": KEY, "collection_name": "Reading group"}
    for parent in (one, two):
        result = zclient.post("/api/v1/import/zotero", json={**body, "parent_id": parent}).json()
        assert len(result["imported"]) == 2
        folders = {f["id"]: f for f in zclient.get("/api/v1/folders").json()}
        assert folders[result["folder_id"]]["parent_id"] == parent
        again = zclient.post("/api/v1/import/zotero", json={**body, "parent_id": parent}).json()
        assert (again["folder_id"], again["imported"]) == (result["folder_id"], [])
    missing = zclient.post("/api/v1/import/zotero", json={**body, "parent_id": "none"})
    assert missing.status_code == 404


def test_network_failure_is_502(settings: Settings) -> None:
    asyncio.run(_create_schema(settings.database_url))

    def refuse(_: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    http = httpx.AsyncClient(
        base_url="https://api.zotero.test", transport=httpx.MockTransport(refuse)
    )
    app = create_app(settings, zotero=ZoteroClient(http, max_bytes=1000))
    with TestClient(app) as test_client:
        response = test_client.post(
            "/api/v1/import/zotero/collections", json={"user_id": "42", "api_key": KEY}
        )
    assert response.status_code == 502
    assert "couldn't reach Zotero" in response.json()["detail"]


def imported(client: TestClient) -> str:
    result = client.post("/api/v1/import/zotero", json={"user_id": "42", "api_key": KEY}).json()
    return next(str(p["id"]) for p in result["imported"] if p["title"] == "Stored PDF Paper")


def test_highlights_and_notes_come_along(zclient: TestClient) -> None:
    paper = imported(zclient)
    [mark] = zclient.get(f"/api/v1/papers/{paper}/highlights").json()
    assert (mark["page_number"], mark["quote"], mark["color"]) == (2, QUOTE, "green")
    assert mark["note"] == "Only on QA?"
    [rect] = mark["rects"]
    assert rect == pytest.approx({"x": 72 / 612, "y": 80 / 792, "w": 300 / 612, "h": 12 / 792})
    notes = zclient.get(f"/api/v1/papers/{paper}/margin-notes").json()
    assert {(n["page_number"], n["text"]) for n in notes} == {
        (1, "Read the appendix"),
        (1, "Compare with **Longformer**"),
    }


def test_a_paper_here_before_gets_its_highlights(zclient: TestClient) -> None:
    """Its PDF may be another copy, so the highlight is found by its words."""
    pages = [["A cover page"], *PAPER_PAGES]
    files = {"file": ("mine.pdf", make_pdf(pages, title="Stored PDF Paper"), "application/pdf")}
    paper = zclient.post("/api/v1/papers/upload", files=files).json()["id"]
    zclient.patch(f"/api/v1/papers/{paper}/details", json={"doi": "10.1000/stored"})
    body = {"user_id": "42", "api_key": KEY}
    result = zclient.post("/api/v1/import/zotero", json=body).json()
    assert "Stored PDF Paper" in [s["title"] for s in result["skipped"]]
    assert (result["notes"], result["noted_before"]) == (3, 1)
    [mark] = zclient.get(f"/api/v1/papers/{paper}/highlights").json()
    assert (mark["page_number"], mark["rects"], mark["quote"]) == (3, [], QUOTE)


@pytest.mark.parametrize(
    ("turn", "expected"),
    [(0, (0.1, 0.8)), (90, (0.1, 0.1)), (180, (0.8, 0.1)), (270, (0.8, 0.8))],
)
def test_places_on_turned_pages(turn: int, expected: tuple[float, float]) -> None:
    """A mark near the bottom left corner of the unturned page, on a page with a shifted origin."""
    box = PageBox(50, 50, 150, 150, turn=turn)
    rect = box.fraction([60, 60, 70, 70])
    assert rect is not None
    assert (rect["x"], rect["y"]) == pytest.approx(expected)
    assert box.fraction([0, 0, 10, 10]) is None


def test_unreadable_places_and_notes() -> None:
    assert position("") == position("[]") == position('{"rects": []}') == (-1, [])
    listed = "<h2>Why</h2><ul><li>one</li><li>two <em>x</em></li></ul><p>End &amp; done</p>"
    assert note_text(listed) == "## Why\n\n- one\n- two *x*\n\nEnd & done"
    made = '<h1>Annotations<br/>(1/2/2026)</h1><p><span data-annotation="%7B">x</span></p>'
    assert note_text(made) == ""
