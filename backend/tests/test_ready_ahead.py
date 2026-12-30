"""What is written only when the reader asks, and what (without AI) is prepared ahead."""

import asyncio
import time
from collections.abc import Callable
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.ai.base import (
    DigestRequest,
    DigestStage,
    Level,
    PaperContext,
    PaperSuggestion,
    PrereqDraft,
    PrereqRequest,
    SummaryDraft,
    SummaryRequest,
)
from app.ai.demo_explainer import DemoExplainer
from app.domain.paper import PaperMetadata
from app.services.importer import LinkImporter
from tests.conftest import PAPER_PAGES, FakeImporter, wait_for_details
from tests.pdf_factory import make_pdf


class HeldExplainer(DemoExplainer):
    """Records every call in order. The first read can be held before it begins."""

    def __init__(self) -> None:
        self.calls: list[str] = []
        self.hold_begin = False

    async def _until(self, ready: Callable[[], bool]) -> None:
        while not ready():
            await asyncio.sleep(0.005)

    async def digest(self, paper: PaperContext, request: DigestRequest) -> str:
        self.calls.append(request.stage.value)
        if request.stage is DigestStage.MAP:
            await self._until(lambda: not self.hold_begin)
            assert request.on_start is not None
            request.on_start()
        return f"{request.stage.value} notes"

    async def prerequisites(self, paper: PaperContext, request: PrereqRequest) -> PrereqDraft:
        self.calls.append("guide")
        return PrereqDraft(
            overview="O", papers=[PaperSuggestion(title="Attention Is All You Need")]
        )

    async def structured_summary(
        self, paper: PaperContext, request: SummaryRequest
    ) -> SummaryDraft:
        self.calls.append("summary")
        return SummaryDraft(points=[])


@pytest.fixture
def explainer() -> HeldExplainer:
    return HeldExplainer()


def _until(ready: Callable[[], bool]) -> None:
    for _ in range(500):
        if ready():
            return
        time.sleep(0.01)
    raise AssertionError("never happened")


def _upload(client: TestClient, number: int = 0, **form: str) -> str:
    pdf = make_pdf(PAPER_PAGES, title=f"Sparse Attention Paper Number {number}")
    response = client.post(
        "/api/v1/papers/upload",
        files={"file": ("p.pdf", pdf, "application/pdf")},
        data=form,
    )
    assert response.status_code == 201, response.text
    return str(response.json()["id"])


def test_nothing_is_asked_of_the_ai_until_the_reader_does(
    client: TestClient, explainer: HeldExplainer
) -> None:
    link = client.post("/api/v1/papers/import", json={"link": "2608.00001"})
    for paper_id in (_upload(client), link.json()["id"]):
        wait_for_details(client, paper_id)
        url = f"/api/v1/papers/{paper_id}"
        # Everything the page reads when a paper and its tabs are opened.
        client.post(f"{url}/opened", json={"page": 1})
        status = client.get(f"{url}/prep").json()
        assert (status["state"], status["writing"]) == ("idle", {})
        for name in ("prerequisites", "structured-summary"):
            assert client.get(f"{url}/{name}").json() is None
            assert client.get(f"{url}/{name}", params={"wait": True}).json() is None
        client.post(f"{url}/keep-ready")
    time.sleep(0.05)
    assert explainer.calls == []


def test_a_click_writes_that_one_thing_at_the_readers_level(
    client: TestClient, explainer: HeldExplainer, importer: FakeImporter
) -> None:
    url = f"/api/v1/papers/{_upload(client)}"
    guide = client.post(f"{url}/prerequisites", json={"level": "expert"})
    assert guide.json()["level"] == "expert"
    # The recommended paper is downloaded, so that adding it is quick.
    assert importer.prefetched == ["1706.03762"]
    client.get(f"{url}/prerequisites")
    assert explainer.calls == ["guide"]  # not the summary, and no reading notes
    client.post(f"{url}/structured-summary", json={})
    assert explainer.calls == ["guide", "summary"]


def test_a_guide_does_not_wait_for_the_notes_of_other_papers(
    client: TestClient, explainer: HeldExplainer
) -> None:
    explainer.hold_begin = True
    papers = [_upload(client, number) for number in range(3)]
    for paper in papers:  # each starts its notes, and only two are written at a time
        client.post(f"/api/v1/papers/{paper}/chat", json={"question": "What is new?"})
    _until(lambda: explainer.calls.count("map") == 2)
    client.post(f"/api/v1/papers/{papers[2]}/prerequisites", json={})
    assert "guide" in explainer.calls
    explainer.hold_begin = False


