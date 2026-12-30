import asyncio
import json
from collections.abc import Iterator

import httpx
import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app
from app.providers.zotero import ZoteroClient, item_metadata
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
        attachment = {"contentType": "application/pdf", "linkMode": "imported_file"}
        return httpx.Response(200, json=[{"key": "FILE0001", "data": attachment}])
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

    again = zclient.post("/api/v1/import/zotero", json=body).json()
    assert again["imported"] == []
    assert {s["reason"] for s in again["skipped"]} >= {"already in your library"}
    assert json.dumps(again).count(KEY) == 0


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
