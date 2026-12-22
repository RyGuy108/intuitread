"""Importing by DOI: no key needed, and every open copy is tried before giving up."""

import asyncio
from typing import Any

import httpx
import pytest

from app.providers.arxiv import ArxivProvider
from app.providers.base import PaperNotFoundError, ProviderResponseError
from app.providers.crossref import CrossrefProvider
from app.providers.openalex import OpenAlexProvider
from app.services.importer import ImportedPdf, LinkImporter
from app.services.pdf_fetcher import PdfDownloadError, PdfFetcher
from tests.pdf_factory import make_pdf

DOI = "10.1371/journal.pmed.0020124"
TITLE = "Why Most Published Research Findings Are False"
WORK: dict[str, Any] = {
    "id": "https://openalex.org/W1",
    "doi": f"https://doi.org/{DOI}",
    "title": TITLE,
    "publication_year": 2005,
    "authorships": [{"author": {"display_name": "J. Ioannidis"}}],
    "best_oa_location": {"pdf_url": None, "landing_page_url": f"https://doi.org/{DOI}"},
    "locations": [
        {"pdf_url": None, "landing_page_url": f"https://doi.org/{DOI}"},
        {"pdf_url": "https://blocked.test/a.pdf"},
        {"pdf_url": "https://repository.test/a.pdf"},
    ],
}
RECORD: dict[str, Any] = {
    "DOI": DOI,
    "type": "journal-article",
    "title": [TITLE],
    "container-title": ["PLoS Medicine"],
    "author": [{"given": "John P. A.", "family": "Ioannidis"}],
    "issued": {"date-parts": [[2005, 8, 30]]},
    "volume": "2",
    "issue": "8",
    "page": "e124",
}
PDF = make_pdf([[TITLE, "Text."]])


class Web:
    def __init__(self, **answers: Any) -> None:
        self.answers = answers
        self.asked: list[str] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.asked.append(request.url.host)
        assert "api_key" not in request.url.params
        answer = self.answers.get(request.url.host.split(".")[0])
        if answer is None:
            return httpx.Response(404)
        if isinstance(answer, int):
            return httpx.Response(answer)
        if isinstance(answer, dict):
            return httpx.Response(200, json=answer)
        return httpx.Response(200, content=answer)


async def _no_sleep(_: float) -> None:
    return None


def _import(web: Web) -> ImportedPdf:
    async def run() -> ImportedPdf:
        transport = httpx.MockTransport(web)

        def client(name: str) -> httpx.AsyncClient:
            return httpx.AsyncClient(transport=transport, base_url=f"https://{name}.test")

        importer = LinkImporter(
            arxiv=ArxivProvider(client("arxiv"), max_attempts=1),
            openalex=OpenAlexProvider(client("openalex"), api_key=None, sleep=_no_sleep),
            fetcher=PdfFetcher(client("web"), max_bytes=100_000, allow_private_hosts=True),
            arxiv_pdf_base_url="https://arxiv.test",
            crossref=CrossrefProvider(client("crossref"), max_attempts=1, sleep=_no_sleep),
        )
        return await importer.fetch(DOI)

    return asyncio.run(run())


def test_doi_import_needs_no_key_and_tries_each_copy() -> None:
    web = Web(openalex=WORK, crossref={"message": RECORD}, blocked=403, repository=PDF)
    found = _import(web)
    assert found.data == PDF and found.metadata is not None
    assert (found.metadata.venue, found.metadata.volume) == ("PLoS Medicine", "2")
    assert found.metadata.authors == ("John P. A. Ioannidis",)
    assert "blocked.test" in web.asked


def test_the_publishers_page_is_the_last_resort() -> None:
    page = b'<html><head><meta name="citation_pdf_url" content="https://plos.test/f.pdf"></head>'
    # OpenAlex is over its daily allowance: Crossref still has the record.
    found = _import(Web(openalex=429, crossref={"message": RECORD}, doi=page, plos=PDF))
    assert found.data == PDF and found.metadata is not None
    assert found.metadata.title == TITLE


def test_says_what_went_wrong() -> None:
    with pytest.raises(PdfDownloadError, match="no free PDF"):
        _import(Web(openalex=WORK, crossref={"message": RECORD}))
    with pytest.raises(PaperNotFoundError, match="check it for typos"):
        _import(Web())
    with pytest.raises(ProviderResponseError, match="try again"):
        _import(Web(openalex=503, crossref=503))
