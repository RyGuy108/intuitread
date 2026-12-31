import json
import os
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.services import notes_sync, vault
from tests.fake_notion import TOKEN, FakeNotion

PAPER = "Sparse Attention for Long Documents"
FILE = f"IntuitRead/{PAPER}.md"


@pytest.fixture
def my_vault(tmp_path: Path) -> Path:
    folder = tmp_path / "Zoë’s notes"
    (folder / ".obsidian").mkdir(parents=True)
    return folder


@pytest.fixture
def settings(settings: Settings) -> Settings:
    return settings.model_copy(update={"obsidian_anywhere": True})


@pytest.fixture
def notion(client: TestClient) -> Iterator[FakeNotion]:
    fake = FakeNotion()
    sync = client.app.state.notes_sync  # type: ignore[attr-defined]
    sync._http = fake.client()
    yield fake


def state(client: TestClient, app: str) -> dict[str, Any]:
    """Once it has nothing left to do."""
    for _ in range(500):
        found = {each["app"]: each for each in client.get("/api/v1/connections").json()}
        if not any(each["syncing"] for each in found.values()):
            return dict(found[app])
        time.sleep(0.01)
    raise AssertionError("it never ended")


def sync(client: TestClient, app: str) -> dict[str, Any]:
    client.post("/api/v1/connections/sync").raise_for_status()
    return state(client, app)


def highlight(client: TestClient, paper_id: str, quote: str, page: int = 1, note: str = "") -> str:
    made = client.post(
        f"/api/v1/papers/{paper_id}/highlights",
        json={"page_number": page, "quote": quote, "note": note},
    )
    return str(made.json()["id"])


def another_paper(client: TestClient, title: str, **change: str | None) -> str:
    link = {"link": "2608.00001", "allow_duplicate": True}
    added = client.post("/api/v1/papers/import", json=link).json()
    client.patch(f"/api/v1/papers/{added['id']}", json={"title": title, **change})
    return str(added["id"])


# Obsidian


def connect(client: TestClient, folder: Path) -> dict[str, Any]:
    answer = client.put("/api/v1/connections/obsidian", json={"vault": str(folder)})
    assert answer.status_code == 200, answer.text
    return state(client, "obsidian")


def test_notes_go_into_the_vault_and_stay_up_to_date(
    client: TestClient, paper_id: str, my_vault: Path
) -> None:
    (my_vault / "Diary.md").write_text("mine")
    folder = client.post("/api/v1/folders", json={"name": "Thesis: ch. 2"}).json()["id"]
    other = another_paper(client, "Longformer", folder_id=folder, summary="Windows")
    another_paper(client, "Never opened")
    first = highlight(client, paper_id, "global tokens", note="See [[Longformer]]")

    done = connect(client, my_vault)
    assert (done["connected"], done["name"], done["notes"]) == (True, "Zoë’s notes", 2)
    assert done["problem"] is None and done["synced_at"]
    # Only papers with something of the reader's, and nothing else of the vault is touched.
    assert {p.relative_to(my_vault).as_posix() for p in my_vault.rglob("*.md")} == {
        "Diary.md",
        FILE,
        "IntuitRead/Thesis ch. 2/Longformer.md",
    }
    note = my_vault / FILE
    text = note.read_text(encoding="utf-8")
    assert f'intuitread_id: "{paper_id}"' in text and "See [[Longformer]]" in text
    assert f"http://localhost:3000/papers/{paper_id}?page=1&quote=global%20tokens" in text

    note.write_text(text + "\n# Mine\n\nKeep this\n", encoding="utf-8")
    before = os.stat(note).st_mtime_ns
    assert sync(client, "obsidian")["left"] == 0
    assert os.stat(note).st_mtime_ns == before  # nothing new, so not written
    highlight(client, paper_id, "local windows", page=2)
    client.patch(f"/api/v1/highlights/{first}", json={"note": "Not so sure"})
    client.patch(f"/api/v1/papers/{other}", json={"summary": ""})
    sync(client, "obsidian")
    text = note.read_text(encoding="utf-8")
    assert "Not so sure" in text and "See [[Longformer]]" not in text
    assert text.index("Not so sure") < text.index("local windows") < text.index("# Mine")
    assert text.endswith("# Mine\n\nKeep this\n")
    assert "Windows" not in (my_vault / "IntuitRead/Thesis ch. 2/Longformer.md").read_text()
    assert not list(my_vault.rglob("*.tmp"))


