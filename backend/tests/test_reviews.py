import asyncio
import threading
import time
from collections.abc import Callable
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.ai.base import (
    AILimitError,
    AIProviderError,
    PaperRating,
    ReviewPlanDraft,
    ReviewPlanRequest,
    ScreenDraft,
    ScreenRequest,
    Theme,
    ThemeDraft,
    ThemeRequest,
)
from app.ai.demo_explainer import DemoExplainer
from app.core.config import Settings
from app.db.models import LiteratureReview
from app.domain.paper import PaperMetadata
from app.main import create_app
from app.providers.arxiv import ArxivProvider
from app.providers.crossref import CrossrefProvider
from app.providers.datacite import DataCiteProvider
from app.providers.openalex import OpenAlexProvider
from app.providers.semantic_scholar import SemanticScholarProvider
from app.services.literature_review import (
    CHECKED,
    FirstRatings,
    Rated,
    checked_quote,
    clean_queries,
)
from app.services.literature_search import (
    Candidate,
    CandidatePool,
    LiteratureSearch,
    ServiceProgress,
    merge_records,
)
from app.services.review_export import bibtex, ris, screening_csv
from tests.conftest import FakeImporter, _create_schema

ABSTRACT = "We show that sparse attention halves memory use. Results hold on long documents."


def work(
    number: int, title: str, *, year: int = 2020, cited: int = 10, refs: tuple[int, ...] = ()
) -> dict[str, Any]:
    words = ABSTRACT.split()
    return {
        "id": f"https://openalex.org/W{number}",
        "doi": f"https://doi.org/10.1000/w{number}",
        "title": title,
        "publication_year": year,
        "abstract_inverted_index": {w: [i] for i, w in enumerate(words)},
        "authorships": [{"author": {"display_name": "Ada Researcher"}}],
        "cited_by_count": cited,
        "referenced_works": [f"https://openalex.org/W{r}" for r in refs],
        "ids": {},
    }


SEARCH_HITS = [
    work(1, "Sparse Attention for Long Documents", refs=(7,)),
    work(2, "Efficient Transformers: A Survey", cited=900, refs=(7,)),
    work(3, "A Field Guide to the Mosses of Oregon", year=1998),
]
# Found only by following citations: both hits cite it.
CITED = work(7, "Attention Is All You Need", year=2017, cited=100_000)
CITING = work(8, "Longer Documents with Sparse Attention", year=2023, refs=(1,))


# The publisher's record of the first hit, written by a group.
PUBLISHED = {
    "DOI": "10.1000/w1",
    "type": "journal-article",
    "title": ["Sparse Attention for Long Documents"],
    "container-title": ["Journal of Tests"],
    "author": [{"name": "Long Document Collaboration"}],
    "issued": {"date-parts": [[2021]]},
    "volume": "12",
    "issue": "3",
    "page": "101-118",
}


