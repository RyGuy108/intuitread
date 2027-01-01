"""Accounts, and that one person never sees what is another's."""

import asyncio
import re
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.config import AccountsMode, AppEnvironment
from app.core.viewer import LOCAL_USER_ID, acting_as
from app.db.models import LiteratureReview, Paper, ReviewPaper, User
from app.services.accounts import Accounts
from tests.pdf_factory import make_pdf

API = "/api/v1"
ADA = {"name": "Ada", "email": "Ada@Example.org ", "password": "correct horse"}
BO = {"name": "Bo", "email": "bo@example.org", "password": "battery staple"}


def sign_up(client: TestClient, who: dict[str, str]) -> dict[str, Any]:
    client.cookies.clear()
    made = client.post(f"{API}/account/sign-up", json=who)
    assert made.status_code == 201, made.text
    found: dict[str, Any] = made.json()
    return found


def sign_in(client: TestClient, who: dict[str, str]) -> None:
    client.cookies.clear()
    credentials = {"email": who["email"], "password": who["password"]}
    assert client.post(f"{API}/account/sign-in", json=credentials).status_code == 200


def upload(client: TestClient, title: str) -> str:
    pdf = make_pdf([[title, "A sentence about attention in the paper."]], title=title)
    made = client.post(f"{API}/papers/upload", files={"file": ("a.pdf", pdf, "application/pdf")})
    assert made.status_code == 201, made.text
    paper_id: str = made.json()["id"]
    return paper_id


# Making an account ------------------------------------------------------------------------------


def test_without_accounts_nothing_changes(client: TestClient, paper_id: str) -> None:
    state = client.get(f"{API}/account").json()
    assert (state["on"], state["user"], state["takes_over"]) == (False, None, True)
    assert [p["id"] for p in client.get(f"{API}/papers").json()] == [paper_id]


def test_the_first_account_takes_over_the_library(client: TestClient, paper_id: str) -> None:
    made = sign_up(client, ADA)
    assert made["on"] and made["user"]["email"] == "ada@example.org"
    assert [p["id"] for p in client.get(f"{API}/papers").json()] == [paper_id]

    client.cookies.clear()
    assert client.get(f"{API}/papers").status_code == 401
    assert client.get(f"{API}/papers/{paper_id}/pdf").status_code == 401
    assert client.get(f"{API}/account").json()["takes_over"] is False

    sign_up(client, BO)
    assert client.get(f"{API}/papers").json() == []


def test_a_hosted_copy_gives_its_library_to_nobody(client: TestClient, paper_id: str) -> None:
    settings = client.app.state.settings  # type: ignore[attr-defined]
    settings.app_env, settings.accounts = AppEnvironment.PRODUCTION, AccountsMode.ON
    assert client.get(f"{API}/papers").status_code == 401
    made = client.post(f"{API}/account/sign-up", json=ADA)
    assert "Secure" in made.headers["set-cookie"] and "HttpOnly" in made.headers["set-cookie"]
    token = made.cookies["intuitread_session"]
    found = client.get(f"{API}/papers", headers={"Cookie": f"intuitread_session={token}"})
    assert found.json() == []


def test_the_only_account_can_be_given_up_and_the_library_kept(
    client: TestClient, paper_id: str
) -> None:
    sign_up(client, ADA)
    assert client.get(f"{API}/account").json()["can_turn_off"]
    password = {"password": ADA["password"]}
    wrong = client.post(f"{API}/account/turn-off", json={"password": "wrong"})
    assert wrong.status_code == 403
    assert client.post(f"{API}/account/turn-off", json=password).is_success
    assert client.get(f"{API}/account").json()["on"] is False
    assert [p["id"] for p in client.get(f"{API}/papers").json()] == [paper_id]

    sign_up(client, ADA)
    sign_up(client, BO)
    sign_in(client, ADA)
    assert client.get(f"{API}/account").json()["can_turn_off"] is False
    refused = client.post(f"{API}/account/delete", json=password)
    assert refused.status_code == 409 and "other people" in refused.json()["detail"]


def test_the_only_account_can_be_deleted_with_its_library(
    client: TestClient, paper_id: str
) -> None:
    sign_up(client, ADA)
    made = client.post(f"{API}/notebooks", json={"title": "Draft"}).json()["id"]
    wrong = client.post(f"{API}/account/delete", json={"password": "wrong"})
    assert wrong.status_code == 403 and client.get(f"{API}/notebooks/{made}").is_success
    gone = client.post(f"{API}/account/delete", json={"password": ADA["password"]})
    assert gone.status_code == 204
    # The app is there as if it were new: no account, and nothing in the library.
    assert client.get(f"{API}/account").json()["on"] is False
    assert client.get(f"{API}/papers").json() == client.get(f"{API}/notebooks").json() == []
    root = client.app.state.storage.root  # type: ignore[attr-defined]
    assert not list(root.glob("*.pdf"))
    assert client.post(f"{API}/folders", json={"name": "New start"}).status_code == 201
    sign_up(client, ADA)
    assert [f["name"] for f in client.get(f"{API}/folders").json()] == ["New start"]


