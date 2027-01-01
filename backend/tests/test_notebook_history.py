"""Earlier versions of a notebook, and the trash."""

from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import update

from app.core.config import Settings
from app.core.viewer import LOCAL_USER_ID, acting_as
from app.db.access import WITH_TRASH
from app.db.models import Notebook, NotebookImage, NotebookVersion
from app.main import create_app
from app.services import notebook_versions
from app.services.notebook_trash import KEPT_FOR, empty_expired

API = "/api/v1"
PNG = b"\x89PNG\r\n\x1a\n and the rest of it"


def _doc(*lines: str, image: str | None = None) -> dict[str, Any]:
    content: list[dict[str, Any]] = [
        {"type": "paragraph", "content": [{"type": "text", "text": line}]} for line in lines
    ]
    if image:
        content.append({"type": "image", "attrs": {"imageId": image, "caption": "My setup"}})
    return {"type": "doc", "content": content}


class Writing:
    """One notebook, saved as the editor does."""

    def __init__(self, client: TestClient, **body: Any) -> None:
        self.client = client
        made = client.post(f"{API}/notebooks", json=body).json()
        self.id, self.revision = str(made["id"]), 0
        self.url = f"{API}/notebooks/{self.id}"

    def save(self, content: dict[str, Any]) -> None:
        body = {"content": content, "revision": self.revision}
        saved = self.client.put(f"{self.url}/content", json=body)
        assert saved.status_code == 200, saved.text
        self.revision = saved.json()["revision"]

    def pause(self, apart: timedelta = timedelta(minutes=5)) -> None:
        """As if everything so far had been written that much earlier."""

        async def earlier() -> None:
            factory = self.client.app.state.session_factory  # type: ignore[attr-defined]
            with acting_as(LOCAL_USER_ID):
                async with factory() as session:
                    notebook = await session.get(Notebook, self.id)
                    notebook.updated_at -= apart
                    notebook.created_at -= apart
                    await session.commit()

        assert self.client.portal
        self.client.portal.call(earlier)

    def versions(self) -> list[dict[str, Any]]:
        listed: list[dict[str, Any]] = self.client.get(f"{self.url}/versions").json()
        return listed

    def restore(self, version: dict[str, Any], revision: int | None = None) -> Any:
        answer = self.client.post(
            f"{self.url}/versions/{version['id']}/restore",
            params={"revision": self.revision if revision is None else revision},
        )
        if answer.status_code == 200:
            self.revision = answer.json()["revision"]
        return answer

    def text(self, version: dict[str, Any] | None = None) -> str:
        url = f"{self.url}/versions/{version['id']}" if version else self.url
        content = self.client.get(url).json()["content"]["content"]
        return " ".join(
            part["text"] for block in content for part in block.get("content", []) if "text" in part
        )


def test_each_stretch_of_writing_leaves_one_version(client: TestClient) -> None:
    notebook = Writing(client)
    for words in ("One", "One two", "One two three"):
        notebook.save(_doc(words))
    assert notebook.versions() == []  # saves while typing leave none
    notebook.pause()
    notebook.save(_doc("One two three. Later."))
    notebook.save(_doc("One two three. Later still."))
    kept = notebook.versions()
    assert [notebook.text(version) for version in kept] == ["One two three"]
    assert kept[0]["words"] == 3 and kept[0]["name"] == ""


def test_what_is_deleted_at_once_is_kept(client: TestClient) -> None:
    notebook = Writing(client)
    notebook.save(_doc("A long argument. " * 30))
    notebook.save(_doc(""))  # no pause before it
    assert [v["words"] for v in notebook.versions()] == [90]