class FakeServices:
    """OpenAlex, Semantic Scholar, arXiv and Crossref behind one mock transport."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.openalex_down = False
        self.allowance_ends_at_citations = False

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        host, params = request.url.host, request.url.params
        if host == "api.semanticscholar.org":
            return httpx.Response(429)
        if host == "export.arxiv.org":
            return httpx.Response(200, text='<feed xmlns="http://www.w3.org/2005/Atom"></feed>')
        if host == "api.crossref.org":
            return httpx.Response(200, json={"message": {"items": [PUBLISHED]}})
        if self.openalex_down:
            return httpx.Response(503)
        chosen = params["filter"]
        if self.allowance_ends_at_citations and "search:" not in chosen:
            return httpx.Response(429, json={"reason": "daily_budget"})
        if "search:" in chosen:
            results = SEARCH_HITS
        elif chosen.startswith("openalex:"):
            results = [CITED] if "W7" in chosen else []
        elif chosen.startswith("cites:W1,"):
            results = [CITING]
        else:
            results = []
        return httpx.Response(200, json={"results": results})

    def filters(self) -> list[str]:
        return [r.url.params["filter"] for r in self.requests if r.url.host == "api.openalex.org"]


async def _no_sleep(_: float) -> None:
    return None


def make_search(services: FakeServices) -> LiteratureSearch:
    def client(base: str) -> httpx.AsyncClient:
        return httpx.AsyncClient(base_url=base, transport=httpx.MockTransport(services))

    return LiteratureSearch(
        openalex=OpenAlexProvider(
            client("https://api.openalex.org"), api_key=None, sleep=_no_sleep
        ),
        scholar=SemanticScholarProvider(client("https://api.semanticscholar.org"), sleep=_no_sleep),
        arxiv=ArxivProvider(client("https://export.arxiv.org"), sleep=_no_sleep),
        sleep=_no_sleep,
    )


def make_crossref(services: FakeServices) -> CrossrefProvider:
    return CrossrefProvider(
        httpx.AsyncClient(
            base_url="https://api.crossref.org", transport=httpx.MockTransport(services)
        ),
        sleep=_no_sleep,
    )


class ScriptedExplainer(DemoExplainer):
    """Rates papers by title, the way a model would, and records what it was asked."""

    def __init__(self) -> None:
        self.plans: list[ReviewPlanRequest] = []
        self.screens: list[ScreenRequest] = []
        self.fail_screening = False
        # Rate as Claude does: a first pass by a small model, which gives everything but the
        # mosses a point less, then a close look at the strongest.
        self.two_passes = False
        self.fail_checks = False
        # How many times it rates papers before the reader's credits run out.
        self.credits: int | None = None

    async def plan_review(self, request: ReviewPlanRequest) -> ReviewPlanDraft:
        self.plans.append(request)
        return ReviewPlanDraft(
            queries=["sparse attention", "Sparse  Attention", "efficient transformers"],
            criteria=["Studies attention that scales to long inputs"],
        )

    async def screen_papers(self, request: ScreenRequest) -> ScreenDraft:
        self.screens.append(request)
        if self.credits is not None and len(self.screens) > self.credits:
            raise AILimitError("You ran out of credits partway, so the AI stopped here.")
        if self.fail_screening or (self.fail_checks and request.closely):
            raise AIProviderError("Claude is rate limited; try again in a moment")
        ratings = []
        for number, paper in enumerate(request.candidates, 1):
            if "Mosses" in paper.title:
                rating = PaperRating(number=number, score=0, reason="About mosses.")
            elif "Survey" in paper.title:
                # A quote that is not in the abstract must never reach the reader.
                rating = PaperRating(
                    number=number, score=5, reason="Broad survey.", quote="Invented sentence here."
                )
            else:
                rating = PaperRating(
                    number=number,
                    score=9,
                    reason="Sparse attention on long documents.",
                    quote="We show that sparse attention halves memory use.",
                )
            ratings.append(rating)
        # A rating for a paper that was never shown is ignored.
        ratings.append(PaperRating(number=99, score=10, reason="not a candidate"))
        if self.two_passes and not request.closely:
            quick = [r.model_copy(update={"score": max(0, r.score - 1)}) for r in ratings]
            return ScreenDraft(ratings=quick, first_pass=True)
        return ScreenDraft(ratings=ratings)

    async def map_themes(self, request: ThemeRequest) -> ThemeDraft:
        return ThemeDraft(themes=[Theme(name="Sparse patterns", summary="s", numbers=[1, 2, 50])])


@pytest.fixture
def services() -> FakeServices:
    return FakeServices()


@pytest.fixture
def scripted() -> ScriptedExplainer:
    return ScriptedExplainer()


@pytest.fixture
def api(
    settings: Settings, services: FakeServices, scripted: ScriptedExplainer, importer: FakeImporter
) -> Any:
    asyncio.run(_create_schema(settings.database_url))
    app = create_app(
        settings,
        explainer=scripted,
        importer=importer,  # type: ignore[arg-type]
        literature_search=make_search(services),
        crossref=make_crossref(services),
    )
    with TestClient(app) as client:
        yield client


def run_review(api: TestClient, **body: Any) -> dict[str, Any]:
    payload = {"question": "Does sparse attention scale to long documents?", **body}
    created = api.post("/api/v1/reviews", json=payload)
    assert created.status_code == 201, created.text
    review = created.json()
    for _ in range(200):
        if review["status"] != "running":
            return review  # type: ignore[no-any-return]
        time.sleep(0.02)
        review = api.get(f"/api/v1/reviews/{review['id']}").json()
    raise AssertionError("the review never finished")


def test_review_searches_screens_and_follows_citations(
    api: TestClient, services: FakeServices, scripted: ScriptedExplainer
) -> None:
    review = run_review(api)
    assert review["status"] == "done", review["error"]
    # The plan's searches, without the repeat.
    assert review["queries"] == ["sparse attention", "efficient transformers"]
    assert review["criteria"] == ["Studies attention that scales to long inputs"]

    papers = {p["title"]: p for p in review["papers"]}
    assert set(papers) == {w["title"] for w in [*SEARCH_HITS, CITED, CITING]}
    # Best first.
    assert review["papers"][-1]["title"] == "A Field Guide to the Mosses of Oregon"
    first = papers["Sparse Attention for Long Documents"]
    assert first["score"] == 9
    assert first["quote"] == "We show that sparse attention halves memory use."
    assert first["found_by"] == "search"
    assert first["doi"] == "10.1000/w1"
    assert papers["Efficient Transformers: A Survey"]["quote"] == ""  # not in the abstract
    # Found only through the relevant paper's references and the papers citing it.
    assert papers["Attention Is All You Need"]["found_by"] == "citations"
    assert papers["Longer Documents with Sparse Attention"]["found_by"] == "citations"
    assert any(f.startswith("cites:W1,") for f in services.filters())
    # The moss paper was not relevant, so its citations were not followed.
    assert not any(f.startswith("cites:W3,") for f in services.filters())

    stats = review["stats"]
    # 3 hits x 2 queries x (best match, most cited, and full text because so few were found).
    assert stats["sources"] == {"openalex": 18, "arxiv": 0}
    assert stats["failed"] == ["semantic_scholar"]
    assert "SEMANTIC_SCHOLAR_API_KEY" in stats["problems"]["semantic_scholar"]
    assert stats["unique"] == 3
    assert stats["from_citations"] == 2
    assert (review["relevant"], review["related"]) == (3, 1)
    assert stats["per_query"] == [9, 9]

    # Themes only name papers that were shown, each in one theme.
    assert review["themes"] == [{"name": "Sparse patterns", "summary": "s"}]
    assert sum(p["theme"] == "Sparse patterns" for p in review["papers"]) == 2

    # The screening saw the abstract and the criteria, never the model's memory.
    assert scripted.screens[0].criteria == ["Studies attention that scales to long inputs"]
    assert scripted.screens[0].candidates[0].abstract == ABSTRACT


def test_the_strongest_model_rates_only_the_best_and_more_when_asked(
    api: TestClient, scripted: ScriptedExplainer, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(CHECKED, "quick", (1, 1))
    scripted.two_passes = True
    review = run_review(api)
    # Everything found is read once; then one of each batch is read closely.
    assert [(len(s.candidates), s.closely) for s in scripted.screens] == [
        (3, False),
        (1, True),
        (2, False),
        (1, True),
    ]
    papers = {p["title"]: p for p in review["papers"]}
    assert len(papers) == 5  # nothing is left out for having only a first rating
    best = papers["Sparse Attention for Long Documents"]
    assert (best["score"], best["checked"]) == (9, True)
    survey = papers["Efficient Transformers: A Survey"]
    assert (survey["score"], survey["checked"]) == (4, False)
    assert survey["reason"] == "Broad survey."

    url = f"/api/v1/reviews/{review['id']}"
    log = api.get(f"{url}/export.csv?papers=all").text
    assert log.count(",checked,") == 2 and log.count(",first rating only,") == 3

    api.patch(f"{url}/papers/{survey['id']}", json={"decision": "keep"})
    asked = {"paper_ids": [survey["id"], best["id"], "unknown"]}
    checked = api.post(f"{url}/check", json=asked).json()
    assert {(p["title"], p["score"], p["checked"], p["decision"]) for p in checked} == {
        (best["title"], 9, True, None),
        (survey["title"], 5, True, "keep"),
    }
    # The one rated closely already was not paid for again.
    assert [c.title for c in scripted.screens[-1].candidates] == [survey["title"]]
    again = {p["id"]: p for p in api.get(url).json()["papers"]}
    assert (again[survey["id"]]["score"], again[survey["id"]]["checked"]) == (5, True)


def test_a_title_alone_never_makes_a_paper_relevant(
    api: TestClient,
    services: FakeServices,
    scripted: ScriptedExplainer,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    hits = [{**SEARCH_HITS[0], "abstract_inverted_index": None}, SEARCH_HITS[2]]
    monkeypatch.setattr("tests.test_reviews.SEARCH_HITS", hits)
    review = run_review(api)
    paper = next(p for p in review["papers"] if p["title"] == SEARCH_HITS[0]["title"])
    assert scripted.screens[0].candidates[0].abstract == ""
    assert paper["score"] == 6  # the model gave it 9
    assert (review["relevant"], review["related"]) == (0, 1)
    # Nor are its citations followed as if it answered the question.
    assert not any(f.startswith("cites:") for f in services.filters())
    # Keeping it is the reader's call, and brings it into the export.
    api.patch(f"/api/v1/reviews/{review['id']}/papers/{paper['id']}", json={"decision": "keep"})
    export = api.get(f"/api/v1/reviews/{review['id']}/export.bib").text
    assert SEARCH_HITS[0]["title"] in export.replace("{", "").replace("}", "")


def test_first_ratings_stand_when_the_closer_look_fails(
    api: TestClient, scripted: ScriptedExplainer
) -> None:
    scripted.two_passes = scripted.fail_checks = True
    review = run_review(api)
    assert review["status"] == "done"
    assert review["papers"][0]["score"] == 8
    assert not any(p["checked"] for p in review["papers"])
    url = f"/api/v1/reviews/{review['id']}/check"
    failed = api.post(url, json={"paper_ids": [review["papers"][0]["id"]]})
    assert failed.status_code == 502 and "rate limited" in failed.json()["detail"]


def test_a_review_keeps_what_was_rated_before_the_credits_ran_out(
    api: TestClient, scripted: ScriptedExplainer, services: FakeServices
) -> None:
    whole = run_review(api)
    assert "stopped" not in whole["stats"] and whole["stats"]["from_citations"]
    scripted.screens.clear()
    scripted.two_passes, scripted.credits = True, 1
    review = run_review(api)
    assert review["status"] == "done" and "ran out of credits" in review["stats"]["stopped"]
    assert review["stats"]["relevant"] and not review["stats"]["from_citations"]
    # With none left from the start there is nothing to keep.
    scripted.screens.clear()
    scripted.credits = 0
    review = run_review(api)
    assert review["status"] == "failed" and "ran out of credits" in review["error"]


def test_search_reports_each_service_as_it_goes(services: FakeServices) -> None:
    seen: list[dict[str, ServiceProgress]] = []
    asyncio.run(make_search(services).search(["one topic", "another"], (None, None), seen.append))
    openalex = [s["openalex"] for s in seen if "openalex" in s]
    assert {"one topic", "another"} <= {s.query for s in openalex}
    found = [s.found for s in openalex]
    assert found == sorted(found) and found[-1] == 18
    assert {name: s.state for name, s in seen[-1].items()} == {
        "openalex": "done",
        "arxiv": "done",
        "semantic_scholar": "failed",  # it never answered
    }


def test_a_running_review_says_how_many_abstracts_it_has_read(
    api: TestClient, scripted: ScriptedExplainer, monkeypatch: pytest.MonkeyPatch
) -> None:
    release = threading.Event()
    themes = scripted.map_themes

    async def held(request: ThemeRequest) -> ThemeDraft:
        while not release.is_set():
            await asyncio.sleep(0.01)
        return await themes(request)

    monkeypatch.setattr(scripted, "map_themes", held)
    created = api.post("/api/v1/reviews", json={"question": "Does sparse attention scale?"}).json()
    url = f"/api/v1/reviews/{created['id']}"
    for _ in range(200):
        review = api.get(url).json()
        if review["stage"] == "themes":
            break
        time.sleep(0.02)
    # The last batch was the two papers found through citations.
    assert (review["stats"]["read"], review["stats"]["to_read"]) == (2, 2)
    assert review["stats"]["services"]["semantic_scholar"]["state"] == "failed"
    release.set()
    for _ in range(200):
        review = api.get(url).json()
        if review["status"] != "running":
            break
        time.sleep(0.02)
    assert review["status"] == "done"
    assert "services" not in review["stats"]


def test_review_with_the_readers_own_searches_skips_planning(
    api: TestClient, services: FakeServices, scripted: ScriptedExplainer
) -> None:
    review = run_review(
        api,
        queries=["sparse attention, long: documents"],
        criteria=["Reports memory use"],
        year_from=2019,
        year_to=2021,
    )
    assert review["status"] == "done"
    assert scripted.plans == []
    assert review["queries"] == ["sparse attention, long: documents"]
    searches = [f for f in services.filters() if "search:" in f]
    # Filter syntax in the reader's words can't break the search apart.
    assert searches[0].startswith("title_and_abstract.search:sparse attention long documents,")
    assert all("publication_year:2019-2021" in f for f in searches)
    # Out of the year range: the 1998 and 2017 papers.
    # (2021 is the publisher's year for the first of the 2020 hits.)
    assert {p["year"] for p in review["papers"]} == {2020, 2021}


def test_review_fails_plainly_when_nothing_can_be_searched(
    api: TestClient, services: FakeServices
) -> None:
    services.openalex_down = True
    review = run_review(api)
    assert review["status"] == "failed"
    assert "didn't answer" in review["error"]
    assert review["papers"] == []


def test_review_says_when_citations_could_not_be_followed(
    api: TestClient, services: FakeServices
) -> None:
    services.allowance_ends_at_citations = True
    review = run_review(api)
    assert review["status"] == "done"
    assert set(review["stats"]["failed"]) == {"semantic_scholar", "openalex"}
    assert "OPENALEX_API_KEY" in review["stats"]["problems"]["openalex"]


def test_review_fails_plainly_when_nothing_can_be_rated(
    api: TestClient, scripted: ScriptedExplainer
) -> None:
    scripted.fail_screening = True
    review = run_review(api)
    assert review["status"] == "failed"
    assert "rate limited" in review["error"]


def test_decisions_exports_and_delete(api: TestClient) -> None:
    review = run_review(api)
    rid = review["id"]
    relevant = [p for p in review["papers"] if (p["score"] or 0) >= 7]
    keep, skip = relevant[0], relevant[1]

    # Before any decision, "kept" means the relevant papers.
    bib = api.get(f"/api/v1/reviews/{rid}/export.bib").text
    assert bib.count("\n  title = ") == 3

    assert (
        api.patch(f"/api/v1/reviews/{rid}/papers/{keep['id']}", json={"decision": "keep"}).json()[
            "decision"
        ]
        == "keep"
    )
    api.patch(f"/api/v1/reviews/{rid}/papers/{skip['id']}", json={"decision": "skip"})
    assert (
        api.patch(
            f"/api/v1/reviews/other/papers/{keep['id']}", json={"decision": "keep"}
        ).status_code
        == 404
    )
    assert (
        api.patch(
            f"/api/v1/reviews/{rid}/papers/{keep['id']}", json={"decision": "maybe"}
        ).status_code
        == 422
    )

    listed = api.get("/api/v1/reviews").json()
    assert [(r["id"], r["relevant"], r["related"], r["kept"]) for r in listed] == [(rid, 3, 1, 1)]

    bib = api.get(f"/api/v1/reviews/{rid}/export.bib")
    assert bib.text.count("\n  title = ") == 1 and keep["title"] in bib.text
    assert "attachment" in bib.headers["content-disposition"]
    ris_text = api.get(f"/api/v1/reviews/{rid}/export.ris?papers=relevant").text
    assert ris_text.count("TY  - JOUR") == 2 and skip["title"] not in ris_text
    sheet = api.get(f"/api/v1/reviews/{rid}/export.csv?papers=all").text
    assert len(sheet.strip().splitlines()) == 6 and "Mosses" in sheet

    # Undo a decision.
    assert (
        api.patch(f"/api/v1/reviews/{rid}/papers/{keep['id']}", json={"decision": None}).json()[
            "decision"
        ]
        is None
    )

    assert api.delete(f"/api/v1/reviews/{rid}").status_code == 204
    assert api.get(f"/api/v1/reviews/{rid}").status_code == 404
    assert api.get("/api/v1/reviews").json() == []


def test_a_review_is_listed_in_its_folder_and_moves_up_when_that_goes(api: TestClient) -> None:
    workspace = api.post("/api/v1/folders", json={"name": "Attention"}).json()["id"]
    inner = api.post("/api/v1/folders", json={"name": "Sparse", "parent_id": workspace}).json()[
        "id"
    ]
    review = run_review(api, folder_id=inner)
    address = f"/api/v1/reviews/{review['id']}"

    def folder() -> str | None:
        listed = api.get("/api/v1/reviews").json()[0]["folder_id"]
        assert listed == api.get(address).json()["folder_id"]
        return listed

    assert folder() == inner
    api.delete(f"/api/v1/folders/{inner}")
    assert folder() == workspace
    assert api.patch(address, json={"folder_id": None}).status_code == 204
    assert folder() is None
    assert api.patch(address, json={"folder_id": "gone"}).status_code == 404
    started = api.post(
        "/api/v1/reviews", json={"question": "sparse attention", "folder_id": "gone"}
    )
    assert started.status_code == 404


def test_relevant_papers_get_the_publishers_details(api: TestClient) -> None:
    """OpenAlex lists a group's members as the authors and leaves out the volume and pages."""
    review = run_review(api)
    papers = {p["title"]: p for p in review["papers"]}
    official = papers["Sparse Attention for Long Documents"]
    assert official["authors"] == ["{Long Document Collaboration}"]
    assert (official["venue"], official["year"]) == ("Journal of Tests", 2021)
    assert official["abstract"] == ABSTRACT  # the one the AI rated and quoted
    assert papers["Attention Is All You Need"]["authors"] == ["Ada Researcher"]
    bib = api.get(f"/api/v1/reviews/{review['id']}/export.bib").text
    assert "@article{long2021sparse," in bib
    assert "author = {{Long Document Collaboration}}" in bib
    assert "pages = {101--118}" in bib and "volume = {12}" in bib


