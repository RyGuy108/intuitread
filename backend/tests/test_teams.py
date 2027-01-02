"""Teams: what members see of each other, and what stays private."""

import asyncio
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.core.config import AppEnvironment, Settings
from app.core.viewer import acting_as
from app.db.models import AICall, TeamMember, User
from app.domain.paper import PaperMetadata
from app.services.pdf_fetcher import PdfDownloadError
from app.services.plans import UsageOut, change_plan, month_so_far, this_month
from tests.conftest import FakeImporter, wait_for_details
from tests.pdf_factory import make_pdf
from tests.test_accounts import ADA, API, BO, sign_in, sign_up, upload
from tests.test_hosting import put_on_plan

CY = {"name": "Cy", "email": "cy@example.org", "password": "correct staple"}
RECT = {"x": 0.1, "y": 0.1, "w": 0.1, "h": 0.1}
Json = dict[str, Any]
Ask = Callable[..., Any]


@pytest.fixture
def ask(client: TestClient) -> Ask:
    def call(method: str, path: str, body: Any = None, *, status: int | None = None) -> Any:
        response = client.request(method, f"{API}{path}", json=body)
        if status is None:
            assert response.is_success, (path, response.text)
        else:
            assert response.status_code == status, (path, response.text)
        return response.json() if response.content else None

    return call


def token_of(invited: Json) -> str:
    return str(invited["link"].split("/join#")[1])


@pytest.fixture
def lab(client: TestClient, ask: Ask) -> Json:
    """Ada's team with Bo in it, and a folder with one paper, PDF included. Bo is signed in."""
    sign_up(client, ADA)
    paper = upload(client, "Sparse Attention for Long Documents")
    team = ask("POST", "/teams", {"name": "Lab"})
    folder = ask("POST", f"/teams/{team['id']}/folders", {"name": "Attention"})
    [shared] = ask(
        "POST",
        f"/team-folders/{folder['id']}/papers",
        {"paper_ids": [paper], "with_pdf": True},
    )
    invited = ask("POST", f"/teams/{team['id']}/invites", {"email": BO["email"]})
    ada = ask("GET", "/account")["user"]["id"]
    bo = sign_up(client, BO | {"invitation": token_of(invited)})["user"]["id"]
    return {
        "team": team["id"], "folder": folder["id"], "paper": shared["id"],
        "ada_paper": paper, "ada": ada, "bo": bo,
    }  # fmt: skip


# Getting in -------------------------------------------------------------------------------------


def test_teams_need_an_account(ask: Ask) -> None:
    assert ask("GET", "/teams") == []
    ask("POST", "/teams", {"name": "Lab"}, status=409)


def test_an_invitation_leads_into_the_team(client: TestClient, ask: Ask, lab: Json) -> None:
    [team] = ask("GET", "/teams")
    assert (team["name"], team["role"]) == ("Lab", "member")
    assert [m["name"] for m in team["members"]] == ["Ada", "Bo"]
    # What others use, and who is invited, is for owners.
    assert team["invites"] == [] and team["members"][0]["papers_this_month"] is None
    sign_in(client, ADA)
    [team] = ask("GET", "/teams")
    assert team["invites"] == [] and team["members"][1]["papers_this_month"] == 0


def test_someone_with_an_account_joins_with_it(client: TestClient, ask: Ask, lab: Json) -> None:
    sign_up(client, CY)
    sign_in(client, ADA)
    invited = ask("POST", f"/teams/{lab['team']}/invites", {"email": CY["email"]})
    token = {"token": token_of(invited)}
    shown = ask("POST", "/account/invitation", token)
    assert shown == {"email": "cy@example.org", "team": "Lab", "has_account": True}
    sign_in(client, BO)
    ask("POST", "/teams/join", token, status=403)
    sign_in(client, CY)
    assert ask("POST", "/teams/join", token)["name"] == "Lab"
    ask("POST", "/teams/join", token, status=404)


def test_a_withdrawn_invitation_is_no_use(client: TestClient, ask: Ask, lab: Json) -> None:
    sign_in(client, ADA)
    invited = ask("POST", f"/teams/{lab['team']}/invites", {"email": CY["email"]})
    [waiting] = ask("GET", "/teams")[0]["invites"]
    ask("DELETE", f"/teams/{lab['team']}/invites/{waiting['id']}")
    ask("POST", "/account/invitation", {"token": token_of(invited)}, status=404)