def test_what_was_changed_or_deleted_in_obsidian_stays_so(
    client: TestClient, paper_id: str, my_vault: Path
) -> None:
    first = highlight(client, paper_id, "global tokens", note="First thought")
    connect(client, my_vault)
    note = my_vault / FILE
    mine = note.read_text(encoding="utf-8").replace("First thought", "My own words")
    note.write_text(mine, encoding="utf-8")
    client.patch(f"/api/v1/highlights/{first}", json={"note": "Second thought"})
    assert sync(client, "obsidian")["left"] == 1
    assert note.read_text(encoding="utf-8") == mine

    # Moved and renamed: found again, and links follow the new name.
    (my_vault / "Reading").mkdir()
    moved = note.rename(my_vault / "Reading/Sparse.md")
    another_paper(client, "Longformer", summary=f"Like [[{PAPER}]]")
    highlight(client, paper_id, "local windows")
    sync(client, "obsidian")
    assert "local windows" in moved.read_text(encoding="utf-8") and not note.exists()
    client.patch(f"/api/v1/papers/{paper_id}", json={"saved_note": "For chapter 3"})
    assert sync(client, "obsidian")["gone"] == 0
    assert "[[Sparse]]" in (my_vault / "IntuitRead/Longformer.md").read_text()

    moved.unlink()
    highlight(client, paper_id, "a third")
    done = sync(client, "obsidian")
    assert (done["gone"], done["notes"]) == (1, 1) and not note.exists()
    client.post("/api/v1/connections/obsidian/bring-back").raise_for_status()
    done = state(client, "obsidian")
    assert (done["gone"], done["notes"]) == (0, 2) and "a third" in note.read_text()


def paragraphs(*texts: str) -> dict[str, Any]:
    made = [{"type": "paragraph", "content": [{"type": "text", "text": t}]} for t in texts]
    return {"type": "doc", "content": made}


def write(client: TestClient, notebook_id: str, *blocks: str, passage: str = "") -> None:
    content = paragraphs(*blocks)
    if passage:
        attrs = {"paperId": passage, "page": 1, "quote": "global tokens", "showPage": True}
        content["content"].append({"type": "passage", "attrs": attrs})
    revision = client.get(f"/api/v1/notebooks/{notebook_id}").json()["revision"]
    change = {"content": content, "revision": revision}
    client.put(f"/api/v1/notebooks/{notebook_id}/content", json=change).raise_for_status()


def test_notebooks_go_into_the_vault(client: TestClient, paper_id: str, my_vault: Path) -> None:
    highlight(client, paper_id, "global tokens")
    made = client.post("/api/v1/notebooks", json={"title": "Chapter 2"}).json()["id"]
    assert connect(client, my_vault)["notes"] == 1  # nothing in it yet
    write(client, made, "First", "Second", "Third", passage=paper_id)
    assert sync(client, "obsidian")["notes"] == 2
    note = my_vault / "IntuitRead/Notebooks/Chapter 2.md"
    text = note.read_text(encoding="utf-8")
    assert "First\n\nSecond\n\nThird\n\n> global tokens ([[" + PAPER + "|" in text

    # A paragraph of theirs, and one that they changed.
    note.write_text(text.replace("First", "First of all").replace("Third", "Mine\n\nThird"))
    write(client, made, "First", "New", "Second, better", "Third", passage=paper_id)
    assert sync(client, "obsidian")["left"] == 0
    write(client, made, "First!", "New", "Third", passage=paper_id)
    assert sync(client, "obsidian")["left"] == 1
    body = note.read_text(encoding="utf-8").split("# Chapter 2\n\n")[1]
    assert body.startswith("First of all\n\nNew\n\nMine\n\nThird\n\n> global tokens")

    client.delete(f"/api/v1/notebooks/{made}").raise_for_status()
    assert sync(client, "obsidian")["notes"] == 1 and note.exists()