def test_the_step_a_write_has_reached_is_told(client: TestClient, explainer: HeldExplainer) -> None:
    paper_id = _upload(client)
    seen: list[str] = []
    prep = client.app.state.prep  # type: ignore[attr-defined]

    async def summary(paper: PaperContext, request: SummaryRequest) -> SummaryDraft:
        seen.append(prep.writing(paper_id)["summary"].value)
        assert request.on_start is not None
        request.on_start()
        seen.append(prep.writing(paper_id)["summary"].value)
        return SummaryDraft(points=[])

    explainer.structured_summary = summary  # type: ignore[method-assign]
    client.post(f"/api/v1/papers/{paper_id}/structured-summary", json={})
    assert seen == ["reading", "writing"]
    assert client.get(f"/api/v1/papers/{paper_id}/prep").json()["writing"] == {}


def test_going_deeper_replaces_the_first_draft(
    client: TestClient, explainer: HeldExplainer
) -> None:
    async def summary(paper: PaperContext, request: SummaryRequest) -> SummaryDraft:
        return SummaryDraft(points=[], first_draft=not request.deeper)

    async def guide(paper: PaperContext, request: PrereqRequest) -> PrereqDraft:
        return PrereqDraft(overview="O", first_draft=not request.deeper)

    explainer.structured_summary = summary  # type: ignore[method-assign]
    explainer.prerequisites = guide  # type: ignore[method-assign]
    paper_id = _upload(client)
    for name in ("structured-summary", "prerequisites"):
        url = f"/api/v1/papers/{paper_id}/{name}"
        assert client.post(url, json={}).json()["first_draft"] is True
        assert client.get(url).json()["first_draft"] is True
        client.post(url, json={"deeper": True})
        assert client.get(url).json()["first_draft"] is False


def test_a_write_under_way_is_found_again_and_joined(
    client: TestClient, explainer: HeldExplainer
) -> None:
    explainer.hold_begin = True
    paper_id = _upload(client)
    url = f"/api/v1/papers/{paper_id}"
    client.post(f"{url}/chat", json={"question": "Why?"})
    _until(lambda: explainer.calls == ["map"])
    prep = client.app.state.prep  # type: ignore[attr-defined]
    write = client.portal.start_task_soon(  # type: ignore[union-attr]
        prep.write_extra, paper_id, "summary", Level.UNDERGRAD
    )
    _until(lambda: client.get(f"{url}/prep").json()["writing"] == {"summary": "reading"})
    client.portal.start_task_soon(_release_later, explainer)  # type: ignore[union-attr]
    assert client.post(f"{url}/structured-summary", json={}).status_code == 200
    assert client.get(f"{url}/structured-summary", params={"wait": True}).json() is not None
    write.result()
    assert explainer.calls.count("summary") == 1


async def _release_later(explainer: HeldExplainer) -> None:
    await asyncio.sleep(0.1)
    explainer.hold_begin = False


def test_details_the_reader_typed_meanwhile_are_kept(
    client: TestClient, importer: FakeImporter
) -> None:
    release = asyncio.Event()

    async def slow(data: bytes) -> PaperMetadata:
        await release.wait()
        return PaperMetadata(title="From Crossref", source="crossref")

    client.app.state.details._identify = slow  # type: ignore[attr-defined]
    paper_id = _upload(client)
    url = f"/api/v1/papers/{paper_id}"
    assert client.get(f"{url}/prep").json()["details_pending"] is True
    client.patch(url, json={"venue": "My Venue"})
    client.portal.call(release.set)  # type: ignore[union-attr]
    wait_for_details(client, paper_id)
    paper = client.get(url).json()
    assert (paper["venue"], paper["details_source"]) == ("My Venue", "manual")


class FakeFetcher:
    def __init__(self) -> None:
        self.urls: list[str] = []
        self.gate = asyncio.Event()

    async def fetch(self, url: str) -> bytes:
        self.urls.append(url)
        await self.gate.wait()
        return make_pdf(PAPER_PAGES)


def test_recommended_papers_are_downloaded_once_and_adding_skips_the_line() -> None:
    async def lookup(arxiv_id: str) -> PaperMetadata:
        return PaperMetadata(title=arxiv_id, arxiv_id=arxiv_id)

    async def run() -> None:
        fetcher = FakeFetcher()
        arxiv: Any = SimpleNamespace(lookup=lookup)
        importer = LinkImporter(
            arxiv=arxiv,
            openalex=None,
            fetcher=fetcher,  # type: ignore[arg-type]
            arxiv_pdf_base_url="https://arxiv.test",
        )
        importer.prefetch(["2001.00001", "2001.00002", "2001.00003", "not a link"])
        await asyncio.sleep(0.01)
        assert fetcher.urls == ["https://arxiv.test/pdf/2001.00001"]  # one at a time
        # The third is still in line, so adding it downloads it right away.
        third = asyncio.create_task(importer.fetch("https://arxiv.org/abs/2001.00003"))
        await asyncio.sleep(0.01)
        assert fetcher.urls[-1].endswith("2001.00003")
        fetcher.gate.set()
        await third
        first = await importer.fetch("arXiv:2001.00001")
        assert first.metadata is not None and first.metadata.arxiv_id == "2001.00001"
        await importer.fetch("2001.00002")
        assert len(fetcher.urls) == 3
        await importer.aclose()

    asyncio.run(run())