# Reading together -------------------------------------------------------------------------------


def test_each_member_reads_a_copy_of_their_own(client: TestClient, ask: Ask, lab: Json) -> None:
    [listed] = ask("GET", f"/team-folders/{lab['folder']}/papers")
    assert listed["added_by_name"] == "Ada" and listed["has_pdf"] and listed["paper_id"] is None
    assert ask("GET", "/papers") == []
    mine = ask("POST", f"/team-papers/{lab['paper']}/open")["paper_id"]
    assert mine != lab["ada_paper"]
    assert ask("POST", f"/team-papers/{lab['paper']}/open")["paper_id"] == mine
    [paper] = ask("GET", "/papers")
    assert paper["title"] == "Sparse Attention for Long Documents"
    pdf = client.get(f"{API}/papers/{mine}/pdf")
    ask("PATCH", f"/papers/{mine}", {"summary": "Bo's take", "reading_status": "read"})
    ask("GET", f"/papers/{lab['ada_paper']}", status=404)

    sign_in(client, ADA)
    adas = ask("GET", f"/papers/{lab['ada_paper']}")
    assert (adas["summary"], adas["reading_status"]) == ("", "not_started")
    assert client.get(f"{API}/papers/{lab['ada_paper']}/pdf").content == pdf.content


def test_each_member_has_a_workspace_for_the_team(client: TestClient, ask: Ask, lab: Json) -> None:

    def for_teams() -> list[Json]:
        return [f for f in ask("GET", "/folders") if f["name"] != "Unnamed workspace"]

    [workspace] = for_teams()
    assert (workspace["name"], workspace["team_id"]) == ("Lab", lab["team"])
    here = f"/folders/{workspace['id']}"
    ask("PATCH", here, {"name": "Mine"}, status=409)
    ask("DELETE", here, status=409)
    ask("PATCH", here, {"topic": "How do models reason?"})
    # A copy opened from the team goes there, out of the way of one's own papers.
    copy = ask("POST", f"/team-papers/{lab['paper']}/open")["paper_id"]
    assert ask("GET", f"/papers/{copy}")["folder_id"] == workspace["id"]

    sign_in(client, ADA)
    [hers] = for_teams()
    assert hers["id"] != workspace["id"] and hers["team_id"] == lab["team"]
    ask("PATCH", f"/teams/{lab['team']}", {"name": "Group"})
    assert for_teams()[0]["name"] == "Group"

    # After leaving, it is a workspace like any other, with what was in it.
    sign_in(client, BO)
    assert for_teams()[0]["name"] == "Group"
    ask("DELETE", f"/teams/{lab['team']}/members/{lab['bo']}")
    [kept] = for_teams()
    assert (kept["id"], kept["team_id"]) == (workspace["id"], None)
    assert ask("GET", f"/papers/{copy}")["folder_id"] == workspace["id"]
    ask("PATCH", here, {"name": "Mine"})
    sign_in(client, ADA)
    assert for_teams()[0]["team_id"] == lab["team"]
    ask("DELETE", f"/teams/{lab['team']}")
    assert [f["team_id"] for f in for_teams()] == [None]


def test_a_pdf_is_only_passed_on_when_its_owner_says_so(
    client: TestClient, ask: Ask, lab: Json
) -> None:
    sign_in(client, ADA)
    other = upload(client, "A Paywalled Study of Memory")
    [added] = ask("POST", f"/team-folders/{lab['folder']}/papers", {"paper_ids": [other]})
    assert added["has_pdf"] is False
    sign_in(client, BO)
    ask("POST", f"/team-papers/{added['id']}/open", status=409)
    assert ask("GET", f"/team-papers/{added['id']}")["team_paper"]["title"].startswith(
        "A Paywalled"
    )
    # Someone with a PDF of their own reads along.
    own = upload(client, "A Paywalled Study of Memory")
    assert ask("POST", f"/team-papers/{added['id']}/open")["paper_id"] == own


PREPRINT = ["A Preprint on Memory", "A sentence about attention in the paper."]
STAMP = "arXiv:2608.00001v2 [cs.CL] 2 Aug 2026"


