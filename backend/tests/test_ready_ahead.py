"""What is prepared before anyone asks: notes, Guide, summary, details, recommended papers."""

import asyncio
import time
from collections.abc import Callable
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.ai.base import (
    AIProviderError,
    DigestRequest,
    DigestStage,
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
from app.services.paper_prep import _Slots
from tests.conftest import PAPER_PAGES, FakeImporter, wait_for_details
from tests.pdf_factory import make_pdf


class HeldExplainer(DemoExplainer):
    """Records every call in order. The first read can be held before or after it begins."""

    def __init__(self) -> None:
        self.calls: list[str] = []
        self.levels: list[str] = []
        self.titles: list[str] = []
        self.hold_begin = self.hold_end = False
        self.broken = False

    async def _until(self, ready: Callable[[], bool]) -> None:
        while not ready():
            await asyncio.sleep(0.005)

    async def digest(self, paper: PaperContext, request: DigestRequest) -> str:
        self.calls.append(request.stage.value)
        self.titles.append(paper.title)
        if self.broken:
            raise AIProviderError("out of credit")
        if request.stage is DigestStage.MAP:
            await self._until(lambda: not self.hold_begin)
            assert request.on_start is not None
            request.on_start()
            await self._until(lambda: not self.hold_end)
        return f"{request.stage.value} notes"

    async def prerequisites(self, paper: PaperContext, request: PrereqRequest) -> PrereqDraft:
        self.calls.append("guide")
        self.levels.append(request.level.value)
        return PrereqDraft(
            overview="O", papers=[PaperSuggestion(title="Attention Is All You Need")]
        )

    async def structured_summary(
        self, paper: PaperContext, request: SummaryRequest
    ) -> SummaryDraft:
        self.calls.append("summary")
        self.levels.append(request.level.value)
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


def test_upload_prepares_the_guide_and_summary_for_the_readers_level(
    client: TestClient, explainer: HeldExplainer, importer: FakeImporter
) -> None:
    url = f"/api/v1/papers/{_upload(client, level='expert')}"
    for name in ("prerequisites", "structured-summary"):
        _until(lambda name=name: client.get(f"{url}/{name}").json() is not None)  # type: ignore[misc]
    assert explainer.levels == ["expert", "expert"]
    # The recommended paper is downloaded too, so that adding it is quick.
    assert importer.prefetched == ["1706.03762"]
    # Opening the paper finds everything there and spends nothing more.
    client.get(f"{url}/prep")
    client.get(f"{url}/prerequisites", params={"wait": True})
    assert sorted(explainer.calls) == ["deep", "guide", "map", "summary"]


def test_papers_added_together_get_their_guide_when_opened(
    client: TestClient, explainer: HeldExplainer
) -> None:
    link = {"link": "2608.00001", "one_of_several": True}
    ids = [_upload(client, one_of_several="true")]
    ids.append(client.post("/api/v1/papers/import", json=link).json()["id"])
    _until(lambda: explainer.calls.count("deep") == 2)
    # The library asks how far each has got while it looks up their details. That is not opening.
    for paper_id in ids:
        status = client.get(f"/api/v1/papers/{paper_id}/prep", params={"opened": False}).json()
        assert (status["state"], status["writing"]) == ("ready", [])
    assert sorted(set(explainer.calls)) == ["deep", "map"]
    url = f"/api/v1/papers/{ids[0]}"
    client.get(f"{url}/prep", params={"level": "expert"})
    for name in ("prerequisites", "structured-summary"):
        assert client.get(f"{url}/{name}", params={"wait": True}).json() is not None
    assert (explainer.calls.count("guide"), explainer.calls.count("summary")) == (1, 1)
    assert explainer.levels == ["expert", "expert"]


def test_extras_wait_for_the_cached_paper_but_not_for_the_whole_read(
    client: TestClient, explainer: HeldExplainer
) -> None:
    explainer.hold_begin = explainer.hold_end = True
    url = f"/api/v1/papers/{_upload(client)}"
    _until(lambda: explainer.calls == ["map"])
    assert set(client.get(f"{url}/prep").json()["writing"]) == {"guide", "summary"}
    time.sleep(0.05)
    assert explainer.calls == ["map"]
    explainer.hold_begin = False
    assert client.get(f"{url}/structured-summary", params={"wait": True}).json() is not None
    # A click while the background write runs, or just after it, is served by that write.
    assert client.get(f"{url}/prerequisites", params={"wait": True}).json() is not None
    assert sorted(explainer.calls) == ["guide", "map", "summary"]  # still on the first read
    explainer.hold_end = False


def test_asking_joins_the_background_write(client: TestClient, explainer: HeldExplainer) -> None:
    explainer.hold_begin = True
    url = f"/api/v1/papers/{_upload(client)}"
    _until(lambda: explainer.calls == ["map"])
    client.portal.start_task_soon(_release_later, explainer)  # type: ignore[union-attr]
    response = client.post(f"{url}/structured-summary", json={"level": "undergrad"})
    assert response.status_code == 200
    assert explainer.calls.count("summary") == 1


async def _release_later(explainer: HeldExplainer) -> None:
    await asyncio.sleep(0.1)
    explainer.hold_begin = False


def test_a_failed_read_does_not_spend_more_calls_in_the_background(
    client: TestClient, explainer: HeldExplainer
) -> None:
    explainer.broken = True
    url = f"/api/v1/papers/{_upload(client)}"
    assert client.get(f"{url}/structured-summary", params={"wait": True}).json() is None
    assert client.get(f"{url}/prep").json()["state"] == "failed"
    assert explainer.calls == ["map"]
    # Asked for by the reader, it is still tried.
    assert client.post(f"{url}/structured-summary", json={}).status_code == 200
    assert explainer.calls == ["map", "summary"]


def test_the_paper_being_opened_is_read_before_those_in_line(
    client: TestClient, explainer: HeldExplainer
) -> None:
    explainer.hold_begin = True
    ids = [_upload(client, n) for n in range(4)]
    _until(lambda: len(explainer.titles) == 2)  # two at a time; two more in line
    client.get(f"/api/v1/papers/{ids[3]}/prep")
    _until(lambda: len(explainer.titles) == 3)
    assert explainer.titles[2] == "Sparse Attention Paper Number 3"
    explainer.hold_begin = False
    _until(lambda: explainer.calls.count("deep") == 4)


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


def test_slots_recover_after_a_cancelled_wait() -> None:
    async def run() -> None:
        slots = _Slots(1)
        await slots.acquire("a")
        waiting = asyncio.create_task(slots.acquire("b"))
        await asyncio.sleep(0)
        waiting.cancel()
        await asyncio.gather(waiting, return_exceptions=True)
        slots.release()
        await asyncio.wait_for(slots.acquire("c"), 1)
        # A hurried paper runs beside a full set, and its slot is not handed on twice.
        hurried = asyncio.create_task(slots.acquire("d"))
        later = asyncio.create_task(slots.acquire("e"))
        await asyncio.sleep(0)
        slots.hurry("d")
        await asyncio.wait_for(hurried, 1)
        slots.release()
        await asyncio.sleep(0)
        assert not later.done()
        slots.release()
        await asyncio.wait_for(later, 1)

    asyncio.run(run())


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
