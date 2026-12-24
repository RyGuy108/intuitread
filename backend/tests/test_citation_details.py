"""Bibliographic details: Crossref records, working a PDF's record out, and manual corrections."""

import asyncio
from typing import Any

import httpx
from fastapi.testclient import TestClient

from app.domain.paper import PaperMetadata
from app.providers.arxiv import ArxivProvider
from app.providers.crossref import CrossrefProvider, author_name, to_metadata
from app.providers.openalex import OpenAlexProvider
from app.services.importer import LinkImporter
from app.services.pdf_fetcher import PdfFetcher
from app.services.pdf_text import extract_pdf, find_dois
from tests.conftest import FakeImporter, wait_for_details
from tests.pdf_factory import make_pdf

TITLE = "Sparse Attention for Long Documents"
WORK: dict[str, Any] = {
    "DOI": "10.1000/SPARSE.1",
    "type": "journal-article",
    "title": ["Sparse Attention for Long <i>Documents</i>"],
    "container-title": ["Journal of Tests &amp; Trials"],
    "author": [
        {"given": "Ada", "family": "Researcher"},
        {"given": "Yann", "family": "Le Cun"},
        {"name": "The Sparse Collaboration"},
    ],
    "published-print": {"date-parts": [[2026, 3]]},
    "issued": {"date-parts": [[2025, 12, 1]]},
    "volume": "12",
    "issue": "3",
    "page": "101-118",
    "publisher": "Test Press",
    "is-referenced-by-count": 40,
    "abstract": "<jats:p>Abstract: We study sparse attention.</jats:p>",
}
EMPTY_FEED = '<feed xmlns="http://www.w3.org/2005/Atom"></feed>'
FEED = """<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
<entry><id>http://arxiv.org/abs/2608.00001v2</id><title>{title}</title>
<published>2025-08-01T00:00:00Z</published><summary>From arXiv.</summary>
<author><name>Ada Researcher</name></author>{doi}</entry></feed>"""


def test_crossref_record_becomes_citation_details() -> None:
    paper = to_metadata(WORK)
    assert paper.title == TITLE
    assert paper.authors == ("Ada Researcher", "Le Cun, Yann", "{The Sparse Collaboration}")
    assert paper.year == 2026  # the print year, which is the one a reference gives
    assert paper.venue == "Journal of Tests & Trials"
    assert (paper.volume, paper.issue, paper.page_range) == ("12", "3", "101-118")
    assert paper.doi == "10.1000/sparse.1"
    assert paper.entry_type == "article-journal"
    assert paper.abstract == "We study sparse attention."
    assert paper.source == "crossref"


def test_crossref_article_number_and_arxiv_doi() -> None:
    numbered = to_metadata({**WORK, "page": None, "article-number": "061102"})
    assert numbered.page_range == "061102"
    preprint = to_metadata(
        {"DOI": "10.48550/arXiv.1706.03762", "title": ["T"], "type": "posted-content"}
    )
    assert (preprint.arxiv_id, preprint.doi, preprint.entry_type) == ("1706.03762", None, "article")
    assert author_name({"family": "Madonna"}) == "Madonna"
    assert author_name({}) is None


def test_finds_the_papers_own_doi_first() -> None:
    page = "See 10.1000/cited.9 for earlier work. https://doi.org/10.1103/PhysRevLett.116.061102."
    assert find_dois("", page) == ("10.1103/physrevlett.116.061102", "10.1000/cited.9")
    assert find_dois("doi:10.1016/j.cell.2020.01.001", "") == ("10.1016/j.cell.2020.01.001",)
    assert find_dois("", "DOI: 10.1002/(SICI)1097-4571(199009)41:6<391::AID-ASI1>3.0.CO;2-9)") == (
        "10.1002/(sici)1097-4571(199009)41:6<391::aid-asi1>3.0.co;2-9",
    )
    pdf = make_pdf([[TITLE, "doi:10.1000/sparse.1", "Text."]])
    assert extract_pdf(pdf).dois == ("10.1000/sparse.1",)