def share_preprint(client: TestClient, ask: Ask, lab: Json) -> tuple[Json, bytes]:
    """Ada shares version 2 of a paper on arXiv, ticking the PDFs too. Bo is signed in."""
    sign_in(client, ADA)
    pdf = make_pdf([[STAMP, *PREPRINT]], title=PREPRINT[0])
    made = client.post(f"{API}/papers/upload", files={"file": ("a.pdf", pdf, "application/pdf")})
    paper = made.json()["id"]
    wait_for_details(client, paper)
    ask("PATCH", f"/papers/{paper}", {"title": PREPRINT[0], "arxiv_id": "2608.00001"})
    note = ask(
        "POST",
        f"/papers/{paper}/highlights",
        {"page_number": 1, "rects": [RECT], "quote": "attention", "note": "Look here"},
    )
    papers = f"/team-folders/{lab['folder']}/papers"
    [shared] = ask("POST", papers, {"paper_ids": [paper], "with_pdf": True})
    ask("POST", f"/team-papers/{shared['id']}/notes", {"kind": "highlight", "note_id": note["id"]})
    sign_in(client, BO)
    return shared, pdf


def test_a_paper_on_arxiv_comes_from_there(
    client: TestClient, ask: Ask, lab: Json, importer: FakeImporter, settings: Settings
) -> None:
    before = {path for path in settings.storage_dir.rglob("*.pdf")}
    shared, pdf = share_preprint(client, ask, lab)
    assert shared["has_pdf"]
    # Only Ada's own upload was stored, though Ada ticked the box: the team keeps no PDF.
    assert len({path for path in settings.storage_dir.rglob("*.pdf")} - before) == 1

    # arXiv made the PDF anew: another file, but the same pages.
    importer.on_arxiv = make_pdf([[STAMP, *PREPRINT]], title="Made anew")
    assert importer.on_arxiv != pdf
    mine = ask("POST", f"/team-papers/{shared['id']}/open")["paper_id"]
    assert importer.from_arxiv == ["2608.00001v2"]
    assert client.get(f"{API}/papers/{mine}/pdf").content == importer.on_arxiv
    assert ask("GET", f"/papers/{mine}")["title"] == PREPRINT[0]
    [note] = ask("GET", f"/team-papers/{shared['id']}")["notes"]
    assert note["rects"] == [RECT]
    # The second time it is there.
    assert ask("POST", f"/team-papers/{shared['id']}/open")["paper_id"] == mine
    assert len(importer.from_arxiv) == 1


def test_notes_are_not_placed_on_another_version(
    client: TestClient, ask: Ask, lab: Json, importer: FakeImporter
) -> None:
    shared, _ = share_preprint(client, ask, lab)
    importer.on_arxiv = make_pdf([[*PREPRINT, "A sentence that is new."]])
    ask("POST", f"/team-papers/{shared['id']}/open")
    [note] = ask("GET", f"/team-papers/{shared['id']}")["notes"]
    assert note["text"] == "Look here" and note["rects"] == []


@pytest.mark.parametrize("answer", [PdfDownloadError("HTTP 429"), b"%PDF-1.4 cut short"])
def test_a_download_from_arxiv_that_fails_can_be_tried_again(
    client: TestClient, ask: Ask, lab: Json, importer: FakeImporter, answer: bytes | Exception
) -> None:
    shared, pdf = share_preprint(client, ask, lab)
    importer.on_arxiv = answer
    failed = ask("POST", f"/team-papers/{shared['id']}/open", status=502)
    assert "could not be downloaded from arXiv. Try again in a minute" in failed["detail"]
    assert ask("GET", "/papers") == []
    importer.on_arxiv = pdf
    ask("POST", f"/team-papers/{shared['id']}/open")


def test_someone_who_has_the_paper_downloads_nothing(
    client: TestClient, ask: Ask, lab: Json, importer: FakeImporter
) -> None:
    shared, _ = share_preprint(client, ask, lab)
    own = client.post(
        f"{API}/papers/upload",
        files={"file": ("b.pdf", make_pdf([PREPRINT]), "application/pdf")},
    ).json()["id"]
    wait_for_details(client, own)
    ask("PATCH", f"/papers/{own}", {"title": PREPRINT[0], "arxiv_id": "2608.00001"})
    assert ask("POST", f"/team-papers/{shared['id']}/open")["paper_id"] == own
    assert importer.from_arxiv == []


