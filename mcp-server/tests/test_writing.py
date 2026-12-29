"""The tools that hand work to IntuitRead: what they send, and what they give back."""

import json
from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
from mcp import Client
from test_server import FakeIntuitRead, call

from intuitread_mcp.api import Config, IntuitReadApi
from intuitread_mcp.server import create_server


class FakeWithWriting(FakeIntuitRead):
    def __init__(self) -> None:
        super().__init__()
        self.sent: list[tuple[str, Any]] = []
        self.answers: dict[str, Any] = {}
        self.missing = False

    def handle(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path.removeprefix("/api/v1")
        if self.missing:
            return httpx.Response(404, json={"detail": "Not Found"})
        if path == "/reading-maps" and request.method == "POST":
            body = json.loads(request.content)
            self.sent.append((path, body))
            papers = [
                {**i, "title": i["paper_id"], "year": 2026, "reading_status": "not_started"}
                for i in body["items"]
            ]
            return httpx.Response(201, json={"id": "m1", "topic": body["topic"], "papers": papers})
        if path in self.answers:
            if request.content:
                self.sent.append((path, json.loads(request.content)))
            return httpx.Response(200, json=self.answers[path])
        return super().handle(request)


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture
def fake() -> FakeWithWriting:
    return FakeWithWriting()


@pytest.fixture
async def client(fake: FakeWithWriting) -> AsyncIterator[Client]:
    api = IntuitReadApi(Config(), transport=httpx.MockTransport(fake.handle))
    async with Client(create_server(api)) as connected:
        yield connected
    await api.aclose()


WORK = {
    "review_id": "r1",
    "question": "Q?",
    "criteria": ["c"],
    "status": "running",
    "next_step": "follow_citations",
    "rated": 1,
    "total": 1,
    "to_rate": [],
    "to_group": [],
    "quotes_not_found": [],
}


@pytest.mark.anyio
async def test_review_steps_say_what_comes_next(client: Client, fake: FakeWithWriting) -> None:
    fake.answers["/own-assistant/reviews/r1/ratings"] = WORK
    rating = {"number": 1, "score": 9, "reason": "On point.", "quote": "A sentence."}
    out = await call(client, "rate_review_papers", review_id="r1", ratings=[rating])
    assert fake.sent == [("/own-assistant/reviews/r1/ratings", {"ratings": [rating]})]
    assert out["next_step"] == "follow_citations"
    assert out["review_url"] == "http://localhost:3000/?review=r1"
    assert "to_rate" not in out


@pytest.mark.anyio
async def test_reading_map_adds_papers_first(client: Client, fake: FakeWithWriting) -> None:
    out = await call(
        client,
        "create_reading_map",
        topic="Sparse attention",
        papers=[
            {"paper_id": "p1", "reason": "Start here."},
            {"link": "10.1000/missing", "reason": "No PDF."},
            {"link": "2701.00002", "reason": "Then this."},
        ],
    )
    assert [p["paper_id"] for p in out["papers"]] == ["p1", "p2"]
    assert out["url"] == "http://localhost:3000/?map=m1"
    assert "no open-access PDF" in out["not_added"][0]["problem"]
    # Only the new paper goes into the map's folder.
    assert [f["name"] for f in fake.folders] == ["Sparse attention"]
    assert [p["folder_id"] for p in fake.papers] == [None, "f1"]


@pytest.mark.anyio
async def test_a_map_with_no_papers_leaves_nothing(client: Client, fake: FakeWithWriting) -> None:
    papers = [{"link": "10.1000/missing", "reason": "No PDF."}]
    failed = await client.call_tool("create_reading_map", {"topic": "T", "papers": papers})
    assert failed.is_error and fake.folders == [] and fake.sent == []


@pytest.mark.anyio
async def test_guide_uses_the_apps_levels(client: Client, fake: FakeWithWriting) -> None:
    fake.answers["/own-assistant/papers/p1/guide"] = {
        "papers": [{"title": "Attention Is All You Need"}],
        "not_found": ["Made Up"],
        "unchecked": [],
    }
    out = await call(
        client,
        "save_guide",
        paper_id="p1",
        overview="Builds on attention.",
        concepts=[{"term": "Attention", "meaning": "Weighs tokens."}],
        papers=[{"title": "Attention Is All You Need", "reason": "Basis."}],
        level="novice",
        places=[{"text": "The cost. Is it yours too?", "quote": "cost grows"}],
    )
    assert fake.sent[0][1]["level"] == "high_school"
    place = {"section": "topic", "text": "The cost. Is it yours too?", "quotes": ["cost grows"]}
    assert fake.sent[0][1]["points"] == [place]
    assert out["not_found"] == ["Made Up"]


@pytest.mark.anyio
async def test_a_summary_carries_the_terms_it_explains(
    client: Client, fake: FakeWithWriting
) -> None:
    fake.answers["/own-assistant/papers/p1/summary"] = {"points": [{}]}
    term = {"term": "BLEU", "meaning": "Scores a translation.", "example": "100 is a copy."}
    point = {"section": "results", "text": "BLEU rises.", "quotes": ["BLEU rises by 2."]}
    await call(client, "save_ai_summary", paper_id="p1", points=[point], terms=[term])
    assert fake.sent[0][1]["terms"] == [{**term, "in_paper": ""}]


@pytest.mark.anyio
async def test_replacing_tools_are_marked(client: Client) -> None:
    tools = {tool.name: tool for tool in (await client.list_tools()).tools}
    assert tools["save_guide"].annotations.destructive_hint is True  # type: ignore[union-attr]
    assert tools["save_answer"].annotations.destructive_hint is False  # type: ignore[union-attr]


@pytest.mark.anyio
async def test_an_app_older_than_the_tools_is_named(client: Client, fake: FakeWithWriting) -> None:
    fake.missing = True
    failed = await client.call_tool(
        "save_found_quotes", {"paper_id": "p1", "question": "Q", "quotes": []}
    )
    assert failed.is_error and "docker compose up --build" in failed.content[0].text  # type: ignore[union-attr]
