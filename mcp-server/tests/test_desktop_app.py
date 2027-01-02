"""Finding the desktop app, which says in a file how to reach it."""

import json
from pathlib import Path

import httpx
import pytest

from intuitread_mcp.api import ApiError, Config, IntuitReadApi

pytestmark = pytest.mark.anyio


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


async def test_follows_the_app_when_it_is_opened_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    file = tmp_path / "connection.json"
    monkeypatch.setenv("INTUITREAD_CONNECTION", str(file))
    asked: list[tuple[str, str]] = []

    def handle(request: httpx.Request) -> httpx.Response:
        asked.append((str(request.url), request.headers["x-intuitread-app"]))
        return httpx.Response(200, json=[])

    api = IntuitReadApi(Config.from_env(), transport=httpx.MockTransport(handle))
    with pytest.raises(ApiError, match="is not open"):
        await api.get("/papers")
    for port, token in ((5001, "first"), (5002, "second")):
        file.write_text(json.dumps({"url": f"http://127.0.0.1:{port}", "token": token}))
        await api.get("/papers")
    assert asked == [
        ("http://127.0.0.1:5001/api/v1/papers", "first"),
        ("http://127.0.0.1:5002/api/v1/papers", "second"),
    ]
    assert api.reader_url("p1") == "http://127.0.0.1:5002/papers/p1"
    links = {"url": "http://127.0.0.1:5002", "token": "t", "links": "https://intuitread.com/open#"}
    file.write_text(json.dumps(links))
    assert api.reader_url("p1") == "https://intuitread.com/open#/papers/p1"
    await api.aclose()


async def test_says_so_when_the_app_was_closed(tmp_path: Path) -> None:
    file = tmp_path / "connection.json"
    file.write_text(json.dumps({"url": "http://127.0.0.1:5001", "token": "t"}))

    def handle(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    api = IntuitReadApi(Config(connection_file=file), transport=httpx.MockTransport(handle))
    with pytest.raises(ApiError, match="Ask the user to open the IntuitRead app"):
        await api.get("/papers")
    await api.aclose()