def test_exports_follow_the_venue_when_the_only_doi_is_arxivs() -> None:
    rag: dict[str, Any] = {
        "title": "Retrieval-Augmented Generation",
        "authors": ["Patrick Lewis", "Olmo van den Akker"],
        "year": 2020,
        "venue": "Neural Information Processing Systems",
        "doi": "10.48550/arxiv.2005.11401",
        "arxiv_id": "2005.11401",
    }
    published = bibtex([rag])
    assert published.startswith("@inproceedings{lewis2020retrievalaugmented,")
    assert "booktitle = {Advances in Neural Information Processing Systems}" in published
    assert "arXiv preprint" not in published and "doi = " not in published
    assert "TY  - CPAPER" in ris([rag]) and "T2  - Advances in Neural" in ris([rag])
    preprint = bibtex([{**rag, "venue": "arXiv (Cornell University)"}])
    assert "journal = {arXiv preprint arXiv:2005.11401}" in preprint
    assert "TY  - UNPB" in ris([{**rag, "venue": None}])


def test_a_paper_added_to_the_library_is_marked(api: TestClient, importer: FakeImporter) -> None:
    review = run_review(api)
    target = next(
        p for p in review["papers"] if p["title"] == "Sparse Attention for Long Documents"
    )
    assert target["library_paper_id"] is None
    assert target["link"] == "https://doi.org/10.1000/w1"
    added = api.post("/api/v1/papers/import", json={"link": "2608.00001"}).json()
    again = api.get(f"/api/v1/reviews/{review['id']}").json()
    marked = next(p for p in again["papers"] if p["id"] == target["id"])
    assert marked["library_paper_id"] == added["id"]

    # Another workspace's paper is none of this one's: it can be added here too.
    one, two = (
        api.post("/api/v1/folders", json={"name": name}).json()["id"] for name in ("One", "Two")
    )
    api.patch(f"/api/v1/papers/{added['id']}", json={"folder_id": one})
    url = f"/api/v1/reviews/{review['id']}"
    for folder, owner in ((one, added["id"]), (two, None)):
        api.patch(url, json={"folder_id": folder})
        papers = api.get(url).json()["papers"]
        assert next(p for p in papers if p["id"] == target["id"])["library_paper_id"] == owner