class Services:
    """Fake arXiv and Crossref behind one transport, recording what was asked."""

    def __init__(
        self,
        *,
        works: dict[str, dict[str, Any]] | None = None,
        search: list[dict[str, Any]] | None = None,
        arxiv: str = EMPTY_FEED,
        crossref_down: bool = False,
    ) -> None:
        self.works = works or {}
        self.search = search or []
        self.arxiv = arxiv
        self.crossref_down = crossref_down
        self.asked: list[str] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.asked.append(f"{request.url.host}{request.url.path}")
        if request.url.host == "arxiv.test":
            return httpx.Response(200, text=self.arxiv)
        if self.crossref_down:
            return httpx.Response(503)
        if request.url.path == "/works":
            return httpx.Response(200, json={"message": {"items": self.search}})
        work = self.works.get(request.url.path.removeprefix("/works/").lower())
        if work is None:
            return httpx.Response(404, text="Resource not found.")
        return httpx.Response(200, json={"message": work})


async def _no_sleep(_: float) -> None:
    return None


def _run(services: Services, call: str, argument: Any) -> PaperMetadata | None:
    async def run() -> PaperMetadata | None:
        transport = httpx.MockTransport(services)
        async with (
            httpx.AsyncClient(transport=transport, base_url="https://arxiv.test") as arxiv,
            httpx.AsyncClient(transport=transport, base_url="https://crossref.test") as crossref,
        ):
            importer = LinkImporter(
                arxiv=ArxivProvider(arxiv, max_attempts=1),
                openalex=None,
                fetcher=PdfFetcher(arxiv, max_bytes=1000),
                arxiv_pdf_base_url="https://arxiv.test",
                crossref=CrossrefProvider(crossref, max_attempts=1, sleep=_no_sleep),
            )
            found: PaperMetadata | None = await getattr(importer, call)(argument)
            return found

    return asyncio.run(run())


def test_identifies_a_pdf_by_the_doi_on_page_one() -> None:
    pdf = make_pdf([[TITLE, "Journal of Tests. doi:10.1000/sparse.1", "Text."]])
    services = Services(works={"10.1000/sparse.1": WORK})
    found = _run(services, "identify", pdf)
    assert found is not None and found.venue == "Journal of Tests & Trials"
    assert services.asked == ["crossref.test/works/10.1000/sparse.1"]
    # A DOI that belongs to a paper this one cites must not be taken for it.
    other = Services(works={"10.1000/sparse.1": {**WORK, "title": ["Another Paper Entirely"]}})
    assert _run(other, "identify", pdf) is None


def test_identifies_a_pdf_by_title_only_when_the_record_can_be_trusted() -> None:
    pdf = make_pdf([[TITLE, "Ada Researcher", "Text."]])
    assert _run(Services(search=[WORK]), "identify", pdf) is not None  # cited 40 times
    repost = {**WORK, "is-referenced-by-count": 0}
    assert _run(Services(search=[repost]), "identify", pdf) is None
    # Hardly cited, but the PDF prints the journal's name: it is the published paper.
    named = make_pdf([[TITLE, "Journal of Tests & Trials 12 (2026)", "Text."]])
    assert _run(Services(search=[repost]), "identify", named) is not None
    near = {**WORK, "title": ["Sparse Attention for Long Documents Revisited"]}
    assert _run(Services(search=[near]), "identify", pdf) is None
    assert _run(Services(search=[WORK], crossref_down=True), "identify", pdf) is None


def test_arxiv_paper_takes_published_details_when_arxiv_names_the_doi() -> None:
    stamp = "arXiv:2608.00001v2 [cs.CL] 3 Aug 2026"
    pdf = make_pdf([[TITLE, "By Ada.", stamp]])
    doi = "<arxiv:doi>10.1000/sparse.1</arxiv:doi>"
    services = Services(works={"10.1000/sparse.1": WORK}, arxiv=FEED.format(title=TITLE, doi=doi))
    found = _run(services, "identify", pdf)
    assert found is not None
    assert (found.source, found.venue, found.arxiv_id) == (
        "crossref",
        "Journal of Tests & Trials",
        "2608.00001",
    )
    assert found.abstract == "From arXiv."
    # Without a DOI on arXiv, or with Crossref down, it stays an arXiv preprint.
    plain = Services(arxiv=FEED.format(title=TITLE, doi=""))
    found = _run(plain, "identify", pdf)
    assert found is not None and (found.source, found.entry_type) == ("arxiv", "article")
    down = Services(arxiv=FEED.format(title=TITLE, doi=doi), crossref_down=True)
    found = _run(down, "identify", pdf)
    assert found is not None and found.source == "arxiv"