def test_notes_are_private_until_shared(client: TestClient, ask: Ask, lab: Json) -> None:
    sign_in(client, ADA)
    at = f"/papers/{lab['ada_paper']}"
    mark = {"page_number": 1, "rects": [RECT], "quote": "attention"}
    secret = ask("POST", f"{at}/highlights", mark | {"note": "secret"})
    shown = ask("POST", f"{at}/highlights", mark | {"note": "look here"})
    [answered] = [
        m for m in ask("POST", f"{at}/chat", {"question": "What is it?", "level": "grad"})
        if m["role"] == "assistant"
    ]  # fmt: skip
    ask("PATCH", at, {"summary": "Ada's summary"})

    sign_in(client, BO)
    assert ask("GET", f"/team-papers/{lab['paper']}")["notes"] == []

    sign_in(client, ADA)
    for kind, note_id in (
        ("highlight", shown["id"]),
        ("answer", answered["id"]),
        ("summary", lab["ada_paper"]),
    ):
        ask("POST", f"/team-papers/{lab['paper']}/notes", {"kind": kind, "note_id": note_id})
    ask("PATCH", f"/highlights/{shown['id']}", {"note": "look here, now"})

    sign_in(client, BO)
    mine = ask("POST", f"/team-papers/{lab['paper']}/open")["paper_id"]
    [here] = ask("GET", f"/papers/{mine}/teams")
    notes = {n["kind"]: n for n in here["notes"]}
    assert "secret" not in str(here) and secret["id"] not in str(here)
    assert notes["highlight"]["text"] == "look here, now"
    assert (notes["highlight"]["name"], notes["highlight"]["mine"]) == ("Ada", False)
    assert notes["highlight"]["rects"] == [RECT]
    assert notes["summary"]["text"] == "Ada's summary"
    assert notes["answer"]["question"] == "What is it?"
    # They are for reading, and can be answered.
    ask("PATCH", f"/highlights/{shown['id']}", {"note": "changed"}, status=404)
    ask("DELETE", f"/shared-notes/{notes['highlight']['id']}", status=403)
    ask("POST", f"/shared-notes/{notes['highlight']['id']}/replies", {"text": "I agree"})

    sign_in(client, ADA)
    [here] = ask("GET", f"{at}/teams")
    [reply] = here["notes"][0]["replies"]
    assert (reply["name"], reply["text"], reply["mine"]) == ("Bo", "I agree", False)
    ask("DELETE", f"/highlights/{shown['id']}")
    ask("DELETE", f"/shared-notes/{notes['summary']['id']}")
    sign_in(client, BO)
    assert [n["kind"] for n in ask("GET", f"/papers/{mine}/teams")[0]["notes"]] == ["answer"]


def test_a_correction_reaches_everyone(client: TestClient, ask: Ask, lab: Json) -> None:
    mine = ask("POST", f"/team-papers/{lab['paper']}/open")["paper_id"]
    ask("PATCH", f"/papers/{mine}", {"venue": "My own venue", "cite_key": "mykey", "summary": "Bo"})
    at = f"/team-papers/{lab['paper']}"
    fixed = {"authors": ["R. Child"], "year": 2019, "venue": "ICLR", "doi": "doi:10.1/ABC"}
    corrected = ask("PATCH", at, fixed | {"cite_key": "child19"})
    assert (corrected["year"], corrected["venue"]) == (2019, "ICLR")
    assert corrected["details_source"] == "manual"
    [listed] = ask("GET", f"/team-folders/{lab['folder']}/papers")
    assert (listed["doi"], listed["cite_key"]) == ("10.1/abc", "child19")
    # What Bo changed on their own copy stays.
    own = ask("GET", f"/papers/{mine}")
    assert (own["year"], own["venue"], own["cite_key"]) == (2019, "My own venue", "mykey")

    sign_in(client, ADA)
    hers = ask("GET", f"/papers/{lab['ada_paper']}")
    assert (hers["authors"], hers["venue"], hers["cite_key"]) == (["R. Child"], "ICLR", "child19")
    assert hers["summary"] == ""
    ask("PATCH", f"/team-folders/{lab['folder']}", {"access": "view"})
    sign_in(client, BO)
    ask("PATCH", at, {"year": 1999}, status=403)