def test_review_rejects_bad_input(api: TestClient) -> None:
    assert api.post("/api/v1/reviews", json={"question": "short"}).status_code == 422
    backwards = {"question": "Does sparse attention scale?", "year_from": 2024, "year_to": 2020}
    assert api.post("/api/v1/reviews", json=backwards).status_code == 422
    assert api.get("/api/v1/reviews/nope").status_code == 404


def test_demo_mode_runs_a_review_without_a_model(
    settings: Settings, services: FakeServices
) -> None:
    asyncio.run(_create_schema(settings.database_url))
    app = create_app(
        settings,
        explainer=DemoExplainer(),
        literature_search=make_search(services),
        crossref=make_crossref(services),
    )
    with TestClient(app) as client:
        review = run_review(client)
    assert review["status"] == "done", review["error"]
    top = review["papers"][0]
    assert top["reason"].startswith("(demo)")
    assert top["quote"] in ABSTRACT


def test_pool_merges_a_preprint_with_its_published_version() -> None:
    pool = CandidatePool()
    preprint = PaperMetadata(
        title="Attention Is All You Need",
        year=2017,
        doi="10.48550/arxiv.1706.03762",
        abstract="The dominant sequence transduction models...",
        citation_count=5,
    )
    published = PaperMetadata(
        title="Attention is all you need",
        year=2017,
        venue="NeurIPS",
        doi="10.5555/3295222",
        openalex_id="W1",
        citation_count=100,
    )
    pool.add(preprint, "arxiv", 1.0)
    merged = pool.add(published, "openalex", 0.5)
    assert len(pool) == 1
    assert merged.sources == {"arxiv", "openalex"} and merged.score == 1.5
    record = merged.record
    assert (record.venue, record.doi, record.arxiv_id) == (
        "NeurIPS",
        "10.5555/3295222",
        "1706.03762",
    )
    assert record.abstract and record.citation_count == 100
    # Same title, a decade apart: a different work.
    pool.add(PaperMetadata(title="Attention Is All You Need", year=2030), "openalex")
    assert len(pool) == 2
    # A short generic title never merges on the title alone.
    pool.add(PaperMetadata(title="Introduction", year=2020, doi="10.1/a"), "openalex")
    pool.add(PaperMetadata(title="Introduction", year=2020, doi="10.1/b"), "openalex")
    assert len(pool) == 4