@pytest.mark.parametrize(
    ("change", "why"),
    [
        ({"email": "ada"}, "email address"),
        ({"password": "short"}, "at least 10"),
        ({"password": "ada@example.org"}, "isn’t your email"),
    ],
)
def test_details_that_will_not_do(client: TestClient, change: dict[str, str], why: str) -> None:
    refused = client.post(f"{API}/account/sign-up", json=ADA | change)
    assert refused.status_code == 422 and why in refused.json()["detail"]
    assert client.get(f"{API}/account").json()["on"] is False


def test_one_account_for_an_email(client: TestClient) -> None:
    sign_up(client, ADA)
    again = client.post(f"{API}/account/sign-up", json=ADA | {"email": "ADA@example.org"})
    assert again.status_code == 422 and "already" in again.json()["detail"]


# Signing in -------------------------------------------------------------------------------------


def test_signing_in_and_out(client: TestClient) -> None:
    sign_up(client, ADA)
    old = client.cookies["intuitread_session"]
    assert client.post(f"{API}/account/sign-out").status_code == 204
    client.cookies.set("intuitread_session", old)
    assert client.get(f"{API}/papers").status_code == 401
    sign_in(client, ADA)
    assert client.get(f"{API}/papers").status_code == 200


def test_guessing_is_slowed_down(client: TestClient) -> None:
    sign_up(client, ADA)
    client.cookies.clear()
    guess = {"email": "ada@example.org", "password": "a wrong guess"}
    codes = [client.post(f"{API}/account/sign-in", json=guess).status_code for _ in range(11)]
    assert codes == [403] * 10 + [429]
    nobody = {"email": "who@example.org", "password": "a wrong guess"}
    unknown = client.post(f"{API}/account/sign-in", json=nobody)
    assert unknown.json()["detail"] == "That email and password don’t match an account."


def test_another_website_can_not_make_changes(client: TestClient) -> None:
    sign_up(client, ADA)
    elsewhere = {"Origin": "https://evil.example"}
    refused = client.post(f"{API}/folders", json={"name": "x"}, headers=elsewhere)
    assert refused.status_code == 403
    here = {"Origin": "http://localhost:3000"}
    assert client.post(f"{API}/folders", json={"name": "x"}, headers=here).status_code == 201


def test_a_new_password_signs_out_other_browsers(client: TestClient) -> None:
    sign_up(client, ADA)
    other = client.cookies["intuitread_session"]
    sign_in(client, ADA)
    change = {"current": ADA["password"], "new": "a new password"}
    assert client.post(f"{API}/account/password", json=change).status_code == 204
    assert client.get(f"{API}/papers").status_code == 200
    client.cookies.clear()
    client.cookies.set("intuitread_session", other)
    assert client.get(f"{API}/papers").status_code == 401


def test_a_reset_link_works_once(client: TestClient) -> None:
    sign_up(client, ADA)
    client.cookies.clear()
    accounts: Accounts = client.app.state.accounts  # type: ignore[attr-defined]

    async def start(email: str) -> Any:
        async with client.app.state.session_factory() as session:  # type: ignore[attr-defined]
            return await accounts.start_reset(session, email)

    assert client.portal.call(start, "nobody@example.org") is None  # type: ignore[union-attr]
    _, token = client.portal.call(start, "ada@example.org")  # type: ignore[union-attr]
    new = {"token": token, "password": "a new password"}
    assert client.post(f"{API}/account/reset", json=new).json()["user"]["name"] == "Ada"
    assert client.get(f"{API}/papers").status_code == 200
    assert client.post(f"{API}/account/reset", json=new).status_code == 422
    sign_in(client, ADA | {"password": "a new password"})


# Keys for other programs ------------------------------------------------------------------------


