"""Links to read a notebook and comment on it: what they open, and what they never do."""

import asyncio
import json
import re
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, update

from app.core.config import AppEnvironment
from app.db.models import NotebookShare
from app.services.notebook_sharing import _SHOWN, visitors_copy
from tests.test_accounts import ADA, API, BO, sign_up, upload

PNG = b"\x89PNG\r\n\x1a\n and the rest of it"
PLACE = {"quote": "two heads", "before": "We use ", "after": ""}
SHARED = f"{API}/shared-notebook"
SECRETS = ("the sentence behind", "secretnote", "Hidden plans", "drawn", "drive.example.org")


def soon(days: float = 14) -> str:
    return (datetime.now(UTC) + timedelta(days=days)).isoformat()


RED = {"name": "red"}


class Sharing:
    """Ada's library on a hosted copy, with one notebook to share, and a visitor without cookies."""

    def __init__(self, client: TestClient) -> None:
        self.ada, self.app = client, client.app
        sign_up(client, ADA)
        self.paper = upload(client, "Sparse Attention")
        files = {"file": ("a.png", PNG, "image/png")}
        add = f"{API}/notebook-images"
        self.picture = client.post(add, files=files).json()["id"]
        self.other_picture = client.post(add, files=files).json()["id"]
        self.other = client.post(f"{API}/notebooks", json={"title": "Hidden plans"}).json()["id"]
        self.id = client.post(f"{API}/notebooks", json={"title": "Draft"}).json()["id"]
        self.url = f"{API}/notebooks/{self.id}"
        saved = client.put(f"{self.url}/content", json={"content": self.document(), "revision": 0})
        assert saved.is_success, saved.text
        client.app.state.settings.app_env = AppEnvironment.PRODUCTION  # type: ignore[attr-defined]
        self.visitor = TestClient(client.app)

    def document(self) -> dict[str, Any]:
        behind = {
            "paperId": self.paper,
            "page": 1,
            "noteId": "secretnote",
            "noteKind": "margin",
            "work": {
                "title": "Sparse Attention",
                "authors": ["Ada Researcher"],
                "year": 2026,
                "source_url": "https://drive.example.org/private.pdf",
            },
        }
        return {
            "type": "doc",
            "secret": "secretnote",
            "content": [
                {
                    "type": "paragraph",
                    "content": [
                        {"type": "text", "text": "We use two heads", "marks": [{"type": "bold"}]},
                        {
                            "type": "citation",
                            "attrs": behind | {"quote": "the sentence behind", "object": None},
                        },
                        {
                            "type": "text",
                            "text": " as before",
                            "marks": [
                                {
                                    "type": "link",
                                    "attrs": {"href": f"http://localhost:3000/papers/{self.paper}"},
                                }
                            ],
                        },
                    ],
                },
                {"type": "passage", "attrs": behind | {"quote": "What the paper says."}},
                {
                    "type": "figure",
                    "attrs": behind
                    | {"label": "Figure 1", "caption": "Accuracy", "cut": {"box": "drawn"}},
                },
                {"type": "image", "attrs": {"imageId": self.picture, "caption": "Mine"}},
                {"type": "newKind", "attrs": {"text": "secretnote"}},
            ],
        }

    def link(self, **body: Any) -> str:
        made = self.ada.post(f"{self.url}/share", json={"expires_at": soon()} | body)
        assert made.status_code == 201, made.text
        address, token = made.json()["link"].split("#")
        assert address == "http://localhost:3000/shared"
        return str(token)

    def read(self, token: str) -> Any:
        return self.visitor.get(SHARED, headers={"X-Share-Token": token})

    def say(self, token: str, **body: Any) -> Any:
        written = {"name": "Bo", "body": "Why two?", "place": PLACE} | body
        return self.visitor.post(
            f"{SHARED}/comments", json=written, headers={"X-Share-Token": token}
        )

    def rows(self, change: Any = None) -> list[Any]:
        async def run() -> list[Any]:
            table = NotebookShare.__table__
            async with self.app.state.session_factory() as session:  # type: ignore[attr-defined]
                if change is not None:
                    await session.execute(update(table).values(**change))
                    await session.commit()
                return list((await session.execute(select(table))).all())

        return asyncio.run(run())


