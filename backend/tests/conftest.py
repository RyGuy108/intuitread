import asyncio
import time
from collections.abc import Iterator, Sequence
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import insert
from sqlalchemy.ext.asyncio import create_async_engine

from app.ai.base import Explainer
from app.ai.demo_explainer import DemoExplainer
from app.core.config import AppEnvironment, Settings
from app.core.viewer import LOCAL_USER_ID, acting_as
from app.db import models
from app.db.base import Base
from app.domain.paper import PaperMetadata
from app.main import create_app
from app.services.importer import ImportedPdf
from app.services.literature_search import (
    Candidate,
    CandidatePool,
    SearchReport,
    SearchWatcher,
    ServiceProgress,
    Years,
)
from app.services.paper_check import PaperChecker
from app.services.reading_map import ReadingMapFinder
from tests.pdf_factory import make_pdf

PAPER_PAGES = [
    [
        "Sparse Attention for Long Documents",
        "Transformers struggle with long inputs because attention cost grows quadratically.",
        "We propose a sparse attention pattern that attends to local windows and global tokens.",
    ],
    [
        "Our method reduces memory use by a factor of eight on documents of 16k tokens.",
        "We find that global tokens are essential for question answering accuracy.",
    ],
]


class FakeImporter:
    def __init__(self) -> None:
        self.links: list[str] = []
        # What arXiv says about an uploaded PDF, when it carries arXiv's stamp.
        self.identified: PaperMetadata | None = None
        # What a lookup by DOI, arXiv ID or title finds.
        self.looked_up: PaperMetadata | None = None
        self.queries: list[str] = []
        # Links of recommended papers to download ahead of time.
        self.prefetched: list[str] = []
        # The PDFs arXiv has, and which were asked for. An error is raised instead.
        self.on_arxiv: bytes | Exception = make_pdf(PAPER_PAGES)
        self.from_arxiv: list[str] = []

    async def arxiv_pdf(self, arxiv_id: str, version: str | None = None) -> bytes:
        self.from_arxiv.append(f"{arxiv_id}{version or ''}")
        if isinstance(self.on_arxiv, Exception):
            raise self.on_arxiv
        return self.on_arxiv

    async def lookup(self, query: str) -> PaperMetadata | None:
        self.queries.append(query)
        return self.looked_up

    def prefetch(self, links: Sequence[str]) -> None:
        self.prefetched = list(links)

    async def aclose(self) -> None:
        pass

    async def identify(self, data: bytes) -> PaperMetadata | None:
        return self.identified

    async def fetch(self, link: str) -> ImportedPdf:
        self.links.append(link)
        return ImportedPdf(
            data=make_pdf(PAPER_PAGES),
            metadata=PaperMetadata(
                title="Sparse Attention for Long Documents",
                authors=("Ada Researcher",),
                year=2026,
                arxiv_id="2608.00001",
            ),
            source_url="https://arxiv.org/abs/2608.00001",
            filename="2608.00001.pdf",
        )


@pytest.fixture(autouse=True)
def viewer() -> Iterator[None]:
    """Tests that use the database directly do so as the person at this computer."""
    with acting_as(LOCAL_USER_ID):
        yield


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    database = tmp_path / "test.db"
    return Settings(
        app_env=AppEnvironment.TEST,
        database_url=f"sqlite+aiosqlite:///{database}",
        storage_dir=tmp_path / "pdfs",
        anthropic_api_key=None,
        openalex_api_key=None,
        write_api_key=None,
    )


async def _create_schema(url: str) -> None:
    engine = create_async_engine(url)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
        await connection.execute(insert(models.User).values(id=LOCAL_USER_ID))
    await engine.dispose()


@pytest.fixture
def explainer() -> Explainer:
    return DemoExplainer()


@pytest.fixture
def importer() -> FakeImporter:
    return FakeImporter()


# Papers the fake lookup service knows, by exact title. Anything else "does not exist".
KNOWN_PAPERS = {
    "Attention Is All You Need": PaperMetadata(
        title="Attention Is All You Need",
        authors=("Ashish Vaswani", "Noam Shazeer"),
        year=2017,
        arxiv_id="1706.03762",
    ),
    "Longformer: The Long-Document Transformer": PaperMetadata(
        title="Longformer: The Long-Document Transformer",
        authors=("Iz Beltagy", "Matthew E. Peters"),
        year=2020,
        arxiv_id="2004.05150",
    ),
}


