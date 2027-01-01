"""Comments on the words of a notebook."""

from typing import Any

from fastapi.testclient import TestClient

API = "/api/v1"
PLACE = {"quote": "two heads", "before": "We use ", "after": " in all"}


def notebook(client: TestClient) -> str:
    made = client.post(f"{API}/notebooks", json={"title": "Draft"}).json()
    content = {
        "type": "doc",
        "content": [
            {"type": "paragraph", "content": [{"type": "text", "text": "We use two heads in all."}]}
        ],
    }
    url = f"{API}/notebooks/{made['id']}"
    assert client.put(f"{url}/content", json={"content": content, "revision": 0}).is_success
    return url


def comment(client: TestClient, url: str, **body: Any) -> dict[str, Any]:
    made = client.post(f"{url}/comments", json=body)
    assert made.status_code == 201, made.text
    written: dict[str, Any] = made.json()
    return written


def test_a_thread_is_written_answered_settled_and_opened_again(client: TestClient) -> None:
    url = notebook(client)
    first = comment(client, url, body="  Why two?\n<b>Really</b>  ", place=PLACE)
    assert first["body"] == "Why two?\n<b>Really</b>"  # plain text, kept as it was typed
    reply = comment(client, url, body="See the ablation.", thread_id=first["id"])
    listed = client.get(f"{url}/comments").json()
    assert [(c["id"], c["thread_id"]) for c in listed] == [
        (first["id"], None),
        (reply["id"], first["id"]),
    ]
    settled = client.patch(f"{url}/comments/{first['id']}", json={"resolved": True}).json()
    assert settled["resolved_at"]
    comment(client, url, body="Not quite.", thread_id=first["id"])
    assert client.get(f"{url}/comments").json()[0]["resolved_at"] is None


def test_it_follows_its_words_when_they_are_changed(client: TestClient) -> None:
    url = notebook(client)
    first = comment(client, url, body="Why?", place=PLACE)
    moved = client.patch(
        f"{url}/comments/{first['id']}", json={"place": PLACE | {"quote": "four heads"}}
    ).json()
    assert moved["quote"] == "four heads"
    assert moved["body"] == "Why?"


def test_deleting_the_first_takes_the_thread_along(client: TestClient) -> None:
    url = notebook(client)
    first = comment(client, url, body="One", place=PLACE)
    reply = comment(client, url, body="Two", thread_id=first["id"])
    comment(client, url, body="Three", thread_id=first["id"])
    assert client.delete(f"{url}/comments/{reply['id']}").status_code == 204
    assert len(client.get(f"{url}/comments").json()) == 2
    assert client.delete(f"{url}/comments/{first['id']}").status_code == 204
    assert client.get(f"{url}/comments").json() == []


def test_what_is_not_a_comment_is_refused(client: TestClient) -> None:
    url, other = notebook(client), notebook(client)
    first = comment(client, url, body="One", place=PLACE)
    reply = comment(client, url, body="Two", thread_id=first["id"])
    for body in (
        {"body": " ", "place": PLACE},
        {"body": "No words"},
        {"body": "Both", "place": PLACE, "thread_id": first["id"]},
        {"body": "x" * 4_001, "place": PLACE},
        {"body": "x", "place": PLACE | {"quote": ""}},
    ):
        assert client.post(f"{url}/comments", json=body).status_code == 422
    # A reply to a reply, and one from another notebook.
    for where, thread in ((url, reply["id"]), (other, first["id"])):
        answer = client.post(f"{where}/comments", json={"body": "x", "thread_id": thread})
        assert answer.status_code == 409
    resolved = {"resolved": True}
    assert client.patch(f"{url}/comments/{reply['id']}", json=resolved).status_code == 422
    assert client.patch(f"{other}/comments/{first['id']}", json=resolved).status_code == 404
    assert client.delete(f"{other}/comments/{first['id']}").status_code == 404


def test_comments_are_no_part_of_the_notebook(client: TestClient) -> None:
    url = notebook(client)
    before = client.get(url).json()
    comment(client, url, body="A private doubt", place=PLACE)
    assert client.get(url).json() == before
    assert "private doubt" not in client.get(f"{API}/notebooks").text
    found = client.get(f"{url}/search", params={"q": "doubt"})
    assert found.json() == []
    copied = client.post(f"{url}/duplicate").json()
    assert client.get(f"{API}/notebooks/{copied['id']}/comments").json() == []


def test_they_go_with_the_notebook(client: TestClient) -> None:
    url = notebook(client)
    comment(client, url, body="One", place=PLACE)
    assert client.delete(url).status_code == 204
    assert client.get(f"{url}/comments").status_code == 404
    trash = url.replace("/notebooks/", "/notebook-trash/")
    assert client.post(f"{trash}/recover").is_success
    assert len(client.get(f"{url}/comments").json()) == 1
    client.delete(url)
    assert client.delete(trash).status_code == 204