def test_details_found_after_sharing_reach_the_team(
    client: TestClient, ask: Ask, lab: Json
) -> None:
    release = asyncio.Event()

    async def slow(data: bytes) -> PaperMetadata:
        await release.wait()
        return PaperMetadata(title="Long Documents", venue="ICLR", source="crossref")

    client.app.state.details._identify = slow  # type: ignore[attr-defined]
    paper = upload(client, "A Title Off the Page")
    papers = f"/team-folders/{lab['folder']}/papers"
    ask("POST", papers, {"paper_ids": [paper], "with_pdf": True})
    client.portal.call(release.set)  # type: ignore[union-attr]
    wait_for_details(client, paper)
    assert ("Long Documents", "ICLR") in [(p["title"], p["venue"]) for p in ask("GET", papers)]


def test_only_ones_own_notes_on_that_paper_can_be_shared(
    client: TestClient, ask: Ask, lab: Json
) -> None:
    sign_in(client, ADA)
    body = {"page_number": 1, "y": 0.5, "text": "hers"}
    hers = ask("POST", f"/papers/{lab['ada_paper']}/margin-notes", body)
    other = upload(client, "Another Paper of Ada's Altogether")
    elsewhere = ask("POST", f"/papers/{other}/margin-notes", body)
    share = f"/team-papers/{lab['paper']}/notes"
    ask("POST", share, {"kind": "margin_note", "note_id": elsewhere["id"]}, status=404)
    ask("POST", share, {"kind": "summary", "note_id": other}, status=404)
    sign_in(client, BO)
    ask("POST", share, {"kind": "margin_note", "note_id": hers["id"]}, status=404)
    ask("POST", f"/team-papers/{lab['paper']}/open")
    ask("POST", share, {"kind": "margin_note", "note_id": hers["id"]}, status=404)
    ask("POST", share, {"kind": "summary", "note_id": lab["ada_paper"]}, status=404)


# Who may do what --------------------------------------------------------------------------------


def test_who_can_change_a_folder(client: TestClient, ask: Ask, lab: Json) -> None:
    own = upload(client, "Bo Has Own Work on Attention")
    folder = f"/team-folders/{lab['folder']}"
    [added] = ask("POST", f"{folder}/papers", {"paper_ids": [own], "with_pdf": True})
    ask("PATCH", folder, {"access": "view"}, status=403)
    ask("DELETE", folder, status=403)

    sign_in(client, ADA)
    ask("PATCH", folder, {"access": "view"})
    sign_in(client, BO)
    ask("POST", f"{folder}/papers", {"paper_ids": [own]}, status=403)
    ask("DELETE", f"/team-papers/{added['id']}", status=403)

    sign_in(client, ADA)
    changed = ask("PATCH", folder, {"people": {lab["bo"]: "edit", "nobody": "edit"}})
    assert changed["people"] == {lab["bo"]: "edit"}
    sign_in(client, BO)
    ask("DELETE", f"/team-papers/{added['id']}")
    assert [p["id"] for p in ask("GET", "/papers")] == [own]


def test_members_cannot_run_the_team(client: TestClient, ask: Ask, lab: Json) -> None:
    team = f"/teams/{lab['team']}"
    ask("PATCH", team, {"name": "Mine"}, status=403)
    ask("DELETE", team, status=403)
    ask("POST", f"{team}/invites", {"email": CY["email"]}, status=403)
    ask("PATCH", f"{team}/members/{lab['bo']}", {"role": "owner"}, status=403)
    ask("DELETE", f"{team}/members/{lab['ada']}", status=403)