def test_pool_joins_two_candidates_a_third_record_links() -> None:
    pool = CandidatePool()
    pool.add(PaperMetadata(title="One Paper Title Here", arxiv_id="2001.00001"), "arxiv", 1.0)
    pool.add(PaperMetadata(title="A Renamed Paper Title", doi="10.1/x"), "openalex", 1.0)
    pool.add(
        PaperMetadata(title="A Renamed Paper Title", arxiv_id="2001.00001", doi="10.1/x"), "s2"
    )
    assert len(pool) == 1
    assert pool.ranked()[0].sources == {"arxiv", "openalex", "s2"}


def test_central_papers_rank_higher() -> None:
    pool = CandidatePool()
    pool.add(PaperMetadata(title="A Peripheral Paper Here", openalex_id="W1"), "openalex", 1.0)
    pool.add(PaperMetadata(title="The Paper Everyone Cites", openalex_id="W2"), "openalex", 0.9)
    for n in range(3, 9):
        pool.add(
            PaperMetadata(
                title=f"Follow-up Study Number {n}", openalex_id=f"W{n}", references=("W2",)
            ),
            "openalex",
            0.1,
        )
    assert pool.ranked()[0].record.openalex_id == "W2"


def test_merge_keeps_the_better_linked_record() -> None:
    a = PaperMetadata(title="T", openalex_id="W1", citation_count=3, references=("W9",))
    b = PaperMetadata(title="T", openalex_id="W2", citation_count=50, references=("W8",))
    merged = merge_records(a, b)
    assert merged.openalex_id == "W2" and set(merged.references) == {"W8", "W9"}