def test_restore_and_undo_the_restore(client: TestClient) -> None:
    notebook = Writing(client, title="Chapter")
    notebook.save(_doc("The first draft"))
    notebook.pause()
    notebook.save(_doc("The second"))
    [first] = notebook.versions()
    assert notebook.restore(first, revision=0).status_code == 409
    assert len(notebook.versions()) == 1  # nothing was done
    assert notebook.restore(first).status_code == 200
    assert notebook.text() == "The first draft"
    [second, _] = notebook.versions()
    assert notebook.text(second) == "The second"
    assert notebook.restore(second).status_code == 200
    assert notebook.text() == "The second"
    listed = client.get(f"{API}/notebooks").json()[0]
    assert (listed["title"], listed["excerpt"], listed["words"]) == ("Chapter", "The second", 2)


def test_versions_have_names(client: TestClient) -> None:
    notebook, other = Writing(client), Writing(client)
    notebook.save(_doc("Sent off"))
    assert client.post(f"{notebook.url}/versions", json={"name": " "}).status_code == 422
    made = client.post(f"{notebook.url}/versions", json={"name": "To my advisor"}).json()
    again = client.post(f"{notebook.url}/versions", json={"name": "Submitted"}).json()
    assert again == {**made, "name": "Submitted"}  # the same writing is kept once
    renamed = client.patch(f"{notebook.url}/versions/{made['id']}", json={"name": ""})
    assert renamed.json()["name"] == ""
    assert client.get(f"{other.url}/versions/{made['id']}").status_code == 404


def test_old_versions_are_thinned_out(client: TestClient, run: Callable[..., Any]) -> None:
    notebook = Writing(client)
    notebook.save(_doc("Now"))
    now = datetime.now(UTC)
    # Noon, so that the hours below are all of one day.
    noon = (now - timedelta(days=30)).replace(hour=12, minute=0, second=0, microsecond=0)
    ages = [now - timedelta(hours=n) for n in (1, 2, 3)]
    ages += [noon + timedelta(hours=n) for n in (0, 1, 2)]

    async def fill(session: Any) -> None:
        for n, at in enumerate(ages):
            session.add(
                NotebookVersion(
                    notebook_id=notebook.id, content=_doc(str(n)), revision=100 + n, written_at=at
                )
            )
        session.add(
            NotebookVersion(
                notebook_id=notebook.id,
                name="Named",
                content=_doc("named"),
                revision=200,
                written_at=noon,
            )
        )
        await session.commit()
        await notebook_versions.keep_version(session, await session.get(Notebook, notebook.id))
        await session.commit()

    run(fill)
    texts = {notebook.text(version) for version in notebook.versions()}
    # All of today, the last of that one day, and the one with a name.
    assert texts == {"Now", "0", "1", "2", "5", "named"}


def test_a_trashed_notebook_is_found_nowhere_until_it_is_recovered(
    client: TestClient, paper_id: str
) -> None:
    folder = client.post(f"{API}/folders", json={"name": "Attention"}).json()["id"]
    notebook, other = Writing(client, title="Draft", folder_id=folder), Writing(client)
    client.patch(other.url, json={"folder_id": folder})
    cited = {"type": "passage", "attrs": {"paperId": paper_id, "page": 1, "quote": "Sparse"}}
    notebook.save({"type": "doc", "content": [*_doc("Zebra crossings")["content"], cited]})
    note = client.post(
        f"{API}/papers/{paper_id}/margin-notes", json={"page_number": 1, "y": 0.5, "text": "Hm"}
    ).json()["id"]
    client.put(f"{notebook.url}/pins/{note}")

    def places() -> list[int]:
        return [
            len(client.get(f"{API}/notebooks").json()),
            len(client.get(f"{API}/papers/{paper_id}/notebook-uses").json()),
            len(client.get(f"{other.url}/search", params={"q": "zebra"}).json()),
            len(client.post(f"{other.url}/find", json={"text": "zebra crossings"}).json()),
            len(client.get(f"{API}/notebook-pins").json()),
        ]

    assert places() == [2, 1, 1, 1, 1]
    assert client.delete(notebook.url).status_code == 204
    assert places() == [1, 0, 0, 0, 0]
    for url in (notebook.url, f"{notebook.url}/versions", f"{notebook.url}/chat"):
        assert client.get(url).status_code == 404, url
    saving = {"content": _doc("More"), "revision": notebook.revision}
    assert client.put(f"{notebook.url}/content", json=saving).status_code == 404

    [listed] = client.get(f"{API}/notebook-trash").json()
    kept = datetime.fromisoformat(listed["ends_at"]) - datetime.fromisoformat(listed["deleted_at"])
    assert listed["title"] == "Draft" and kept.days == KEPT_FOR.days
    # What its folder was in is where it goes back to, once the folder is gone.
    client.delete(f"{API}/folders/{folder}")
    recovered = client.post(f"{API}/notebook-trash/{notebook.id}/recover")
    assert recovered.status_code == 200 and recovered.json()["folder_id"] is None
    client.patch(other.url, json={"folder_id": None})
    assert places() == [2, 1, 1, 1, 1]
    assert client.get(f"{API}/notebook-trash").json() == []
    assert client.post(f"{API}/notebook-trash/{notebook.id}/recover").status_code == 404