def test_leaving_takes_ones_notes_along(client: TestClient, ask: Ask, lab: Json) -> None:
    mine = ask("POST", f"/team-papers/{lab['paper']}/open")["paper_id"]
    ask("PATCH", f"/papers/{mine}", {"summary": "Bo's take"})
    ask("POST", f"/team-papers/{lab['paper']}/notes", {"kind": "summary", "note_id": mine})
    ask("DELETE", f"/teams/{lab['team']}/members/{lab['bo']}")
    assert ask("GET", "/teams") == [] and ask("GET", f"/papers/{mine}/teams") == []
    ask("GET", f"/team-papers/{lab['paper']}", status=404)
    assert ask("GET", f"/papers/{mine}")["summary"] == "Bo's take"

    sign_in(client, ADA)
    assert ask("GET", f"/team-papers/{lab['paper']}")["notes"] == []
    # Nobody else could run it.
    ask("DELETE", f"/teams/{lab['team']}/members/{lab['ada']}", status=409)
    ask("PATCH", f"/teams/{lab['team']}/members/{lab['ada']}", {"role": "member"}, status=409)


def test_notes_stay_when_their_writer_chose_that(client: TestClient, ask: Ask, lab: Json) -> None:
    mine = ask("POST", f"/team-papers/{lab['paper']}/open")["paper_id"]
    body = {"page_number": 1, "rects": [RECT], "quote": "attention", "note": "key idea"}
    mark = ask("POST", f"/papers/{mine}/highlights", body)
    ask("POST", f"/papers/{mine}/highlights", body | {"note": "secret"})
    share = {"kind": "highlight", "note_id": mark["id"]}
    ask("POST", f"/team-papers/{lab['paper']}/notes", share)
    assert ask("GET", "/teams")[0]["leaves_notes"] is False
    assert ask("PUT", f"/teams/{lab['team']}/leaves-notes", {"leaves_notes": True})["leaves_notes"]
    ask("DELETE", f"/teams/{lab['team']}/members/{lab['bo']}")
    # What Bo does with the original is no longer seen.
    ask("PATCH", f"/highlights/{mark['id']}", {"note": "changed later"})
    ask("GET", f"/team-papers/{lab['paper']}", status=404)

    sign_in(client, ADA)
    here = ask("GET", f"/team-papers/{lab['paper']}")
    [note] = here["notes"]
    assert (note["text"], note["name"], note["kept"]) == ("key idea", "Bo", True)
    assert note["rects"] == [RECT] and note["can_remove"] and not note["mine"]
    assert here["team_paper"]["notes_by"] == ["Bo"]
    ask("POST", f"/shared-notes/{note['id']}/replies", {"text": "Still true"})
    link = ask("POST", f"/teams/{lab['team']}/invites", {"email": BO["email"]})

    # Back in the team, Bo can share the note itself again.
    sign_in(client, BO)
    ask("POST", "/teams/join", {"token": token_of(link)})
    ask("POST", f"/team-papers/{lab['paper']}/open")
    [note] = ask("POST", f"/team-papers/{lab['paper']}/notes", share)["notes"]
    assert (note["text"], note["kept"], len(note["replies"])) == ("changed later", False, 1)

    # An account that is deleted leaves the copy without its name.
    ask("PUT", f"/teams/{lab['team']}/leaves-notes", {"leaves_notes": True})
    ask("POST", "/account/delete", {"password": BO["password"]})
    sign_in(client, ADA)
    [note] = ask("GET", f"/team-papers/{lab['paper']}")["notes"]
    assert (note["text"], note["name"]) == ("changed later", "Former member")
    assert ask("DELETE", f"/shared-notes/{note['id']}")["notes"] == []