def test_helpers() -> None:
    assert clean_queries(["  a  b ", "A B", ""], "the question") == ["a b"]
    assert clean_queries([], " the   question ") == ["the question"]
    assert checked_quote(ABSTRACT, "sparse attention halves memory use") != ""
    assert checked_quote(ABSTRACT, "sparse attention doubles memory use") == ""
    assert checked_quote(None, "anything at all here") == ""


def test_a_wrong_title_on_an_arxiv_id_is_corrected() -> None:
    """OpenAlex once gave a maths benchmark's record the title of someone's training runs."""
    entries = {
        "2110.14168": "Training Verifiers to Solve Math Word Problems",
        "2005.14165": "Language Models are Few-Shot Learners",
    }

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.params["id_list"] == "2110.14168,2005.14165"
        body = "".join(
            f"<entry><id>http://arxiv.org/abs/{i}v1</id><title>{t}</title>"
            f"<summary>Real abstract.</summary><published>2021-10-27T00:00:00Z</published>"
            f"<author><name>Real Author</name></author></entry>"
            for i, t in entries.items()
        )
        return httpx.Response(200, text=f'<feed xmlns="http://www.w3.org/2005/Atom">{body}</feed>')

    pool = CandidatePool()
    pool.add(PaperMetadata(title="Matched LoRA runs", arxiv_id="2110.14168"), "openalex")
    pool.add(
        PaperMetadata(title="Language Models are Few-Shot Learners.", arxiv_id="2005.14165"),
        "openalex",
    )
    pool.add(PaperMetadata(title="Published Elsewhere", doi="10.1/x"), "openalex")
    search = make_search(FakeServices())
    search._arxiv = ArxivProvider(
        httpx.AsyncClient(base_url="https://a.test", transport=httpx.MockTransport(handler))
    )
    found = pool.ranked()
    asyncio.run(search.confirm_arxiv(found))
    wrong, right, other = (c.record for c in found)
    assert wrong.title == entries["2110.14168"]
    assert (wrong.authors, wrong.abstract) == (("Real Author",), "Real abstract.")
    assert right.title.endswith("Learners.") and right.abstract is None
    assert other.title == "Published Elsewhere"