@pytest.fixture
def sharing(client: TestClient) -> Sharing:
    return Sharing(client)


def test_it_is_off_until_a_link_is_made(sharing: Sharing) -> None:
    assert sharing.ada.get(f"{sharing.url}/share").json() == {
        "available": True,
        "expires_at": None,
        "link": None,
    }
    token = sharing.link()
    assert len(token) >= 43  # 256 bits
    told = sharing.ada.get(f"{sharing.url}/share").json()
    assert told["expires_at"] and told["link"] is None
    # Kept as a hash, and nowhere as it is.
    assert token not in str(sharing.rows())
    assert sharing.read(token).json()["title"] == "Draft"


def test_a_visitor_sees_the_notebook_and_nothing_behind_it(sharing: Sharing) -> None:
    answer = sharing.read(sharing.link())
    assert answer.headers["cache-control"] == "no-store"
    shown = answer.json()
    assert set(shown) == {"title", "numbered", "content", "works", "comments", "expires_at"}
    for hidden in (sharing.paper, sharing.id, sharing.other, *SECRETS):
        assert hidden not in answer.text
    line, passage, figure, picture = shown["content"]["content"]
    assert line["content"][0] == {
        "type": "text",
        "text": "We use two heads",
        "marks": [{"type": "bold"}],
    }
    assert line["content"][1]["attrs"]["paperId"] == "1"
    assert line["content"][2] == {"type": "text", "text": " as before"}
    assert passage["attrs"]["quote"] == "What the paper says."
    assert set(figure["attrs"]) == {"page", "label", "caption", "paperId", "sourceId", "work"} - {
        "sourceId"
    }
    assert picture["attrs"] == {"imageId": sharing.picture, "caption": "Mine"}
    assert shown["works"]["paper:1"]["title"]
    assert not {"id", "abstract", "summary", "pdf_key", "folder_id"} & set(
        shown["works"]["paper:1"]
    )


@pytest.mark.parametrize(
    "spoil",
    [
        lambda s: s.rows({"expires_at": datetime.now(UTC) - timedelta(seconds=1)}),
        lambda s: s.ada.delete(f"{s.url}/share"),
        lambda s: s.link(),
        lambda s: s.ada.delete(s.url),
        lambda s: (
            s.ada.delete(s.url),
            s.ada.post(f"{API}/notebook-trash/{s.id}/recover"),
        ),
        lambda s: setattr(s.app.state.settings, "app_env", AppEnvironment.DEVELOPMENT),
    ],
    ids=["expired", "turned off", "replaced", "deleted", "deleted and recovered", "not hosted"],
)
def test_a_link_that_ended_opens_nothing(
    sharing: Sharing, spoil: Callable[[Sharing], object]
) -> None:
    token = sharing.link()
    assert sharing.read(token).status_code == 200
    spoil(sharing)
    guessed = sharing.read("A" * 43)
    for answer in (
        sharing.read(token),
        sharing.say(token),
        sharing.visitor.get(
            f"{SHARED}/pictures/{sharing.picture}", headers={"X-Share-Token": token}
        ),
    ):
        # The same as for a link that never was.
        assert (answer.status_code, answer.json()) == (404, guessed.json())


def test_guessing_is_slowed_down(sharing: Sharing) -> None:
    token = sharing.link()
    tried = [sharing.read(f"{n}" * 43).status_code for n in range(31)]
    assert tried == [404] * 30 + [429]
    assert sharing.read("").status_code == 429
    assert sharing.read(token).status_code == 429  # for this network, for a while


def test_the_link_opens_no_other_route(sharing: Sharing) -> None:
    token = sharing.link()
    headers = {"X-Share-Token": token}
    # Signing in, and whether the app runs, are for everyone. Nobody's library is behind them.
    open_to_all = ("/health", "/ready", "/account", "/shared-notebook")
    tried = 0
    ids = {"notebook_id": sharing.id, "paper_id": sharing.paper, "image_id": sharing.picture}
    for path, methods in sharing.app.openapi()["paths"].items():  # type: ignore[attr-defined]
        if not path.startswith(API) or path.removeprefix(API).startswith(open_to_all):
            continue
        filled = re.sub(r"{(\w+)}", lambda name: ids.get(name[1], "x"), path)
        for method in methods:
            answer = sharing.visitor.request(method, filled, headers=headers)
            assert answer.status_code == 401, (method, path, answer.status_code)
            tried += 1
    assert tried > 150
    # Nor as a cookie or in place of a key.
    for other in ({"Cookie": f"intuitread_session={token}"}, {"X-API-Key": token}):
        assert sharing.visitor.get(f"{API}/notebooks", headers=other).status_code == 401