def test_lookup_takes_a_doi_an_arxiv_id_or_a_title() -> None:
    services = Services(works={"10.1000/sparse.1": WORK}, search=[WORK])
    by_doi = _run(services, "lookup", "https://doi.org/10.1000/SPARSE.1")
    assert by_doi is not None and by_doi.page_range == "101-118"
    by_title = _run(services, "lookup", "sparse attention for long documents")
    assert by_title is not None and by_title.doi == "10.1000/sparse.1"
    assert _run(services, "lookup", "A Completely Different Title") is None
    by_arxiv = _run(
        Services(arxiv=FEED.format(title=TITLE, doi="")), "lookup", "arXiv:2608.00001v3"
    )
    assert by_arxiv is not None and by_arxiv.arxiv_id == "2608.00001"


def test_upload_saves_the_found_details(
    client: TestClient, importer: FakeImporter, paper_pdf: bytes
) -> None:
    importer.identified = to_metadata(WORK)
    response = client.post(
        "/api/v1/papers/upload", files={"file": ("sparse.pdf", paper_pdf, "application/pdf")}
    )
    # The answer does not wait for the lookup; the details follow.
    assert response.json()["details_pending"] is True
    paper = client.get(f"/api/v1/papers/{wait_for_details(client, response.json()['id'])}").json()
    assert paper["venue"] == "Journal of Tests & Trials"
    assert (paper["volume"], paper["issue"], paper["page_range"]) == ("12", "3", "101-118")
    assert paper["entry_type"] == "article-journal"
    assert paper["details_source"] == "crossref"
    assert paper["cite_key"] is None


def test_details_read_off_the_pdf_are_marked_so(client: TestClient, paper_id: str) -> None:
    assert client.get(f"/api/v1/papers/{paper_id}").json()["details_source"] == "pdf"


def test_reader_corrects_details(client: TestClient, paper_id: str) -> None:
    url = f"/api/v1/papers/{paper_id}"
    patch = {
        "authors": ["Ada Researcher", " ", "{The Sparse Collaboration}"],
        "year": 2026,
        "venue": "NeurIPS",
        "doi": "https://doi.org/10.1000/SPARSE.1",
        "arxiv_id": "arXiv:2608.00001v2",
        "page_range": "1-12",
        "entry_type": "paper-conference",
        "cite_key": "researcher2026sparse",
    }
    saved = client.patch(url, json=patch).json()
    assert saved["authors"] == ["Ada Researcher", "{The Sparse Collaboration}"]
    assert (saved["doi"], saved["arxiv_id"]) == ("10.1000/sparse.1", "2608.00001")
    assert saved["cite_key"] == "researcher2026sparse"
    assert saved["details_source"] == "manual"
    # A field sent empty is cleared; fields left out keep their values.
    cleared = client.patch(url, json={"venue": "", "year": None}).json()
    assert (cleared["venue"], cleared["year"], cleared["page_range"]) == (None, None, "1-12")
    # Other edits leave the details alone.
    assert client.patch(url, json={"summary": "Notes."}).json()["doi"] == "10.1000/sparse.1"
    kept = client.patch(url, json={"venue": "Nature", "details_source": "crossref"}).json()
    assert kept["details_source"] == "crossref"
    assert client.patch(url, json={"cite_key": "has space"}).status_code == 422
    assert client.patch(url, json={"entry_type": "poem"}).status_code == 422
    assert client.patch(url, json={"year": 99999}).status_code == 422