def test_a_key_opens_the_library_and_not_the_account(client: TestClient, paper_id: str) -> None:
    sign_up(client, ADA)
    made = client.post(f"{API}/account/keys", json={"name": "Claude Desktop"}).json()
    listed = client.get(f"{API}/account/keys").json()
    assert "secret" not in listed[0] and listed[0]["ending"] == made["secret"][-4:]

    client.cookies.clear()
    key = {"X-API-Key": made["secret"]}
    assert [p["id"] for p in client.get(f"{API}/papers", headers=key).json()] == [paper_id]
    assert client.post(f"{API}/folders", json={"name": "New"}, headers=key).status_code == 201
    assert client.get(f"{API}/account/keys", headers=key).status_code == 401
    assert client.get(f"{API}/papers", headers={"X-API-Key": "ir_wrong"}).status_code == 401

    sign_in(client, ADA)
    assert client.delete(f"{API}/account/keys/{made['id']}").status_code == 204
    client.cookies.clear()
    assert client.get(f"{API}/papers", headers=key).status_code == 401


# What is whose ----------------------------------------------------------------------------------


@pytest.fixture
def ada_and_bo(client: TestClient) -> Iterator[tuple[TestClient, dict[str, str]]]:
    """Ada has one of everything. Bo is signed in, and has a paper."""
    sign_up(client, ADA)
    paper = upload(client, "Secret Findings on Attention")

    def made(path: str, body: dict[str, Any]) -> str:
        response = client.post(f"{API}{path}", json=body)
        assert response.is_success, response.text
        found = response.json()
        return str(found["id"] if isinstance(found, dict) else found[0].get("id", ""))

    folder = made("/folders", {"name": "Secret folder"})
    client.patch(f"{API}/papers/{paper}", json={"folder_id": folder, "summary": "secret summary"})
    rect = {"x": 0.1, "y": 0.1, "w": 0.1, "h": 0.1}
    mark = {
        "page_number": 1,
        "rects": [rect],
        "quote": "attention",
        "note": "secret [[Bo Has Own]]",
    }
    beside = {"page_number": 1, "y": 0.5, "text": "secret"}
    ids = {
        "paper_id": paper,
        "folder_id": folder,
        "highlight_id": made(f"/papers/{paper}/highlights", mark),
        "note_id": made(f"/papers/{paper}/margin-notes", beside),
        "link_id": made("/web-links", {"url": "https://example.org/secret", "folder_id": folder}),
        "map_id": made("/reading-maps", {"topic": "Secret map", "items": [{"paper_id": paper}]}),
        "message_id": made(f"/papers/{paper}/chat", {"question": "secret?", "level": "grad"}),
        "review_id": made("/reviews", {"question": "A secret question here?", "depth": "quick"}),
        "manuscript_id": made("/manuscripts", {"text": "This secret draft cites nothing at all."}),
        "notebook_id": made("/notebooks", {"title": "Secret notebook"}),
    }
    picture = {"file": ("secret.png", b"\x89PNG\r\n\x1a\n secret", "image/png")}
    ids["image_id"] = client.post(f"{API}/notebook-images", files=picture).json()["id"]
    team = made("/teams", {"name": "Secret team"})
    team_folder = made(f"/teams/{team}/folders", {"name": "Secret team folder"})
    team_paper = made(
        f"/team-folders/{team_folder}/papers", {"paper_ids": [paper], "with_pdf": True}
    )
    shared = client.post(
        f"{API}/team-papers/{team_paper}/notes",
        json={"kind": "highlight", "note_id": ids["highlight_id"]},
    ).json()["notes"][0]["id"]
    replied = client.post(f"{API}/shared-notes/{shared}/replies", json={"text": "secret"}).json()
    made_invite = client.post(f"{API}/teams/{team}/invites", json={"email": "cy@example.org"})
    assert made_invite.is_success
    [seen] = client.get(f"{API}/teams").json()
    ids |= {
        "team_id": team,
        "team_folder_id": team_folder,
        "team_paper_id": team_paper,
        "share_id": shared,
        "reply_id": replied["notes"][0]["replies"][0]["id"],
        "invite_id": seen["invites"][0]["id"],
        "user_id": seen["members"][0]["user_id"],
    }

    async def finish_review() -> None:
        with acting_as(ids["user_id"]):
            session = client.app.state.session_factory()  # type: ignore[attr-defined]
            review = await session.get_one(LiteratureReview, ids["review_id"])
            review.status = "done"
            session.add(
                ReviewPaper(
                    review_id=review.id, record={"title": "Secret find"}, found_by="search", score=9
                )
            )
            await session.commit()
            await session.close()

    client.portal.call(finish_review)  # type: ignore[union-attr]
    in_folder = f"/team-folders/{team_folder}"
    shared_review = client.post(
        f"{API}{in_folder}/reviews", json={"review_id": ids["review_id"]}
    ).json()
    ids |= {
        "team_review_id": shared_review["id"],
        "team_review_paper_id": shared_review["papers"][0]["id"],
        "team_map_id": made(f"{in_folder}/maps", {"map_id": ids["map_id"]}),
    }
    made(f"/papers/{paper}/resources", {"url": "https://github.com/ada/secret"})
    sign_up(client, BO)
    upload(client, "Bo Has Own Work on Attention")
    yield client, ids