def test_a_vault_that_is_not_there_loses_nothing(
    client: TestClient, paper_id: str, my_vault: Path
) -> None:
    highlight(client, paper_id, "global tokens")
    connect(client, my_vault)
    away = my_vault.rename(my_vault.with_name("unplugged"))
    highlight(client, paper_id, "local windows")
    done = sync(client, "obsidian")
    assert "isn’t where it was" in done["problem"] and done["gone"] == 0
    assert not my_vault.exists()
    away.rename(my_vault)
    assert sync(client, "obsidian")["problem"] is None
    assert "local windows" in (my_vault / FILE).read_text(encoding="utf-8")


def test_disconnecting_and_connecting_again_goes_on_with_the_same_notes(
    client: TestClient, paper_id: str, my_vault: Path
) -> None:
    highlight(client, paper_id, "global tokens")
    connect(client, my_vault)
    client.delete("/api/v1/connections/obsidian").raise_for_status()
    assert state(client, "obsidian")["connected"] is False
    highlight(client, paper_id, "local windows")
    sync(client, "obsidian")
    assert "local windows" not in (my_vault / FILE).read_text(encoding="utf-8")
    assert connect(client, my_vault)["notes"] == 1
    assert (my_vault / FILE).read_text(encoding="utf-8").count("local windows") == 1
    assert len(list(my_vault.rglob("*.md"))) == 1


def test_a_note_of_the_same_name_is_not_written_to(
    client: TestClient, paper_id: str, my_vault: Path
) -> None:
    (my_vault / "IntuitRead").mkdir()
    (my_vault / FILE).write_text("mine")
    highlight(client, paper_id, "global tokens")
    connect(client, my_vault)
    assert (my_vault / FILE).read_text() == "mine"
    assert (my_vault / f"IntuitRead/{PAPER} ({paper_id[:6]}).md").exists()


def test_a_change_is_followed_by_itself(client: TestClient, paper_id: str, my_vault: Path) -> None:
    connect(client, my_vault)
    keeps = client.app.state.notes_sync  # type: ignore[attr-defined]
    keeps._wait = 0.01
    # Adding the paper has it waiting already, for longer.
    keeps._waiting.clear()
    highlight(client, paper_id, "global tokens")
    for _ in range(500):
        if (my_vault / FILE).exists():
            return
        time.sleep(0.01)
    raise AssertionError("no note appeared")


def test_only_vaults_can_be_connected(client: TestClient, tmp_path: Path) -> None:
    for folder in (str(tmp_path), "relative", str(tmp_path / "nowhere"), "\0"):
        answer = client.put("/api/v1/connections/obsidian", json={"vault": folder})
        assert answer.status_code == 422, folder
    assert not list(tmp_path.rglob("IntuitRead"))


def test_a_container_reaches_only_the_vault_it_is_given(
    client: TestClient, my_vault: Path, tmp_path: Path
) -> None:
    settings: Settings = client.app.state.settings  # type: ignore[attr-defined]
    settings.obsidian_anywhere = False
    assert state(client, "obsidian")["vaults"] == []
    other = tmp_path / "other"
    (other / ".obsidian").mkdir(parents=True)
    settings.obsidian_vault_dir = my_vault
    settings.obsidian_vault = "C:\\Users\\Zoë\\Research\\"
    found = state(client, "obsidian")
    assert found["vaults"] == [{"name": "Research", "path": str(my_vault)}]
    assert found["any_folder"] is False
    refused = client.put("/api/v1/connections/obsidian", json={"vault": str(other)})
    assert refused.status_code == 422
    assert connect(client, my_vault)["name"] == "Research"