def test_a_cited_work_a_teammate_has_notes_on(client: TestClient, ask: Ask, lab: Json) -> None:
    entry = "[1] A. Child. Sparse Attention for Long Documents. 2019."
    sign_in(client, ADA)
    ada_other = upload(client, "A Study That Cites Another")

    def marked() -> Any:
        at = f"/papers/{ada_other}/references"
        [one] = ask("POST", at, {"references": [entry]})
        return one["team_notes"]

    assert marked() == []
    ada_note = {"kind": "summary", "note_id": lab["ada_paper"]}
    ask("PATCH", f"/papers/{lab['ada_paper']}", {"summary": "Ada's own"})
    ask("POST", f"/team-papers/{lab['paper']}/notes", ada_note)
    assert marked() == []  # one's own notes are no news

    sign_in(client, BO)
    mine = ask("POST", f"/team-papers/{lab['paper']}/open")["paper_id"]
    ask("PATCH", f"/papers/{mine}", {"summary": "Bo's take", "reading_status": "read"})
    sign_in(client, ADA)
    assert marked() == []  # that Bo read it is not told
    sign_in(client, BO)
    ask("POST", f"/team-papers/{lab['paper']}/notes", {"kind": "summary", "note_id": mine})
    sign_in(client, ADA)
    [on] = marked()
    assert (on["names"], on["notes"], on["team_name"]) == (["Bo"], 1, "Lab")
    assert (on["team_paper_id"], on["folder_id"]) == (lab["paper"], lab["folder"])

    # Someone in no team with them sees nothing.
    sign_up(client, CY)
    theirs = upload(client, "Another Study Citing Things")
    [one] = ask("POST", f"/papers/{theirs}/references", {"references": [entry]})
    assert one["team_notes"] == []


def test_a_paper_says_why_it_matters(client: TestClient, ask: Ask, lab: Json) -> None:
    at = f"/team-papers/{lab['paper']}"
    assert ask("PUT", f"{at}/why", {"why": " Our baseline "})["why"] == "Our baseline"
    sign_in(client, ADA)
    again = {"paper_ids": [lab["ada_paper"]], "why": "Something else"}
    [paper] = ask("POST", f"/team-folders/{lab['folder']}/papers", again)
    assert paper["why"] == "Our baseline"
    ask("PATCH", f"/team-folders/{lab['folder']}", {"access": "view"})
    sign_in(client, BO)
    ask("PUT", f"{at}/why", {"why": "No"}, status=403)


def test_deleting_a_team_leaves_everyone_their_papers(
    client: TestClient, ask: Ask, lab: Json
) -> None:
    mine = ask("POST", f"/team-papers/{lab['paper']}/open")["paper_id"]
    root = client.app.state.settings.storage_dir  # type: ignore[attr-defined]
    assert len(list(root.glob("*.pdf"))) == 3
    sign_in(client, ADA)
    ask("DELETE", f"/teams/{lab['team']}")
    assert len(list(root.glob("*.pdf"))) == 2
    assert client.get(f"{API}/papers/{lab['ada_paper']}/pdf").status_code == 200
    sign_in(client, BO)
    assert client.get(f"{API}/papers/{mine}/pdf").status_code == 200


def test_an_only_owner_cannot_delete_their_account(client: TestClient, ask: Ask, lab: Json) -> None:
    team = ask("POST", "/teams", {"name": "Bo's"})
    password = {"password": BO["password"]}
    ask("POST", "/account/delete", password, status=409)
    ask("DELETE", f"/teams/{team['id']}")
    ask("POST", "/account/delete", password)
    sign_in(client, ADA)
    assert [m["name"] for m in ask("GET", "/teams")[0]["members"]] == ["Ada"]


def test_merging_copies_keeps_what_is_shared(client: TestClient, ask: Ask, lab: Json) -> None:
    mine = ask("POST", f"/team-papers/{lab['paper']}/open")["paper_id"]
    ask("PATCH", f"/papers/{mine}", {"summary": "Bo's take"})
    ask("POST", f"/team-papers/{lab['paper']}/notes", {"kind": "summary", "note_id": mine})
    pdf = client.get(f"{API}/papers/{mine}/pdf").content
    second = client.post(
        f"{API}/papers/upload",
        files={"file": ("b.pdf", pdf, "application/pdf")},
        data={"allow_duplicate": "true"},
    ).json()["id"]
    ask("POST", "/duplicates/merge", {"keep_id": second, "merge_ids": [mine]})
    [here] = ask("GET", f"/papers/{second}/teams")
    assert [(n["text"], n["note_id"]) for n in here["notes"]] == [("Bo's take", second)]