def _routes(client: TestClient) -> list[tuple[str, str]]:
    schema = client.get("/openapi.json").json()
    return [
        (method, path.removeprefix(API))
        for path, methods in schema["paths"].items()
        if path.startswith(API)
        for method in methods
    ]


def test_nothing_that_is_listed_is_someone_elses(
    ada_and_bo: tuple[TestClient, dict[str, str]],
) -> None:
    client, ids = ada_and_bo
    listed = [path for method, path in _routes(client) if method == "get" and "{" not in path]
    assert len(listed) >= 10
    for path in [*listed, "/search?q=secret", "/search?q=attention", "/papers?q=secret"]:
        text = client.get(f"{API}{path}").text
        assert "ecret" not in text, path
        assert not any(i in text for i in ids.values() if i != LOCAL_USER_ID), path
    mine = client.get(f"{API}/papers").json()
    assert [p["title"] for p in mine] == ["Bo Has Own Work on Attention"]
    assert client.get(f"{API}/papers/{mine[0]['id']}/backlinks").json() == []


def test_nothing_of_someone_else_can_be_opened_or_changed(
    ada_and_bo: tuple[TestClient, dict[str, str]],
) -> None:
    """Every address with an id in it, with Ada's ids in place, tried as Bo."""
    client, ids = ada_and_bo
    tried = 0
    for method, path in _routes(client):
        names = re.findall(r"{(\w+)}", path)
        if not names or not set(names) <= {*ids, "kind", "app", "review_paper_id"}:
            continue
        filled = path
        for name in names:
            value = {"kind": "csv", "app": "obsidian", "review_paper_id": "0" * 32} | ids
            filled = filled.replace(f"{{{name}}}", value[name])
        response = client.request(method, f"{API}{filled}", json={} if method != "get" else None)
        tried += 1
        # 422: the body was not right, so it never got to looking anything up.
        gone = response.status_code in (404, 422) or response.text == "[]"
        cleared = method == "delete" and path.endswith("/chat") and response.status_code == 204
        assert gone or cleared, (method, path, response.status_code, response.text[:200])
        assert "ecret" not in response.text, path
    assert tried > 40
    sign_in(client, ADA)
    assert client.get(f"{API}/papers/{ids['paper_id']}").json()["summary"] == "secret summary"
    assert len(client.get(f"{API}/papers/{ids['paper_id']}/chat").json()) == 2


@pytest.mark.parametrize(
    ("path", "body"),
    [
        ("/papers/{paper_id}/chat", {"question": "what?", "level": "grad"}),
        ("/notebooks/{notebook_id}/keep-ready", {}),
        ("/papers/{paper_id}/explain", {"target": "paper", "level": "grad"}),
        ("/papers/{paper_id}/cite", {"question": "what?"}),
        ("/papers/{paper_id}/structured-summary", {"level": "grad"}),
        ("/papers/{paper_id}/prerequisites", {"level": "grad"}),
        ("/papers/{paper_id}/connect/nearby", {"text": "attention", "page_number": 1}),
        ("/papers/{paper_id}/highlights",
         {"page_number": 1, "rects": [{"x": 0, "y": 0, "w": 0.1, "h": 0.1}], "quote": "a"}),
        ("/papers/{paper_id}/margin-notes", {"page_number": 1, "y": 0.1, "text": "a"}),
        ("/papers/{paper_id}/resources", {"url": "https://github.com/a/b"}),
        ("/papers/{paper_id}/opened", {"page": 1}),
        ("/folders", {"name": "x", "parent_id": "{folder_id}"}),
        ("/web-links", {"url": "https://example.org", "folder_id": "{folder_id}"}),
        ("/reading-maps", {"topic": "x", "items": [{"paper_id": "{paper_id}"}]}),
        ("/changes/{message_id}/undo", None),
        ("/teams/{team_id}/invites", {"email": "bo@example.org"}),
        ("/teams/{team_id}/folders", {"name": "x"}),
        ("/team-folders/{team_folder_id}/papers", {"paper_ids": ["{paper_id}"]}),
        ("/team-papers/{team_paper_id}/open", None),
        ("/team-papers/{team_paper_id}/details/lookup", {"query": "x"}),
        ("/team-papers/{team_paper_id}/notes", {"kind": "summary", "note_id": "{paper_id}"}),
        ("/shared-notes/{share_id}/replies", {"text": "x"}),
        ("/team-folders/{team_folder_id}/reviews", {"review_id": "{review_id}"}),
        ("/team-folders/{team_folder_id}/maps", {"map_id": "{map_id}"}),
        ("/team-reviews/{team_review_id}/split", {"user_ids": []}),
    ],
)  # fmt: skip
def test_a_right_request_for_someone_elses_is_not_found(
    ada_and_bo: tuple[TestClient, dict[str, str]], path: str, body: Any
) -> None:
    client, ids = ada_and_bo

    def fill(value: Any) -> Any:
        if isinstance(value, str):
            return value.format(**ids) if "_id}" in value else value
        if isinstance(value, dict):
            return {k: fill(v) for k, v in value.items()}
        return [fill(v) for v in value] if isinstance(value, list) else value

    response = client.post(f"{API}{fill(path)}", json=fill(body))
    assert response.status_code == 404, response.text