def test_vaults_that_obsidian_knows(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(vault.sys, "platform", "darwin")
    settings = tmp_path / "Library/Application Support/obsidian/obsidian.json"
    settings.parent.mkdir(parents=True)
    for name in ("Old", "New"):
        (tmp_path / name / ".obsidian").mkdir(parents=True)
    known = {
        "a": {"path": str(tmp_path / "Old"), "ts": 1},
        "b": {"path": str(tmp_path / "New"), "ts": 2, "open": True},
        "c": {"path": str(tmp_path / "Deleted"), "ts": 3},
    }
    settings.write_text(json.dumps({"vaults": known}))
    assert [v.name for v in vault.vaults_here(tmp_path)] == ["New", "Old"]
    settings.write_text("{")
    assert vault.vaults_here(tmp_path) == []


def test_neither_is_there_on_a_hosted_copy(client: TestClient, my_vault: Path) -> None:
    settings: Settings = client.app.state.settings  # type: ignore[attr-defined]
    settings.app_env = settings.app_env.PRODUCTION
    assert [c["available"] for c in client.get("/api/v1/connections").json()] == [False, False]
    vault_in = {"vault": str(my_vault)}
    assert client.put("/api/v1/connections/obsidian", json=vault_in).status_code == 422
    assert client.put("/api/v1/connections/notion", json={"token": TOKEN}).status_code == 422


# Notion


def connect_notion(client: TestClient, token: str = TOKEN) -> dict[str, Any]:
    answer = client.put("/api/v1/connections/notion", json={"token": token})
    assert answer.status_code == 200, answer.text
    assert token not in answer.text
    return state(client, "notion")


def test_notes_go_into_notion_and_stay_up_to_date(
    client: TestClient, paper_id: str, notion: FakeNotion, settings: Settings
) -> None:
    other = another_paper(client, "Longformer", summary=f"Like [[{PAPER}|this]] but $n^2$")
    first = highlight(client, paper_id, "global *tokens*", note="Key\n\n- one\n- two")
    done = connect_notion(client)
    assert (done["name"], done["notes"], done["problem"]) == ("Zoë’s lab", 2, None)
    root = notion.page("IntuitRead")
    assert done["url"] == f"https://www.notion.so/{root.replace('-', '')}"
    assert notion.pages[notion.page(PAPER)]["parent"]["page_id"] == root
    saved = settings.storage_dir / "notion/local.txt"
    assert saved.read_text() == TOKEN and saved.stat().st_mode & 0o077 == 0

    text = notion.text(PAPER)
    at = text.index("Highlights")
    assert text[at:] == ["Highlights", "global *tokens* (p. 1)", "Key", "one", "two"]
    quote = notion.find(PAPER, "global")
    assert quote["type"] == "quote"
    assert quote["quote"]["rich_text"][1]["href"].startswith(
        f"http://localhost:3000/papers/{paper_id}?page=1&quote="
    )
    link = notion.find("Longformer", "Like")["paragraph"]["rich_text"]
    assert (
        link[1]["plain_text"] == "this" and notion.page(PAPER).replace("-", "") in link[1]["href"]
    )
    assert link[-1]["type"] == "equation"

    asked = len(notion.requests)
    sync(client, "notion")
    assert len(notion.requests) == asked  # nothing new, so Notion is not asked

    notion.type_after(PAPER, "two", "What I think of it")
    notion.type_after(PAPER, "What I think of it", "Mine", "heading_1")
    kept = notion.find(PAPER, "Key")["id"]
    highlight(client, paper_id, "local windows", page=2)
    client.patch(f"/api/v1/highlights/{first}", json={"note": "Key point\n\n- one"})
    client.patch(f"/api/v1/papers/{other}", json={"summary": ""})
    assert sync(client, "notion")["left"] == 0
    assert notion.text(PAPER)[at:] == [
        "Highlights",
        "global *tokens* (p. 1)",
        "Key point",
        "one",
        "What I think of it",
        "local windows (p. 2)",
        "Mine",
    ]
    assert notion.find(PAPER, "Key point")["id"] == kept  # comments on it stay
    assert "Summary" not in notion.text("Longformer")


def test_notebooks_go_into_notion(client: TestClient, paper_id: str, notion: FakeNotion) -> None:
    made = client.post("/api/v1/notebooks", json={"title": "Chapter 2"}).json()["id"]
    write(client, made, "First", "Second", passage=paper_id)
    connect_notion(client)
    assert notion.text("Chapter 2")[1:3] == ["First", "Second"]
    before = [notion.find("Chapter 2", text)["id"] for text in ("First", "Second", "global")]
    write(client, made, "Zeroth", "First", "Second!", passage=paper_id)
    sync(client, "notion")
    assert notion.text("Chapter 2")[1:4] == ["Zeroth", "First", "Second!"]
    # The same blocks, so comments on them stay.
    after = [notion.find("Chapter 2", text)["id"] for text in ("First", "Second!", "global")]
    assert after == before


def test_what_was_changed_or_deleted_in_notion_stays_so(
    client: TestClient, paper_id: str, notion: FakeNotion
) -> None:
    first = highlight(client, paper_id, "global tokens", note="First thought")
    second = highlight(client, paper_id, "local windows", note="Later")
    connect_notion(client)
    block = notion.find(PAPER, "First thought")
    block["paragraph"]["rich_text"][0]["annotations"]["bold"] = True
    notion.find(PAPER, "Later")["has_children"] = True  # they wrote something under it
    client.patch(f"/api/v1/highlights/{first}", json={"note": "Second thought"})
    client.delete(f"/api/v1/highlights/{second}")
    before = notion.text(PAPER)
    assert sync(client, "notion")["left"] == 1
    assert notion.text(PAPER) == before

    notion.pages[notion.page(PAPER)]["in_trash"] = True
    highlight(client, paper_id, "another")
    assert sync(client, "notion")["gone"] == 1
    client.post("/api/v1/connections/notion/bring-back").raise_for_status()
    assert state(client, "notion")["notes"] == 1
    assert sum(page["title"] == PAPER for page in notion.pages.values()) == 2


def test_long_notes_and_links_notion_refuses(
    client: TestClient, paper_id: str, notion: FakeNotion
) -> None:
    notion.takes_local_links = False
    long = "\n\n".join(f"{n} " + "word " * 500 for n in range(130))
    client.patch(f"/api/v1/papers/{paper_id}", json={"summary": long[:90_000]})
    highlight(client, paper_id, "注意" * 400, note="[bad](ftp://x) [odd](http://a b)")
    done = connect_notion(client)
    assert done["problem"] is None and done["notes"] == 1
    quote = notion.find(PAPER, "注意")
    assert quote["quote"]["rich_text"][-1]["href"] is None
    assert len(notion.blocks[notion.page(PAPER)]) > 30


def test_waits_when_notion_is_busy_and_goes_on_after_a_failure(
    client: TestClient, paper_id: str, notion: FakeNotion, monkeypatch: pytest.MonkeyPatch
) -> None:
    waited: list[float] = []

    async def sleep(seconds: float) -> None:
        waited.append(seconds)

    make: Callable[..., Any] = notes_sync.NotionClient
    monkeypatch.setattr(notes_sync, "NotionClient", lambda http, token: make(http, token, sleep))
    client.patch(f"/api/v1/papers/{paper_id}", json={"summary": "\n\n".join(["line"] * 150)})
    connect_notion(client)
    blocks = len(notion.blocks[notion.page(PAPER)])

    highlight(client, paper_id, "global tokens")
    notion.answers = [httpx.Response(429, headers={"Retry-After": "7"}, json={})]
    assert sync(client, "notion")["problem"] is None and waited == [7.0]
    assert len(notion.blocks[notion.page(PAPER)]) == blocks + 2

    highlight(client, paper_id, "local windows")
    notion.answers = [httpx.Response(500, json={})]
    assert "problem (500)" in sync(client, "notion")["problem"]
    assert sync(client, "notion")["problem"] is None
    assert notion.text(PAPER).count("local windows (p. 1)") == 1

    notion.token = "ntn_another"
    highlight(client, paper_id, "one more")
    assert "doesn’t accept" in sync(client, "notion")["problem"]
    # A new token goes on with the same pages.
    assert connect_notion(client, "ntn_another")["problem"] is None
    assert "one more (p. 1)" in notion.text(PAPER) and len(notion.pages) == 2


def test_a_wrong_token_is_not_kept(
    client: TestClient, notion: FakeNotion, settings: Settings
) -> None:
    for token in ("ntn_wrong_one", "two words", "tökenütoken"):
        answer = client.put("/api/v1/connections/notion", json={"token": token})
        assert answer.status_code == 422 and token not in answer.text
    assert not (settings.storage_dir / "notion").exists()
    connect_notion(client)
    client.delete("/api/v1/connections/notion").raise_for_status()
    assert not (settings.storage_dir / "notion/local.txt").exists()