def test_lookup_endpoint_returns_a_record_without_saving_it(
    client: TestClient, importer: FakeImporter, paper_id: str
) -> None:
    url = f"/api/v1/papers/{paper_id}/details/lookup"
    importer.identified = to_metadata(WORK)
    found = client.post(url, json={})
    assert found.status_code == 200, found.text
    assert found.json()["source"] == "crossref"
    assert found.json()["authors"][1] == "Le Cun, Yann"
    assert client.get(f"/api/v1/papers/{paper_id}").json()["venue"] is None
    importer.looked_up = to_metadata({**WORK, "volume": "99"})
    assert client.post(url, json={"query": "10.1000/sparse.1"}).json()["volume"] == "99"
    assert importer.queries == ["10.1000/sparse.1"]
    importer.identified = importer.looked_up = None
    assert client.post(url, json={}).status_code == 404
    assert client.post(url, json={"query": "nothing"}).status_code == 404


def test_crossref_batches_stay_within_what_it_accepts() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"message": {"items": [WORK]}})

    async def run() -> list[PaperMetadata]:
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(handler), base_url="https://crossref.test"
        ) as client:
            dois = ["10.1/with,comma", *(f"10.1/{n}" for n in range(50))]
            return await CrossrefProvider(client).by_dois(dois)

    assert [r.title for r in asyncio.run(run())] == [TITLE]
    assert seen[0].url.params["filter"].count("doi:") == 20
    assert "comma" not in seen[0].url.params["filter"]


def test_a_conference_paper_without_a_doi_is_completed_from_its_proceedings() -> None:
    page = "https://proceedings.neurips.cc/paper_files/paper/2025/hash/abc-Abstract.html"
    arxiv = {"landing_page_url": "http://arxiv.org/abs/2608.00001"}
    work = {
        "id": "https://openalex.org/W1",
        "doi": "https://doi.org/10.48550/arxiv.2608.00001",
        "title": TITLE,
        "type": "conference-paper",
        "publication_year": 2025,
        "ids": {"arxiv": "https://arxiv.org/abs/2608.00001"},
        "authorships": [{"author": {"display_name": "Ada Résearcher"}}],
        "biblio": {"volume": "38", "issue": None, "first_page": "59", "last_page": "68"},
        "primary_location": {
            "landing_page_url": page,
            "source": {"display_name": "neural information processing systems"},
        },
        "locations": [arxiv],
    }

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "arxiv.test":
            return httpx.Response(200, text=FEED.format(title=TITLE, doi=""))
        return httpx.Response(200, json={"results": works})

    async def look_up() -> PaperMetadata:
        transport = httpx.MockTransport(handler)
        async with (
            httpx.AsyncClient(transport=transport, base_url="https://arxiv.test") as preprints,
            httpx.AsyncClient(transport=transport, base_url="https://openalex.test") as openalex,
        ):
            found = await LinkImporter(
                arxiv=ArxivProvider(preprints, max_attempts=1),
                openalex=OpenAlexProvider(openalex, api_key=None, max_attempts=1),
                fetcher=PdfFetcher(preprints, max_bytes=1000),
                arxiv_pdf_base_url="https://arxiv.test",
            ).lookup("2608.00001")
            assert found is not None
            return found

    works = [work]
    found = asyncio.run(look_up())
    assert found.venue == "Advances in Neural Information Processing Systems"
    assert (found.year, found.volume, found.page_range) == (2025, "38", "59-68")
    assert (found.published_url, found.entry_type) == (page, "paper-conference")
    assert found.authors == ("Ada Résearcher",)
    assert (found.doi, found.arxiv_id) == (None, "2608.00001")

    # Another paper with this title, or a copy that is only on arXiv, changes nothing.
    other = {**work, "ids": {"arxiv": "https://arxiv.org/abs/1901.00001"}}
    unpublished = {**work, "type": "preprint", "primary_location": arxiv, "authorships": []}
    works = [other, unpublished]
    found = asyncio.run(look_up())
    assert (found.venue, found.published_url, found.entry_type) == (None, None, "article")
    assert found.authors == ("Ada Researcher",)