def test_an_answer_that_is_streamed_is_kept_for_who_asked(
    ada_and_bo: tuple[TestClient, dict[str, str]],
) -> None:
    client, ids = ada_and_bo
    body = {"question": "What is it about?", "level": "grad"}
    foreign = client.post(f"{API}/papers/{ids['paper_id']}/chat/stream", json=body)
    assert '"status":404' in foreign.text
    mine = client.get(f"{API}/papers").json()[0]["id"]
    assert '"result":[' in client.post(f"{API}/papers/{mine}/chat/stream", json=body).text
    assert len(client.get(f"{API}/papers/{mine}/chat").json()) == 2


def test_citing_and_finding_sources_stay_in_ones_own_library(
    ada_and_bo: tuple[TestClient, dict[str, str]],
) -> None:
    client, ids = ada_and_bo
    asked = client.post(f"{API}/papers/to-cite", json={"ids": [ids["paper_id"]]})
    assert asked.json() == []
    mine = client.get(f"{API}/papers").json()
    text = "Attention cost grows quadratically with long inputs"
    found = client.post(f"{API}/sources/find", json={"text": text}).json()
    assert found["searched"] == len(mine)
    assert {p["paper_id"] for p in found["passages"]} <= {p["id"] for p in mine}


def test_only_the_person_whose_app_it_is_changes_the_ai(
    ada_and_bo: tuple[TestClient, dict[str, str]],
) -> None:
    client, _ = ada_and_bo
    assert client.put(f"{API}/ai/model/default").status_code == 403
    assert client.get(f"{API}/ai/model").json()["enabled"] is False
    sign_in(client, ADA)
    assert client.put(f"{API}/ai/model/default").status_code == 200


def test_deleting_an_account_leaves_nothing_of_it(
    ada_and_bo: tuple[TestClient, dict[str, str]],
) -> None:
    client, ids = ada_and_bo
    mine = client.get(f"{API}/papers").json()[0]["id"]
    client.post(f"{API}/papers/{mine}/chat", json={"question": "what?", "level": "grad"})
    root: Path = client.app.state.settings.storage_dir  # type: ignore[attr-defined]
    picture = {"file": ("a.png", b"\x89PNG\r\n\x1a\n", "image/png")}
    client.post(f"{API}/notebook-images", files=picture)
    pictures = len(list(root.glob("*.png")))
    before = len(list(root.glob("*.pdf")))
    assert client.post(f"{API}/account/delete", json={"password": BO["password"]}).is_success
    assert client.get(f"{API}/papers").status_code == 401
    assert len(list(root.glob("*.pdf"))) == before - 1
    assert len(list(root.glob("*.png"))) == pictures - 1
    assert not list(root.glob(f"*/{mine}*"))
    sign_in(client, ADA)
    assert [p["id"] for p in client.get(f"{API}/papers").json()] == [ids["paper_id"]]


def test_with_nobody_signed_in_the_database_shows_nothing(
    client: TestClient, paper_id: str
) -> None:
    async def count(user_id: str | None) -> int:
        async with client.app.state.session_factory() as session:  # type: ignore[attr-defined]
            if user_id is None:
                return len((await session.scalars(select(Paper))).all())
            with acting_as(user_id):
                return len((await session.scalars(select(Paper))).all())

    from contextvars import Context

    assert Context().run(asyncio.run, count(None)) == 0
    assert Context().run(asyncio.run, count(LOCAL_USER_ID)) == 1
    assert User.__tablename__ == "users"