def test_datacite_settles_a_title_when_arxiv_does_not_answer() -> None:
    """OpenAlex has Linformer under the title of a paper that builds on it."""
    asked: list[httpx.URL] = []

    def datacite(request: httpx.Request) -> httpx.Response:
        asked.append(request.url)
        attributes = {
            "titles": [{"title": "Linformer: Self-Attention with Linear Complexity"}],
            "creators": [
                {"name": "Wang, Sinong", "givenName": "Sinong", "familyName": "Wang"},
                {"name": "A Collaboration"},
            ],
            "publicationYear": 2020,
            "descriptions": [{"description": "Low rank.", "descriptionType": "Abstract"}],
        }
        return httpx.Response(200, json={"data": {"attributes": attributes}})

    def client(answer: Callable[[httpx.Request], httpx.Response]) -> httpx.AsyncClient:
        return httpx.AsyncClient(base_url="https://a.test", transport=httpx.MockTransport(answer))

    pool = CandidatePool()
    pool.add(
        PaperMetadata(
            title="Conv-Linformer: Boosting Linformer's Performance with Convolution",
            arxiv_id="2006.04768",
            citation_count=2413,
        ),
        "openalex",
    )
    search = make_search(FakeServices())
    search._arxiv = ArxivProvider(client(lambda _: httpx.Response(429)), sleep=_no_sleep)
    search._datacite = DataCiteProvider(client(datacite))
    found = pool.ranked()
    asyncio.run(search.confirm_arxiv(found))
    record = found[0].record
    assert record.title == "Linformer: Self-Attention with Linear Complexity"
    assert record.authors == ("Sinong Wang", "A Collaboration")
    assert (record.year, record.abstract, record.citation_count) == (2020, "Low rank.", 2413)
    assert [url.path for url in asked] == ["/dois/10.48550/arxiv.2006.04768"]

    # Neither answers: the record stays as it was.
    search._datacite = DataCiteProvider(client(lambda _: httpx.Response(503)))
    found = [Candidate(PaperMetadata(title="As it was", arxiv_id="2006.04768"))]
    asyncio.run(search.confirm_arxiv(found))
    assert found[0].record.title == "As it was"


def test_retracted_papers_are_marked_and_not_followed(
    api: TestClient, services: FakeServices, monkeypatch: pytest.MonkeyPatch
) -> None:
    withdrawn = {**SEARCH_HITS[0], "is_retracted": True}
    monkeypatch.setitem(globals(), "SEARCH_HITS", [withdrawn, SEARCH_HITS[1]])
    review = run_review(api)
    assert {p["title"]: p["retracted"] for p in review["papers"]} == {
        "Sparse Attention for Long Documents": True,
        "Efficient Transformers: A Survey": False,
    }
    assert not any(f.startswith("cites:") for f in services.filters())
    sheet = api.get(f"/api/v1/reviews/{review['id']}/export.csv", params={"papers": "all"}).text
    assert sheet.splitlines()[1].count(",yes,") == 1
    # Publishers often mark the title before the flag is set.
    pool = CandidatePool()
    pool.add(PaperMetadata(title="A Trial of Something", doi="10.1/a", retracted=True), "openalex")
    pool.add(PaperMetadata(title="A Trial of Something", doi="10.1/a"), "semantic_scholar")
    assert pool.ranked()[0].record.retracted


def test_export_formats() -> None:
    records = [
        {
            "title": "The 50% Rule & Other_Stories",
            "authors": ["Ashish Vaswani", "Noam Shazeer"],
            "year": 2017,
            "arxiv_id": "1706.03762",
            "doi": "10.48550/arxiv.1706.03762",
        },
        {"title": "The 50% Rule Revisited", "authors": ["Ana Vaswani"], "year": 2017, "venue": "J"},
        {"title": "Talk", "authors": ["Bo Li"], "year": 2020, "venue": "Proceedings of the ACL"},
        {"title": "=cmd()", "authors": [], "year": None},
    ]
    text = bibtex(records)
    assert "@article{vaswani201750," in text and "@article{vaswani201750b," in text
    assert r"The 50\% Rule \& Other\_Stories" in text
    assert "author = {Ashish Vaswani and Noam Shazeer}" in text
    assert "journal = {arXiv preprint arXiv:1706.03762}" in text
    assert "@article{unknowncmd," in text
    assert "@inproceedings{li2020talk," in text and "booktitle = {Proceedings of the ACL}" in text
    assert ris(records).count("ER  - ") == 4 and "AU  - Noam Shazeer" in ris(records)
    sheet = screening_csv([{"record": r, "score": 8, "reason": "-1 reason"} for r in records])
    lines = sheet.splitlines()
    assert lines[0].startswith("title,authors,year")
    assert "'=cmd()" in lines[4] and "'-1 reason" in lines[1]


