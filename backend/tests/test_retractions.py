"""Whether a cited work was retracted: it is, it isn't, or that could not be checked."""

import asyncio
import time
from collections.abc import Iterator, Sequence
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import update

from app.core.config import Settings
from app.db.models import RetractionCheck
from app.domain.paper import PaperMetadata
from app.main import create_app
from app.providers.base import ProviderResponseError
from app.providers.openalex import OpenAlexProvider
from app.services.retractions import doi_to_check

API = "/api/v1"


class Record:
    """Stands in for OpenAlex."""

    def __init__(self) -> None:
        self.retracted: dict[str, bool] = {}
        self.down = False
        self.asked: list[list[str]] = []

    async def __call__(self, dois: Sequence[str]) -> list[PaperMetadata]:
        self.asked.append(list(dois))
        if self.down:
            raise ProviderResponseError("OpenAlex request failed")
        return [
            PaperMetadata(title="A paper", doi=doi, retracted=self.retracted[doi])
            for doi in dois
            if doi in self.retracted
        ]


@pytest.fixture
def record() -> Record:
    return Record()


@pytest.fixture
def library(client: TestClient, settings: Settings, record: Record) -> Iterator[TestClient]:
    with TestClient(create_app(settings, retraction_lookup=record)) as library:
        yield library


def cite(library: TestClient, doi: str | None) -> str:
    source = {"title": "A source", "doi": doi}
    return str(library.post(f"{API}/outside-sources", json=source).json()["id"])


def status(library: TestClient, source_id: str) -> dict[str, Any]:
    """Once nothing is being checked any more."""
    for _ in range(200):
        found = library.get(f"{API}/retractions").json()
        if not found["checking"]:
            return next(each for each in found["works"] if each["source_id"] == source_id)
        time.sleep(0.01)
    raise AssertionError("still checking")


def test_retracted_and_not_retracted(library: TestClient, record: Record) -> None:
    record.retracted = {"10.1/bad": True, "10.1/good": False}
    bad, good = cite(library, "10.1/BAD"), cite(library, "10.1/good")
    assert status(library, bad)["retracted"] is True
    assert status(library, good)["retracted"] is False
    assert status(library, good)["checked_at"]


def test_a_failed_lookup_is_not_checked_and_not_fine(library: TestClient, record: Record) -> None:
    record.down = True
    source = cite(library, "10.1/bad")
    found = status(library, source)
    assert (found["retracted"], found["checked_at"], found["can_check"]) == (None, None, True)
    # Opening the notebook again and again doesn't ask again and again.
    asked = len(record.asked)
    assert status(library, source)["retracted"] is None
    assert len(record.asked) == asked == 1


def test_a_work_the_record_does_not_have_is_not_checked(
    library: TestClient, record: Record
) -> None:
    source = cite(library, "10.1/unknown")
    assert status(library, source)["retracted"] is None
    status(library, source)
    assert len(record.asked) == 1


def test_without_a_doi_there_is_nothing_to_look_up(library: TestClient, record: Record) -> None:
    found = status(library, cite(library, None))
    assert (found["retracted"], found["can_check"]) == (None, False)
    assert record.asked == []
    assert doi_to_check(None, "1706.03762") == "10.48550/arxiv.1706.03762"


def test_checked_again_after_a_week_and_kept_when_that_fails(
    library: TestClient, record: Record
) -> None:
    record.retracted = {"10.1/later": False}
    source = cite(library, "10.1/later")
    assert status(library, source)["retracted"] is False
    checker = library.app.state.retractions  # type: ignore[attr-defined]
    call = library.portal.call  # type: ignore[union-attr]
    call(checker.check)
    assert len(record.asked) == 1

    async def age() -> None:
        async with library.app.state.session_factory() as session:  # type: ignore[attr-defined]
            old = datetime.now(UTC) - timedelta(days=8)
            await session.execute(update(RetractionCheck).values(checked_at=old))
            await session.commit()

    call(age)
    checker._asked.clear()
    record.down = True
    with pytest.raises(ProviderResponseError):
        call(checker.check)
    assert status(library, source)["retracted"] is False  # as of the day that it shows
    record.down, record.retracted = False, {"10.1/later": True}
    call(checker.check)
    assert status(library, source)["retracted"] is True


def test_openalex_says_so_by_its_flag_or_by_the_title() -> None:
    def answer(request: httpx.Request) -> httpx.Response:
        assert request.url.params["filter"] == "doi:10.1/a|10.1/b|10.1/c"
        works = [
            {
                "id": "https://openalex.org/W1",
                "doi": "https://doi.org/10.1/A",
                "title": "One",
                "is_retracted": True,
            },
            {
                "id": "https://openalex.org/W2",
                "doi": "https://doi.org/10.1/b",
                "title": "RETRACTED: Two",
            },
            {"id": "https://openalex.org/W3", "doi": "https://doi.org/10.1/c", "title": "Three"},
        ]
        return httpx.Response(200, json={"results": works})

    async def ask() -> dict[str | None, bool]:
        transport = httpx.MockTransport(answer)
        async with httpx.AsyncClient(base_url="https://x", transport=transport) as http:
            found = await OpenAlexProvider(http, api_key=None).by_dois(
                ["10.1/a", "10.1/b", "10.1/c"]
            )
        return {each.doi: each.retracted for each in found}

    assert asyncio.run(ask()) == {"10.1/a": True, "10.1/b": True, "10.1/c": False}
