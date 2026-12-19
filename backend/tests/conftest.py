import asyncio
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import create_async_engine

from app.ai.base import Explainer
from app.ai.demo_explainer import DemoExplainer
from app.core.config import AppEnvironment, Settings
from app.db import models  # noqa: F401
from app.db.base import Base
from app.domain.paper import PaperMetadata
from app.main import create_app
from app.services.importer import ImportedPdf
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
    await engine.dispose()


@pytest.fixture
def explainer() -> Explainer:
    return DemoExplainer()


@pytest.fixture
def importer() -> FakeImporter:
    return FakeImporter()


@pytest.fixture
def client(
    settings: Settings, explainer: Explainer, importer: FakeImporter
) -> Iterator[TestClient]:
    asyncio.run(_create_schema(settings.database_url))
    app = create_app(settings, explainer=explainer, importer=importer)  # type: ignore[arg-type]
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
    return str(response.json()["id"])