def test_openalex_works_without_a_key_and_reads_old_arxiv_ids() -> None:
    seen: list[httpx.URL] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.url)
        old = work(5, "An Old Paper")
        old["ids"] = {"arxiv": "https://arxiv.org/abs/hep-th/9901001v2"}
        return httpx.Response(200, json={"results": [old]})

    async def run() -> list[PaperMetadata]:
        client = httpx.AsyncClient(
            base_url="https://api.openalex.org", transport=httpx.MockTransport(handler)
        )
        provider = OpenAlexProvider(client, api_key=None, sleep=_no_sleep)
        return await provider.search_papers("AND graphs (OR) trees", most_cited=True)

    found = asyncio.run(run())
    assert found[0].arxiv_id == "hep-th/9901001"
    assert (found[0].openalex_id, found[0].citation_count) == ("W5", 10)
    assert "api_key" not in seen[0].params
    assert seen[0].params["sort"] == "cited_by_count:desc"
    # Operators in the reader's words are searched as words.
    assert "search:and graphs or trees," in seen[0].params["filter"]


def test_only_claude_with_a_key_works_overnight(api: TestClient) -> None:
    body = {"question": "Does sparse attention scale?", "overnight": True}
    assert api.post("/api/v1/reviews", json=body).status_code == 422
    assert api.get("/api/v1/ai/status").json()["can_wait"] is False


def test_an_overnight_review_goes_on_after_the_app_was_closed(
    settings: Settings, services: FakeServices, scripted: ScriptedExplainer
) -> None:
    async def prepare() -> None:
        await _create_schema(settings.database_url)
        engine = create_async_engine(settings.database_url)
        async with async_sessionmaker(engine)() as session:
            for review_id, overnight in (("night", True), ("day", False)):
                session.add(
                    LiteratureReview(
                        id=review_id,
                        question="Does sparse attention scale to long documents?",
                        depth="quick",
                        status="running",
                        overnight=overnight,
                    )
                )
            await session.commit()
        await engine.dispose()

    asyncio.run(prepare())
    app = create_app(
        settings,
        explainer=scripted,
        literature_search=make_search(services),
        crossref=make_crossref(services),
    )
    with TestClient(app) as client:
        for _ in range(200):
            night = client.get("/api/v1/reviews/night").json()
            if night["status"] != "running":
                break
            time.sleep(0.02)
        day = client.get("/api/v1/reviews/day").json()
    assert (night["status"], night["overnight"]) == ("done", True)
    assert night["papers"]
    assert day["status"] == "failed"


# What runs side by side ---------------------------------------------------------------------------


def found(title: str, abstract: str = ABSTRACT) -> Candidate:
    return Candidate(PaperMetadata(title=title, authors=("A",), year=2020, abstract=abstract))


def test_an_abstract_is_rated_once_and_again_only_when_it_changes() -> None:
    async def go() -> None:
        sent: list[list[str]] = []

        async def rate(batch: Any) -> list[Rated]:
            sent.append([c.record.title for c in batch])
            return [Rated(c, PaperRating(number=1, score=8, reason="")) for c in batch]

        ratings, read = FirstRatings(rate), []
        papers = [found(f"Paper {n}") for n in range(12)]
        ratings.begin(papers[:10])
        rated = await ratings.of(papers, read.append)
        assert [r.candidate for r in rated] == papers
        assert [len(batch) for batch in sent] == [10, 2]
        assert read[-1] == 12
        papers[3].record = papers[3].record.model_copy(update={"title": "Its real title"})
        rated = await ratings.of(papers, read.append)
        assert sent[2:] == [["Its real title"]] and rated[3].candidate is papers[3]

    asyncio.run(go())


def test_reading_starts_before_the_slowest_service_has_answered(
    api: TestClient, scripted: ScriptedExplainer, monkeypatch: pytest.MonkeyPatch
) -> None:
    """And a paper is not read twice because of it."""
    scripted.two_passes = True
    seen: list[int] = []

    async def slow(*_: Any, **__: Any) -> list[PaperMetadata]:
        for _ in range(200):
            if scripted.screens:
                break
            await asyncio.sleep(0.01)
        seen.append(len(scripted.screens))
        return []

    monkeypatch.setattr(ArxivProvider, "search_topic", slow)
    review = run_review(api)
    assert review["status"] == "done", review["error"]
    assert seen[0] == 1
    first = [c.title for s in scripted.screens if not s.closely for c in s.candidates]
    assert len(first) == len(set(first)) == 5


def test_a_paper_with_another_papers_title_is_rated_by_its_own(
    api: TestClient, scripted: ScriptedExplainer, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def corrected(_: Any, candidates: Any) -> None:
        for candidate in candidates:
            if "Sparse Attention for" in candidate.record.title:
                new = {"title": "Mosses of the North", "abstract": "On mosses."}
                candidate.record = candidate.record.model_copy(update=new)

    monkeypatch.setattr(LiteratureSearch, "confirm_arxiv", corrected)
    papers = {p["title"]: p["score"] for p in run_review(api)["papers"]}
    assert papers["Mosses of the North"] == 0
    assert "Sparse Attention for Long Documents" not in papers
