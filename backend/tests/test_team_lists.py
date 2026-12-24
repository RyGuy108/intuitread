"""Reviews that a team screens together, and reading maps it follows."""

# Fixtures are imported from other test files, and pytest finds them by their names.
# ruff: noqa: F811

import csv
import io
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.db.models import TeamReviewPaper
from app.services.team_lists import split
from tests.test_accounts import ADA, API, BO, sign_in, sign_up, upload
from tests.test_reviews import api, run_review, scripted, services  # noqa: F401
from tests.test_teams import Ask, Json, ask, token_of  # noqa: F401


@pytest.fixture
def client(api: TestClient) -> TestClient:
    """The app with services that a review can search."""
    return api


@pytest.fixture
def lab(client: TestClient, ask: Ask) -> Json:
    """Ada's team with Bo in it, and a review of Ada's that they shared, with one paper kept.
    Ada is signed in."""
    ada = sign_up(client, ADA)["user"]["id"]
    team = ask("POST", "/teams", {"name": "Lab"})["id"]
    folder = ask("POST", f"/teams/{team}/folders", {"name": "Attention"})["id"]
    invited = ask("POST", f"/teams/{team}/invites", {"email": BO["email"]})
    bo = sign_up(client, BO | {"invitation": token_of(invited)})["user"]["id"]
    sign_in(client, ADA)
    own = run_review(client)
    ask("PATCH", f"/reviews/{own['id']}/papers/{own['papers'][0]['id']}", {"decision": "keep"})
    review = ask("POST", f"/team-folders/{folder}/reviews", {"review_id": own["id"]})
    return {"team": team, "folder": folder, "ada": ada, "bo": bo, "own": own, "review": review}


def said(paper: Json) -> dict[str, str]:
    return {call["name"]: call["decision"] for call in paper["calls"]}


def test_a_shared_review_shows_who_keeps_and_who_skips(
    client: TestClient,
    ask: Ask,
    lab: Json,
) -> None:
    review, at = lab["review"], f"/team-reviews/{lab['review']['id']}"
    # Best first; papers with the same rating may come in another order than in Ada's.
    assert {p["title"] for p in review["papers"]} == {p["title"] for p in lab["own"]["papers"]}
    assert [p["score"] for p in review["papers"]] == [p["score"] for p in lab["own"]["papers"]]
    assert (review["relevant"], review["related"], review["kept"]) == (3, 1, 1)
    assert said(review["papers"][0]) == {"Ada": "keep"}
    # Twice would split the screening in two.
    ask("POST", f"/team-folders/{lab['folder']}/reviews", {"review_id": lab["own"]["id"]},
        status=409)  # fmt: skip

    sign_in(client, BO)
    first, second = (p["id"] for p in review["papers"][:2])
    seen = ask("GET", at)["papers"][0]
    assert (seen["decision"], seen["verdict"], said(seen)) == (None, "keep", {"Ada": "keep"})
    disagreed = ask("PATCH", f"{at}/papers/{first}", {"decision": "skip"})
    assert disagreed["verdict"] == "split"
    assert said(disagreed) == {"Ada": "keep", "Bo": "skip"}
    ask("PATCH", f"{at}/papers/{second}", {"decision": "keep"})
    [listed] = ask("GET", f"/team-folders/{lab['folder']}/lists")["reviews"]
    assert (listed["kept"], listed["papers"], listed["shared_by_name"]) == (1, 5, "Ada")

    log = client.get(f"{API}{at}/export.csv", params={"papers": "all"}).text
    rows = list(csv.DictReader(io.StringIO(log)))
    assert [r["decision"] for r in rows[:3]] == ["Ada: keep; Bo: skip", "Bo: keep", ""]
    assert client.get(f"{API}{at}/export.bib").text.count("@") == 1

    # Ada's own review is as they left it, and Bo has none.
    ask("GET", f"/reviews/{lab['own']['id']}", status=404)
    sign_in(client, ADA)
    own = ask("GET", f"/reviews/{lab['own']['id']}")
    assert [p["decision"] for p in own["papers"][:2]] == ["keep", None]
    # Deleting it takes nothing from the team.
    ask("DELETE", f"/reviews/{lab['own']['id']}")
    assert said(ask("GET", at)["papers"][1]) == {"Bo": "keep"}
    assert ask("PATCH", f"{at}/papers/{first}", {"decision": None})["verdict"] == "skip"