def test_a_team_on_the_team_plan_shares_its_allowance(
    client: TestClient, ask: Ask, lab: Json
) -> None:
    put_on_plan(client, lab["ada"], "team")
    sign_in(client, ADA)
    ask("PUT", f"/teams/{lab['team']}/members/{lab['bo']}/ai", {"uses_ai": True})
    client.app.state.settings.app_env = AppEnvironment.PRODUCTION  # type: ignore[attr-defined]
    token = client.cookies["intuitread_session"]
    usage = client.get(
        f"{API}/account/usage", headers={"Cookie": f"intuitread_session={token}"}
    ).json()
    assert (usage["plan"], usage["papers_included"], usage["people"]) == ("Team Pro", 300, 2)
    put_on_plan(client, lab["ada"], "team_plus")
    usage = client.get(
        f"{API}/account/usage", headers={"Cookie": f"intuitread_session={token}"}
    ).json()
    assert (usage["plan"], usage["papers_included"], usage["people"]) == ("Team Plus", 70, 2)


def test_only_members_who_use_ai_are_on_the_teams_plan(
    client: TestClient, ask: Ask, lab: Json
) -> None:
    state = client.app.state  # type: ignore[attr-defined]
    ai = f"/teams/{lab['team']}/members/{lab['bo']}/ai"

    async def usage(who: str) -> UsageOut:
        settings = Settings(app_env=AppEnvironment.PRODUCTION)
        async with state.session_factory() as session:
            with acting_as(lab[who]):
                return await month_so_far(session, settings)

    async def spend(who: str, usd: float) -> None:
        async with state.session_factory() as session:
            with acting_as(lab[who]):
                session.add(
                    AICall(
                        task="chat",
                        model="m",
                        input_tokens=0,
                        output_tokens=0,
                        cache_write_5m_tokens=0,
                        cache_write_1h_tokens=0,
                        cache_read_tokens=0,
                        cost_usd=usd,
                    )
                )
                await session.commit()

    # A team that shares no plan has nobody to pay for.
    assert [m["uses_ai"] for m in ask("GET", "/teams")[0]["members"]] == [None, None]
    ask("PUT", ai, {"uses_ai": True}, status=403)
    put_on_plan(client, lab["ada"], "team")
    assert [m["uses_ai"] for m in ask("GET", "/teams")[0]["members"]] == [True, False]

    bo, ada = asyncio.run(usage("bo")), asyncio.run(usage("ada"))
    assert (bo.plan, bo.people, ada.plan, ada.people, ada.included) == (
        "Free",
        1,
        "Team Pro",
        1,
        4500,
    )

    sign_in(client, ADA)
    ask("PUT", ai, {"uses_ai": True})
    asyncio.run(spend("bo", 30.0))
    ada = asyncio.run(usage("ada"))
    assert (ada.people, ada.included, ada.used) == (2, 9000, 3000)

    # The place is paid for until the month ends, with what was used of it, and gives nobody a
    # second allowance.
    ask("PUT", ai, {"uses_ai": False})
    bo, ada = asyncio.run(usage("bo")), asyncio.run(usage("ada"))
    assert (bo.plan, ada.people, ada.included, ada.used) == ("Free", 1, 9000, 3000)
    ask("PUT", ai, {"uses_ai": True})
    ada = asyncio.run(usage("ada"))
    assert (ada.included, ada.used) == (9000, 3000)
    ask("DELETE", f"/teams/{lab['team']}/members/{lab['bo']}")
    ada = asyncio.run(usage("ada"))
    assert (ada.people, ada.included, ada.used) == (1, 9000, 3000)
    ask("PUT", f"/teams/{lab['team']}/members/{lab['ada']}/ai", {"uses_ai": False}, status=409)


def test_a_team_on_the_team_plan_has_the_months_of_its_owners_plan(
    client: TestClient, ask: Ask, lab: Json
) -> None:
    state = client.app.state  # type: ignore[attr-defined]
    joined = datetime.now(UTC) - timedelta(days=10)

    async def change() -> None:
        async with state.session_factory() as session:
            change_plan(await session.get_one(User, lab["ada"]), "team", joined)
            change_plan(await session.get_one(User, lab["bo"]), "pro", joined - timedelta(days=3))
            (await session.get_one(TeamMember, (lab["team"], lab["bo"]))).uses_ai = True
            await session.commit()

    async def shares() -> list[datetime]:
        async with state.session_factory() as session:
            found = []
            for user_id in (lab["ada"], lab["bo"]):
                with acting_as(user_id):
                    found.append((await this_month(session))[0])
            return found

    asyncio.run(change())
    assert asyncio.run(shares()) == [joined, joined]