def test_pictures_stay_for_versions_and_the_trash(
    client: TestClient, run: Callable[..., Any]
) -> None:
    def add() -> str:
        files = {"file": ("a.png", PNG, "image/png")}
        return str(client.post(f"{API}/notebook-images", files=files).json()["id"])

    def shown(image: str) -> bool:
        return client.get(f"{API}/notebook-images/{image}").status_code == 200

    in_version, in_trash, in_nothing = add(), add(), add()

    async def long_ago(session: Any) -> None:
        await session.execute(
            update(NotebookImage).values(created_at=datetime.now(UTC) - timedelta(days=90))
        )
        await session.commit()

    run(long_ago)
    kept, trashed, last = Writing(client), Writing(client), Writing(client)
    kept.save(_doc("With a picture", image=in_version))
    client.post(f"{kept.url}/versions", json={"name": "With it"})
    kept.save(_doc("Without"))
    trashed.save(_doc("Setup", image=in_trash))
    client.delete(trashed.url)
    client.delete(last.url)
    client.delete(f"{API}/notebook-trash/{last.id}")  # cleans up
    assert [shown(i) for i in (in_version, in_trash, in_nothing)] == [True, True, False]
    client.post(f"{API}/notebook-trash/{trashed.id}/recover")
    assert client.get(trashed.url).json()["content"]["content"][-1]["attrs"]["imageId"] == in_trash
    assert shown(in_trash)
    client.delete(kept.url)
    client.delete(f"{API}/notebook-trash/{kept.id}")
    assert not shown(in_version)


def test_the_trash_is_emptied_after_30_days(client: TestClient, run: Callable[..., Any]) -> None:
    old, fresh = Writing(client), Writing(client)
    for each in (old, fresh):
        client.delete(each.url)

    async def age(session: Any) -> None:
        notebook = await session.get(Notebook, old.id, execution_options=WITH_TRASH)
        notebook.deleted_at = datetime.now(UTC) - KEPT_FOR
        await session.commit()

    run(age)
    assert [each["id"] for each in client.get(f"{API}/notebook-trash").json()] == [fresh.id]
    state = client.app.state  # type: ignore[attr-defined]
    assert client.portal
    client.portal.call(empty_expired, state.session_factory, state.storage)

    async def left(session: Any) -> list[str]:
        found = await session.scalars(Notebook.__table__.select())
        return list(found)

    assert run(left) == [fresh.id]


@pytest.fixture
def run(client: TestClient) -> Callable[..., Any]:
    """Runs something on the database as the person at the computer."""

    def now(work: Callable[[Any], Any]) -> Any:
        async def working() -> Any:
            with acting_as(LOCAL_USER_ID):
                async with client.app.state.session_factory() as session:  # type: ignore[attr-defined]
                    return await work(session)

        assert client.portal
        return client.portal.call(working)

    return now


def test_the_app_can_close_while_the_trash_is_emptied(
    client: TestClient, settings: Settings
) -> None:
    """Cut off in a query, SQLite's driver would keep the app from ever closing."""
    for _ in range(10):
        with TestClient(create_app(settings)):
            pass