def test_screening_is_split_between_people(
    client: TestClient,
    ask: Ask,
    lab: Json,
) -> None:
    at = f"/team-reviews/{lab['review']['id']}"
    both = [lab["ada"], lab["bo"]]
    shared = ask("POST", f"{at}/split", {"user_ids": both})
    # The paper Ada has kept stays with Ada; the one that was screened out goes to nobody.
    assert [len(p["assigned"]) for p in shared["papers"]] == [1, 1, 1, 1, 0]
    assert shared["papers"][0]["assigned"] == [lab["ada"]]
    counts = {s["name"]: (s["done"], s["total"]) for s in shared["screeners"]}
    assert counts == {"Ada": (1, 3), "Bo": (0, 1)}

    twice = ask("POST", f"{at}/split", {"user_ids": both, "readers": 2})
    assert all(set(p["assigned"]) == set(both) for p in twice["papers"][:4])
    [listed] = ask("GET", f"/team-folders/{lab['folder']}/lists")["reviews"]
    assert listed["left_for_me"] == 3
    ask("POST", f"{at}/split", {"user_ids": ["f" * 32]}, status=422)
    assert not any(p["assigned"] for p in ask("POST", f"{at}/split", {"user_ids": []})["papers"])

    # Someone who may only view the folder reads along.
    ask("PATCH", f"/team-folders/{lab['folder']}", {"access": "view"})
    ask("POST", f"{at}/split", {"user_ids": both}, status=422)
    sign_in(client, BO)
    paper = ask("GET", at)["papers"][0]["id"]
    ask("PATCH", f"{at}/papers/{paper}", {"decision": "keep"}, status=403)
    ask("POST", f"{at}/split", {"user_ids": both}, status=403)
    ask("DELETE", at, status=403)
    sign_in(client, ADA)
    ask("DELETE", at)
    ask("GET", at, status=404)


def test_the_papers_are_dealt_out_evenly() -> None:
    papers = [TeamReviewPaper(id=str(n), score=9 - n // 3, record={}) for n in range(12)]
    people = ["a", "b", "c"]
    once = split(papers, {}, people, 1)
    assert [sum(p in who for who in once.values()) for p in people] == [4, 4, 4]
    twice = split(papers, {}, people, 2)
    assert all(len(set(who)) == 2 for who in twice.values())
    assert [sum(p in who for who in twice.values()) for p in people] == [8, 8, 8]
    # What someone has screened already is theirs, and the rest is still even.
    done = {"0": {"a": "keep"}, "1": {"a": "skip"}, "2": {"b": "keep"}}
    again = split(papers, done, people, 1)
    assert [again[n] for n in "012"] == [["a"], ["a"], ["b"]]
    assert [sum(again[str(n)] == [p] for n in range(3, 12)) for p in people] == [3, 3, 3]


def test_a_shared_map_is_followed_in_ones_own_copies(
    client: TestClient,
    ask: Ask,
    lab: Json,
) -> None:
    first, second = upload(client, "First Steps in Attention"), upload(client, "Second Look")
    items: list[dict[str, Any]] = [
        {"paper_id": second, "reason": "Start here."},
        {"paper_id": first, "reason": "Then this."},
    ]
    own = ask("POST", "/reading-maps", {"topic": "Attention", "items": items})
    ask("PATCH", f"/papers/{second}", {"reading_status": "read"})
    shared = ask(
        "POST", f"/team-folders/{lab['folder']}/maps", {"map_id": own["id"], "with_pdf": True}
    )
    steps = [(p["title"], p["reason"], p["reading_status"]) for p in shared["papers"]]
    assert steps == [
        ("Second Look", "Start here.", "read"),
        ("First Steps in Attention", "Then this.", "not_started"),
    ]
    # Sharing a map shares its papers.
    assert len(ask("GET", f"/team-folders/{lab['folder']}/papers")) == 2

    sign_in(client, BO)
    at = f"/team-maps/{shared['id']}"
    steps_of_bo = ask("GET", at)["papers"]
    assert [p["reading_status"] for p in steps_of_bo] == [None, None]
    copy = ask("POST", f"/team-papers/{steps_of_bo[1]['id']}/open")["paper_id"]
    ask("PATCH", f"/papers/{copy}", {"reading_status": "read"})
    [listed] = ask("GET", f"/team-folders/{lab['folder']}/lists")["maps"]
    assert (listed["papers"], listed["read"]) == (2, 1)
    # A paper taken out of the folder leaves the map.
    ask("DELETE", f"/team-papers/{steps_of_bo[0]['id']}")
    assert [p["reason"] for p in ask("GET", at)["papers"]] == ["Then this."]
    ask("DELETE", at, status=403)
    sign_in(client, ADA)
    ask("DELETE", at)
    assert len(ask("GET", f"/team-folders/{lab['folder']}/papers")) == 1


def test_calls_stay_when_someone_leaves(
    client: TestClient,
    ask: Ask,
    lab: Json,
) -> None:
    at = f"/team-reviews/{lab['review']['id']}"
    ask("POST", f"{at}/split", {"user_ids": [lab["bo"]]})
    paper = lab["review"]["papers"][1]["id"]
    sign_in(client, BO)
    ask("PATCH", f"{at}/papers/{paper}", {"decision": "keep"})
    sign_in(client, ADA)
    ask("DELETE", f"/teams/{lab['team']}/members/{lab['bo']}")
    left = ask("GET", at)
    assert said(left["papers"][1]) == {"Bo": "keep"}
    assert [s["name"] for s in left["screeners"]] == ["Ada"]
    assert not any(p["assigned"] for p in left["papers"])
    sign_in(client, BO)
    ask("GET", at, status=404)
    ask("DELETE", f"/teams/{lab['team']}", status=404)