def test_only_the_pictures_in_the_notebook(sharing: Sharing) -> None:
    headers = {"X-Share-Token": sharing.link()}
    shown = sharing.visitor.get(f"{SHARED}/pictures/{sharing.picture}", headers=headers)
    assert shown.content == PNG and shown.headers["cache-control"] == "no-store"
    other = sharing.visitor.get(f"{SHARED}/pictures/{sharing.other_picture}", headers=headers)
    assert other.status_code == 404


def test_visitors_comment_and_see_only_their_threads(sharing: Sharing) -> None:
    token = sharing.link()
    mine = sharing.ada.post(
        f"{sharing.url}/comments", json={"body": "My doubt", "place": PLACE}
    ).json()
    said = sharing.say(token, body="<img src=x onerror=alert(1)>", name=" Bo ")
    assert said.status_code == 201
    theirs = said.json()
    assert (theirs["author"], theirs["body"]) == ("Bo", "<img src=x onerror=alert(1)>")
    reply = {"body": "Because.", "thread_id": theirs["id"]}
    assert sharing.ada.post(f"{sharing.url}/comments", json=reply).json()["author"] == ""
    # An answer needs no words of its own, and a visitor can't answer what they don't see.
    answered = sharing.say(token, place=None, thread_id=theirs["id"], body="I see.")
    assert answered.status_code == 201
    assert sharing.say(token, place=None, thread_id=mine["id"]).status_code == 409
    seen = sharing.read(token)
    assert [each["body"] for each in seen.json()["comments"]] == [
        "<img src=x onerror=alert(1)>",
        "Because.",
        "I see.",
    ]
    assert "My doubt" not in seen.text
    # Settled, it is gone for them, and can't be opened again by them.
    thread = f"{sharing.url}/comments/{theirs['id']}"
    assert sharing.ada.patch(thread, json={"resolved": True}).is_success
    assert sharing.read(token).json()["comments"] == []
    assert sharing.say(token, place=None, thread_id=theirs["id"]).status_code == 409
    assert len(sharing.ada.get(f"{sharing.url}/comments").json()) == 4


def test_a_visitor_changes_nothing_but_by_commenting(sharing: Sharing) -> None:
    token = sharing.link()
    before = sharing.ada.get(sharing.url).json()
    theirs = sharing.say(token).json()
    headers = {"X-Share-Token": token}
    for method, path in (
        ("PUT", ""),
        ("PATCH", ""),
        ("DELETE", ""),
        ("PATCH", f"/comments/{theirs['id']}"),
        ("DELETE", f"/comments/{theirs['id']}"),
    ):
        answer = sharing.visitor.request(method, f"{SHARED}{path}", json={}, headers=headers)
        assert answer.status_code in (404, 405)
    assert sharing.ada.get(sharing.url).json() == before


def test_comments_need_a_name_and_come_slowly(sharing: Sharing) -> None:
    token = sharing.link()
    for body in ({"name": "  "}, {"name": "x" * 81}, {"name": "a\nb"}, {"body": ""}):
        assert sharing.say(token, **body).status_code == 422
    assert sharing.say("A" * 43).status_code == 404
    assert [sharing.say(token).status_code for _ in range(11)] == [201] * 10 + [429]


def test_only_its_owner_can_share_it(sharing: Sharing) -> None:
    sharing.link()
    sharing.ada.app.state.settings.app_env = AppEnvironment.TEST  # type: ignore[attr-defined]
    sign_up(sharing.ada, BO)
    sharing.ada.app.state.settings.app_env = AppEnvironment.PRODUCTION  # type: ignore[attr-defined]
    share = f"{sharing.url}/share"
    body = {"expires_at": soon()}
    bo = sharing.ada
    assert bo.get(share).status_code == 404
    assert bo.post(share, json=body).status_code == 404
    assert bo.patch(share, json=body).status_code == 404
    assert bo.delete(share).status_code == 404
    assert len(sharing.rows()) == 1