class FakeLookup:
    def __init__(self) -> None:
        self.titles: list[str] = []

    async def __call__(self, title: str) -> list[PaperMetadata]:
        self.titles.append(title)
        return [paper for known, paper in KNOWN_PAPERS.items() if known.lower() == title.lower()]


@pytest.fixture
def lookup() -> FakeLookup:
    return FakeLookup()


@pytest.fixture
def checker(lookup: FakeLookup) -> PaperChecker:
    return PaperChecker([("fake", lookup)])


# What the fake literature search returns for any topic, most relevant first.
TOPIC_RESULTS = [
    PaperMetadata(
        title="Longformer: The Long-Document Transformer",
        authors=("Iz Beltagy",),
        year=2020,
        arxiv_id="2004.05150",
        citation_count=4000,
    ),
    PaperMetadata(
        title="Attention Is All You Need",
        authors=("Ashish Vaswani",),
        year=2017,
        arxiv_id="1706.03762",
        citation_count=100000,
    ),
    PaperMetadata(
        title="Sparse Attention for Long Documents",
        authors=("Ada Researcher",),
        year=2026,
        arxiv_id="2608.00001",
        citation_count=3,
    ),
    PaperMetadata(
        title="A Paywalled Survey",
        authors=("Bo Author",),
        year=2021,
        doi="10.1000/survey",
        citation_count=50,
    ),
]


class FakeTopicSearch:
    """Stands in for LiteratureSearch: every search finds the same papers."""

    def __init__(
        self,
        results: list[PaperMetadata] | None = None,
        *,
        cited: list[PaperMetadata] | None = None,
        failed: list[str] | None = None,
        problems: dict[str, str] | None = None,
    ) -> None:
        self.queries: list[list[str]] = []
        self.results = TOPIC_RESULTS if results is None else results
        self.cited = cited or []
        self.failed = failed or []
        self.problems = problems or {}

    async def search(
        self, queries: Sequence[str], years: Years, watch: SearchWatcher | None = None
    ) -> tuple[CandidatePool, SearchReport]:
        self.queries.append(list(queries))
        if watch is not None:
            watch({"fake": ServiceProgress("searching", queries[0])})
            watch({"fake": ServiceProgress("done", found=len(self.results))})
        pool = CandidatePool()
        for rank, record in enumerate(self.results):
            pool.add(record, "fake", 1000.0**-rank)
        return pool, SearchReport(
            found={"fake": len(self.results)}, failed=self.failed, problems=self.problems
        )

    async def follow_citations(
        self,
        seeds: Sequence[PaperMetadata],
        known: CandidatePool,
        years: Years,
        topic: str,
        limit: int,
        report: SearchReport,
    ) -> list[Candidate]:
        return [Candidate(record, {"openalex"}, found_by="citations") for record in self.cited]

    async def confirm_arxiv(self, candidates: Sequence[Candidate]) -> None:
        pass


@pytest.fixture
def topic_search() -> FakeTopicSearch:
    return FakeTopicSearch()


@pytest.fixture
def map_finder(topic_search: FakeTopicSearch) -> ReadingMapFinder:
    return ReadingMapFinder(topic_search)  # type: ignore[arg-type]


@pytest.fixture
def client(
    settings: Settings,
    explainer: Explainer,
    importer: FakeImporter,
    checker: PaperChecker,
    map_finder: ReadingMapFinder,
) -> Iterator[TestClient]:
    asyncio.run(_create_schema(settings.database_url))
    app = create_app(
        settings,
        explainer=explainer,
        importer=importer,  # type: ignore[arg-type]
        checker=checker,
        map_finder=map_finder,
    )
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def paper_pdf() -> bytes:
    return make_pdf(PAPER_PAGES, title="Sparse Attention for Long Documents")


@pytest.fixture
def paper_id(client: TestClient, paper_pdf: bytes) -> str:
    response = client.post(
        "/api/v1/papers/upload", files={"file": ("sparse.pdf", paper_pdf, "application/pdf")}
    )
    assert response.status_code == 201, response.text
    return wait_for_details(client, response.json()["id"])


def wait_for_details(client: TestClient, paper_id: str) -> str:
    """Wait for the background lookup of an uploaded paper's authors, year and venue."""
    for _ in range(500):
        if not client.app.state.details.running(paper_id):  # type: ignore[attr-defined]
            return paper_id
        time.sleep(0.01)
    raise AssertionError("the details lookup never ended")
