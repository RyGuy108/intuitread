"""How much one person can store on a hosted copy."""

# ruff: noqa: F401, F811

import shutil
from types import SimpleNamespace

import httpx2
import pytest
from fastapi.testclient import TestClient

from app.ai.base import OrganizeDraft, PaperSuggestion
from app.core.config import Settings
from app.main import create_app
from app.services import storage_room
from app.services.storage import PdfStorage
from tests.conftest import PAPER_PAGES, FakeImporter
from tests.pdf_factory import make_pdf
from tests.test_accounts import ADA, API, sign_in
from tests.test_hosting import HOSTED
from tests.test_organizer import (
    K,
    ManyPapers,
    ObligingExplainer,
    add,
    change,
    reading_map,
    tell,
)
from tests.test_organizer import ask as question
from tests.test_teams import Ask, Json, ask, lab
from tests.test_zotero import KEY, zclient

FULL = "GB of space for papers and pictures, and this paper doesn’t fit."


@pytest.fixture(autouse=True)
def room_on_the_disk(monkeypatch: pytest.MonkeyPatch) -> None:
    _disk(monkeypatch, free=100 * storage_room.GB)


def _disk(monkeypatch: pytest.MonkeyPatch, free: int) -> None:
    monkeypatch.setattr(shutil, "disk_usage", lambda _: SimpleNamespace(free=free))


def _pdf(name: str) -> bytes:
    return make_pdf([[f"A paper called {name}", "With a line of text."]])


def _upload(client: TestClient, name: str) -> httpx2.Response:
    found: httpx2.Response = client.post(
        f"{API}/papers/upload", files={"file": (f"{name}.pdf", _pdf(name), "application/pdf")}
    )
    return found


def _storage(client: TestClient) -> PdfStorage:
    storage: PdfStorage = client.app.state.storage  # type: ignore[attr-defined]
    return storage


def _room_for(client: TestClient, papers: float) -> None:
    _storage(client).per_person = int(len(_pdf("one")) * papers)


def test_only_a_hosted_copy_has_a_limit(settings: Settings) -> None:
    assert create_app(settings).state.storage.per_person is None
    hosted = settings.model_copy(update=HOSTED)
    assert create_app(hosted).state.storage.per_person == 5 * 1024**3


def test_a_full_library_takes_no_more_until_something_goes(client: TestClient) -> None:
    _room_for(client, 2.5)
    first = _upload(client, "one").json()["id"]
    assert _upload(client, "two").status_code == 201
    refused = _upload(client, "six")
    assert refused.status_code == 413 and FULL in refused.json()["detail"]
    assert "assistant" not in refused.json()["detail"]
    assert len(list(_storage(client).root.glob("*.pdf"))) == 2
    linked = client.post(f"{API}/papers/import", json={"link": "2001.00001"})
    assert linked.status_code == 413 and FULL in linked.json()["detail"]
    # Adding one that is there already is still answered with that one.
    assert _upload(client, "two").json()["already_in_library"]
    assert client.delete(f"{API}/papers/{first}").status_code == 204
    assert _upload(client, "six").status_code == 201


def test_nobody_fills_the_last_of_the_disk(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _disk(monkeypatch, free=storage_room.KEPT_FREE)
    assert _upload(client, "one").status_code == 201  # no limit on one's own computer
    _room_for(client, 100)
    refused = _upload(client, "two")
    assert refused.status_code == 413 and refused.json()["detail"] == storage_room.NO_ROOM


def test_zotero_stops_downloading_when_full(zclient: TestClient, importer: FakeImporter) -> None:
    _storage(zclient).per_person = int(len(make_pdf(PAPER_PAGES)) * 0.5)
    body = {"user_id": "42", "api_key": KEY}
    result = zclient.post(f"{API}/import/zotero", json=body).json()
    assert result["imported"] == [] and importer.links == []
    assert len(result["skipped"]) == 3 and all(FULL in s["reason"] for s in result["skipped"])


def test_each_member_has_room_of_their_own(client: TestClient, ask: Ask, lab: Json) -> None:
    storage = _storage(client)
    shared = max(file.stat().st_size for file in storage.root.glob("*.pdf"))
    storage.per_person = shared // 2
    refused = ask("POST", f"/team-papers/{lab['paper']}/open", status=413)
    assert FULL in refused["detail"]
    # Ada's own copy and the one the team got are one file, and only hers.
    storage.per_person = shared + len(_pdf("one")) + 10
    assert _upload(client, "one").status_code == 201
    sign_in(client, ADA)
    assert _upload(client, "two").status_code == 201
    assert _upload(client, "six").status_code == 413
    # Deleting her copy leaves the team's, which still takes up the space.
    ask("DELETE", f"/papers/{lab['ada_paper']}", status=204)
    assert _upload(client, "six").status_code == 413


class TestTheAssistant:
    @pytest.fixture
    def explainer(self) -> ObligingExplainer:
        return ObligingExplainer()

    @pytest.fixture
    def importer(self) -> ManyPapers:
        return ManyPapers()

    def test_what_it_deletes_still_counts(
        self, client: TestClient, explainer: ObligingExplainer
    ) -> None:
        _room_for(client, 1.5)
        _upload(client, "one")
        explainer.drafts = [OrganizeDraft(changes=[change(K.DELETE, "P1")], answer="Deleted.")]
        tell(client)
        assert client.get(f"{API}/papers").json() == []
        refused = _upload(client, "two")
        assert refused.status_code == 413 and "for 30 days" in refused.json()["detail"]

    def test_it_says_why_a_paper_was_not_added(
        self, client: TestClient, explainer: ObligingExplainer
    ) -> None:
        [paper] = add(client, "2001.00001")
        path = f"reading-maps/{reading_map(client, paper)}"
        explainer.suggest = [PaperSuggestion(title="Attention Is All You Need")]
        question(client, path, "What is missing?")
        _room_for(client, 0.1)
        explainer.drafts = [
            OrganizeDraft(changes=[change(K.ADD_TO_MAP, "S1", target="M1")], answer="Added.")
        ]
        problems = tell(client, path)["extra"]["changes"]["problems"]
        assert any(FULL in problem for problem in problems), problems