def test_the_end_can_be_moved_within_a_year(sharing: Sharing) -> None:
    token = sharing.link()
    share = f"{sharing.url}/share"
    assert sharing.ada.patch(share, json={"expires_at": soon(30)}).is_success
    assert sharing.read(token).json()["expires_at"] > soon(29)
    for wrong in (soon(-1), soon(400), "2027-01-01T00:00:00"):
        for answer in (
            sharing.ada.patch(share, json={"expires_at": wrong}),
            sharing.ada.post(share, json={"expires_at": wrong}),
        ):
            assert answer.status_code == 422
    sharing.ada.delete(share)
    assert sharing.ada.patch(share, json={"expires_at": soon()}).status_code == 404


def test_on_ones_own_computer_there_is_no_link(client: TestClient) -> None:
    url = f"{API}/notebooks/{client.post(f'{API}/notebooks', json={}).json()['id']}/share"
    assert client.get(url).json()["available"] is False
    refused = client.post(url, json={"expires_at": soon()})
    assert refused.status_code == 409 and "others can reach" in refused.json()["detail"]


def test_the_layout_is_shown_but_not_the_authors() -> None:
    line = {
        "type": "paragraph",
        "attrs": {"align": "center", "indent": 1},
        "content": [{"type": "text", "text": "a", "marks": [{"type": "ink", "attrs": RED}]}],
    }
    page = {"font": "serif", "spacing": 2, "sections": True}
    ticked = {"type": "taskItem", "attrs": {"checked": True}, "content": [line]}
    content = [line, {"type": "taskList", "content": [ticked]}, {"type": "pageBreak"}]
    document = {"type": "doc", "attrs": {"page": page | {"authors": "Ada"}}, "content": content}
    shown, _ = visitors_copy(document, "app.example.org")
    assert shown == {"type": "doc", "attrs": {"page": page}, "content": content}


def test_what_is_unknown_is_left_out() -> None:
    attrs = {"noteId": "n", "cut": 1, "somethingNew": "x", "work": {"title": "T", "extra": "x"}}
    for kind in _SHOWN:
        document = {"type": "doc", "content": [{"type": kind, "text": "t", "attrs": attrs}]}
        shown, _ = visitors_copy(document, "here")
        assert not {"noteId", "cut", "somethingNew", "extra"} & set(
            json.dumps(shown).replace('"', " ").replace(":", " ").split()
        )
    deep: dict[str, Any] = {"type": "blockquote"}
    for _ in range(3_000):
        deep = {"type": "blockquote", "content": [deep]}
    assert visitors_copy({"type": "doc", "content": [deep, 3, {"type": "x"}]}, "here")[0]["content"]


@pytest.mark.parametrize(
    "href", ["javascript:alert(1)", "data:text/html,x", "http://[", "/papers/1", None, 5]
)
def test_only_web_links_stay(href: object) -> None:
    text = {"type": "text", "text": "a", "marks": [{"type": "link", "attrs": {"href": href}}]}
    assert visitors_copy({"type": "doc", "content": [text]}, "here")[0]["content"] == [
        {"type": "text", "text": "a"}
    ]


def test_what_the_writer_suggested_to_take_out_is_not_shown() -> None:
    gone = {"type": "suggestDelete", "attrs": {"at": "2027-01-01"}}
    line = {
        "type": "paragraph",
        "content": [
            {"type": "text", "text": "Kept"},
            {"type": "text", "text": " secret", "marks": [gone]},
            {"type": "footnote", "attrs": {"text": "secret too"}, "marks": [gone]},
        ],
    }
    statement = {"type": "statement", "attrs": {"kind": "Theorem", "title": "Main"}}
    document = {"type": "doc", "content": [{**statement, "content": [line]}]}
    shown, _ = visitors_copy(document, "app.example.org")
    assert "secret" not in str(shown)
    assert shown["content"][0]["attrs"] == {"kind": "Theorem", "title": "Main"}
