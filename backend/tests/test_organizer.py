"""Organizing a folder from its chat: what is proposed, making only what the reader ticked, and
undoing it. Also undoing what the chats that changed the library by themselves once did."""

import asyncio
import json
import os
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.ai.base import (
    AIProviderError,
    Change,
    ChangeKind,
    FolderContext,
    FolderDraft,
    FolderRequest,
    OrganizeDraft,
    OrganizePaper,
    OrganizeRequest,
)
from app.ai.demo_explainer import DemoExplainer
from app.ai.prompts import ORGANIZE_TOTAL_CHARS, organize_block
from app.api.discard import discard_paper
from app.db.models import Folder, ListMessage, Paper, ReadingMap, WebLink
from app.domain.paper import PaperMetadata
from app.services.importer import ImportedPdf
from app.services.pdf_fetcher import PdfDownloadError
from tests.conftest import FakeImporter
from tests.pdf_factory import make_pdf
from tests.test_list_chat import add_review

K = ChangeKind
API = "/api/v1"


class ObligingExplainer(DemoExplainer):
    """Proposes the changes it was given. A message with "sort" in it asks for some."""

    def __init__(self) -> None:
        self.asked: list[str] = []
        self.requests: list[OrganizeRequest] = []
        self.drafts: list[OrganizeDraft] = []

    async def ask_folder(self, folder: FolderContext, request: FolderRequest) -> FolderDraft:
        self.asked.append(request.question)
        if "sort" in request.question:
            return FolderDraft(organize=True)
        return await super().ask_folder(folder, request)

    async def organize(self, request: OrganizeRequest) -> OrganizeDraft:
        self.requests.append(request)
        return self.drafts.pop(0)


class ManyPapers(FakeImporter):
    """A different paper for every link."""

    async def fetch(self, link: str) -> ImportedPdf:
        self.links.append(link)
        if "broken" in link:
            raise PdfDownloadError("the site did not answer")
        title = f"A Study of Topic {link}"
        return ImportedPdf(
            data=make_pdf([[title, "Some text of the paper."]]),
            metadata=PaperMetadata(title=title, authors=("Ada B",), year=2020, arxiv_id=link),
            source_url=None,
            filename="paper.pdf",
        )


@pytest.fixture
def explainer() -> ObligingExplainer:
    return ObligingExplainer()


@pytest.fixture
def importer() -> ManyPapers:
    return ManyPapers()


def change(kind: ChangeKind, *items: str, **rest: Any) -> Change:
    return Change(kind=kind, items=list(items), **rest)


def ask(client: TestClient, path: str, text: str) -> dict[str, Any]:
    """The answer to a question in a chat of the app."""
    response = client.post(f"/api/v1/{path}/chat/stream", json={"question": text})
    last = json.loads(response.text.splitlines()[-1])
    assert last["error"] is None, last
    answer: dict[str, Any] = last["result"][1]
    return answer


def add(client: TestClient, *links: str, folder_id: str | None = None) -> list[str]:
    body = [{"link": link, "folder_id": folder_id} for link in links]
    return [client.post("/api/v1/papers/import", json=b).json()["id"] for b in body]


def folder(client: TestClient, name: str, parent: str | None = None) -> str:
    made = client.post("/api/v1/folders", json={"name": name, "parent_id": parent}).json()
    return str(made["id"])


def reading_map(client: TestClient, *papers: str) -> str:
    items = [{"paper_id": p, "reason": f"why {p}"} for p in papers]
    made = client.post("/api/v1/reading-maps", json={"topic": "Attention", "items": items})
    return str(made.json()["id"])


def on_map(client: TestClient, map_id: str) -> list[str]:
    papers = client.get(f"/api/v1/reading-maps/{map_id}").json()["papers"]
    return [p["paper_id"] for p in papers]


def places(client: TestClient) -> dict[str, str | None]:
    names = {f["id"]: f["name"] for f in client.get("/api/v1/folders").json()}
    return {p["id"]: names.get(p["folder_id"]) for p in client.get("/api/v1/papers").json()}


def undo(client: TestClient, message: dict[str, Any]) -> list[str]:
    response = client.post(f"/api/v1/changes/{message['id']}/undo")
    assert response.status_code == 200, response.text
    kept: list[str] = response.json()["kept"]
    return kept


@pytest.fixture
def workspace(client: TestClient) -> str:
    return folder(client, "Thesis")


def put(client: TestClient, folder_id: str, *papers: str) -> None:
    for paper in papers:
        client.patch(f"{API}/papers/{paper}", json={"folder_id": folder_id})


def propose(
    client: TestClient, folder_id: str, *changes: Change, answer: str = "By subject."
) -> dict[str, Any]:
    explainer: Any = client.app.state.explainer.current  # type: ignore[attr-defined]
    explainer.drafts = [OrganizeDraft(changes=list(changes), answer=answer)]
    return ask(client, f"folders/{folder_id}", "Please sort these")


def every(message: dict[str, Any]) -> list[str]:
    steps = message["extra"]["proposal"]["steps"]
    return [each["id"] for step in steps for each in (step["items"] or [step])]


def apply(client: TestClient, message: dict[str, Any], *chosen: str) -> dict[str, Any]:
    """Everything proposed, unless some of it is chosen."""
    body = {"chosen": chosen or every(message)}
    sent = client.post(f"{API}/changes/{message['id']}/apply", json=body)
    assert sent.status_code == 200, sent.text
    changes: dict[str, Any] = sent.json()["extra"]["changes"]
    return changes


def folders(client: TestClient) -> list[str]:
    return [f["name"] for f in client.get(f"{API}/folders").json()]


def notebook(client: TestClient, title: str, folder_id: str) -> str:
    body = {"title": title, "folder_id": folder_id}
    made: str = client.post(f"{API}/notebooks", json=body).json()["id"]
    return made


def website(client: TestClient, folder_id: str) -> str:
    body = {"url": "https://example.com/post", "folder_id": folder_id}
    made: str = client.post(f"{API}/web-links", json=body).json()["id"]
    return made


def test_nothing_changes_until_it_is_applied_and_then_it_can_be_undone(
    client: TestClient, explainer: ObligingExplainer, workspace: str
) -> None:
    a, b, c = add(client, "2001.00001", "2001.00002", "2001.00003")
    old = folder(client, "Old", workspace)
    put(client, workspace, a, b)
    put(client, old, c)
    site, notes = website(client, workspace), notebook(client, "Ideas", workspace)
    before = (places(client), folders(client))
    answer = propose(
        client,
        workspace,
        change(K.CREATE_FOLDER, name="Methods", target="NEW1"),
        change(K.CREATE_FOLDER, name="Sparse", target="NEW2", into="NEW1"),
        change(K.MOVE, "P1", "[P3]", "W1", into="NEW1"),
        change(K.MOVE, "P2", "N1", into="NEW2"),
        change(K.DELETE_FOLDER, target="F2"),
        change(K.SET_STATUS, "P1", status="read"),
        answer="By method, with [P2] on its own in [NEW2].",
    )
    assert (places(client), folders(client)) == before
    assert answer["content"] == (
        f"By method, with [A Study of Topic 2001.00002](paper:{b}) on its own in “Sparse”."
    )
    steps = answer["extra"]["proposal"]["steps"]
    assert [step["text"] for step in steps] == [
        "Make the folder “Methods”",
        "Make the folder “Sparse” in “Methods”",
        "Move 2 papers and 1 website to “Methods”",
        "Move 1 paper and 1 notebook to “Sparse”",
        "Delete the folder “Old”, once it is empty",
        "Mark 1 paper as read",
    ]
    assert [step["needs"] for step in steps] == [[], ["1"], ["1"], ["2"], [], []]
    assert [item["where"] for item in steps[2]["items"]] == ["", "Old", ""]
    # What it takes to make them stays on the server.
    assert set(steps[2]) == {"id", "text", "needs", "items"}
    assert set(steps[2]["items"][0]) == {"id", "title", "where"}
    state = explainer.requests[0].state
    assert "[F1] Thesis (this folder): P1, P2, W1, N1\n  [F2] Old: P3" in state

    changes = apply(client, answer)
    assert places(client) == {a: "Methods", c: "Methods", b: "Sparse"}
    assert client.get(f"{API}/papers/{a}").json()["reading_status"] == "read"
    assert [d["text"] for d in changes["done"]] == [
        "Made the folder “Methods”",
        "Made the folder “Sparse” in “Methods”",
        "Moved 2 papers and 1 website to “Methods”",
        "Moved 1 paper and 1 notebook to “Sparse”",
        "Deleted the empty folder “Old”",
        "Marked 1 paper as read",
    ]
    assert changes["can_undo"] and "undo" not in changes and not changes["problems"]
    again = client.post(f"{API}/changes/{answer['id']}/apply", json={"chosen": ["1"]})
    assert again.status_code == 409

    assert undo(client, answer) == []
    assert (places(client), folders(client)) == before
    assert client.get(f"{API}/papers/{a}").json()["reading_status"] == "not_started"
    [link] = client.get(f"{API}/web-links").json()
    assert (link["id"], link["folder_id"]) == (site, workspace)
    assert client.get(f"{API}/notebooks/{notes}").json()["folder_id"] == workspace
    assert client.post(f"{API}/changes/{answer['id']}/undo").status_code == 409


def test_only_what_was_ticked_is_changed(client: TestClient, workspace: str) -> None:
    a, b = add(client, "2001.00001", "2001.00002")
    put(client, workspace, a, b)
    answer = propose(
        client,
        workspace,
        change(K.CREATE_FOLDER, name="Methods", target="NEW1"),
        change(K.CREATE_FOLDER, name="Data", target="NEW2"),
        change(K.MOVE, "P1", "P2", into="NEW1"),
        change(K.SET_STATUS, "P1", "P2", status="read"),
    )
    changes = apply(client, answer, "1", "3.2")
    assert places(client) == {a: "Thesis", b: "Methods"}
    assert "Data" not in folders(client)
    assert [d["titles"] for d in changes["done"]] == [[], ["A Study of Topic 2001.00002"]]


def test_a_move_without_its_new_folder_is_left_out(client: TestClient, workspace: str) -> None:
    [a] = add(client, "2001.00001")
    put(client, workspace, a)
    answer = propose(
        client,
        workspace,
        change(K.CREATE_FOLDER, name="Methods", target="NEW1"),
        change(K.MOVE, "P1", into="NEW1"),
    )
    changes = apply(client, answer, "2.1")
    assert places(client) == {a: "Thesis"} and changes["done"] == []
    assert len(changes["problems"]) == 1 and not changes["can_undo"]


def test_changes_can_be_turned_down(
    client: TestClient, explainer: ObligingExplainer, workspace: str
) -> None:
    [a] = add(client, "2001.00001")
    put(client, workspace, a)
    make = change(K.CREATE_FOLDER, name="Methods", target="NEW1")
    answer = propose(client, workspace, make, change(K.MOVE, "P1", into="NEW1"))
    shown = client.post(f"{API}/changes/{answer['id']}/dismiss").json()
    assert shown["extra"]["proposal"]["dismissed"] and folders(client) == ["Thesis"]
    # The next proposal knows of it. This one can still be applied.
    propose(client, workspace, make)
    told = explainer.requests[1].conversation
    assert "(Proposed, turned down: Make the folder “Methods”" in told
    apply(client, answer)
    assert places(client) == {a: "Methods"}
    propose(client, workspace)
    assert "(Changes made: Made the folder" in explainer.requests[2].conversation


def test_nothing_outside_the_folder_can_be_reached(
    client: TestClient, explainer: ObligingExplainer, workspace: str
) -> None:
    a, b = add(client, "2001.00001", "2001.00002")
    other = folder(client, "Other")
    put(client, workspace, a)
    put(client, other, b)
    answer = propose(
        client,
        workspace,
        change(K.MOVE, "P2", into=""),
        change(K.MOVE, "P1", into="F2"),
        change(K.RENAME_FOLDER, target="F1", name="Mine"),
        change(K.DELETE_FOLDER, target="F1"),
        change(K.MOVE_FOLDER, target="F1", into="F1"),
        change(K.CREATE_FOLDER, name="New", target="NEW1"),
    )
    assert [p.title for p in explainer.requests[0].papers] == ["A Study of Topic 2001.00001"]
    proposal = answer["extra"]["proposal"]
    assert [step["text"] for step in proposal["steps"]] == ["Make the folder “New”"]
    assert proposal["left_out"]


def test_folders_are_renamed_moved_and_kept_while_in_use(
    client: TestClient, workspace: str
) -> None:
    [a] = add(client, "2001.00001")
    one, two = folder(client, "One", workspace), folder(client, "Two", workspace)
    put(client, two, a)
    answer = propose(
        client,
        workspace,
        change(K.RENAME_FOLDER, target="F2", name=" First  part "),
        change(K.MOVE_FOLDER, target="F2", into="F3"),
        change(K.MOVE_FOLDER, target="F3", into="F2"),  # inside itself by now
        change(K.DELETE_FOLDER, target="F3"),
    )
    assert len(every(answer)) == 3
    changes = apply(client, answer)
    found = {f["id"]: f for f in client.get(f"{API}/folders").json()}
    assert (found[one]["name"], found[one]["parent_id"]) == ("First part", two)
    assert two in found and "“Two” was kept" in changes["problems"][0]
    assert undo(client, answer) == []
    found = {f["id"]: f for f in client.get(f"{API}/folders").json()}
    assert (found[one]["name"], found[one]["parent_id"]) == ("One", workspace)


def test_a_folder_with_a_notebook_in_the_trash_is_kept(client: TestClient, workspace: str) -> None:
    [a] = add(client, "2001.00001")
    put(client, workspace, a)
    inner = folder(client, "Inner", workspace)
    client.delete(f"{API}/notebooks/{notebook(client, 'Draft', inner)}")
    changes = apply(client, propose(client, workspace, change(K.DELETE_FOLDER, target="F2")))
    assert changes["done"] == [] and "Inner" in folders(client)


def test_what_changed_since_is_left_alone(client: TestClient, workspace: str) -> None:
    a, b, c = add(client, "2001.00001", "2001.00002", "2001.00003")
    put(client, workspace, a, b, c)
    mine, other = folder(client, "Mine", workspace), folder(client, "Other")
    answer = propose(client, workspace, change(K.MOVE, "P1", "P2", "P3", into="F2"))
    put(client, other, a)
    client.delete(f"{API}/papers/{b}")
    changes = apply(client, answer)
    assert places(client) == {a: "Other", c: "Mine"} and len(changes["problems"]) == 2
    gone = propose(client, workspace, change(K.MOVE, "P1", into=""))
    client.delete(f"{API}/folders/{mine}")
    assert apply(client, gone)["done"] == []


def test_the_readers_later_work_is_kept_when_undoing(client: TestClient, workspace: str) -> None:
    a, b = add(client, "2001.00001", "2001.00002")
    put(client, workspace, a, b)
    mine = folder(client, "Mine", workspace)
    answer = propose(
        client,
        workspace,
        change(K.CREATE_FOLDER, name="Theirs", target="NEW1"),
        change(K.MOVE, "P1", "P2", into="NEW1"),
    )
    apply(client, answer)
    put(client, mine, a)
    theirs = next(f["id"] for f in client.get(f"{API}/folders").json() if f["name"] == "Theirs")
    folder(client, "Inside", theirs)
    kept = undo(client, answer)
    assert places(client) == {a: "Mine", b: "Thesis"}
    assert len(kept) == 2 and "Theirs" in kept[1]


def test_a_folder_that_is_there_already_is_used(client: TestClient, workspace: str) -> None:
    [a] = add(client, "2001.00001")
    put(client, workspace, a)
    folder(client, "Methods", workspace)
    answer = propose(
        client,
        workspace,
        change(K.CREATE_FOLDER, name="methods", target="NEW1"),
        change(K.MOVE, "P1", "P1", into="NEW1"),
        change(K.MOVE, "P1", into=""),
    )
    assert len(every(answer)) == 1
    apply(client, answer)
    assert places(client) == {a: "Methods"} and folders(client) == ["Methods", "Thesis"]


def test_when_there_is_nothing_to_propose(
    client: TestClient, explainer: ObligingExplainer, workspace: str
) -> None:
    [a] = add(client, "2001.00001")
    put(client, workspace, a)
    same = propose(client, workspace, change(K.MOVE, "P1", into="F1"))
    assert "already that way" in same["content"] and same["extra"] == {}
    asked = propose(client, workspace, answer="By subject or by year?")
    assert asked["content"] == "By subject or by year?" and asked["extra"] == {}
    for what in ("apply", "dismiss"):
        sent = client.post(f"{API}/changes/{asked['id']}/{what}", json={"chosen": ["1"]})
        assert sent.status_code == 404


def test_the_button_skips_the_first_question(
    client: TestClient, explainer: ObligingExplainer, workspace: str
) -> None:
    [a] = add(client, "2001.00001")
    put(client, workspace, a)
    explainer.drafts = [OrganizeDraft(answer="Nothing to do.")]
    body = {"question": "Organize it", "organize": True}
    sent = client.post(f"{API}/folders/{workspace}/chat/stream", json=body)
    lines = [json.loads(line) for line in sent.text.splitlines()]
    assert lines[0]["doing"] and lines[-1]["result"][1]["content"] == "Nothing to do."
    assert explainer.asked == []


def test_a_failed_call_saves_nothing(
    client: TestClient, explainer: ObligingExplainer, workspace: str
) -> None:
    [a] = add(client, "2001.00001")
    put(client, workspace, a)

    async def organize(request: OrganizeRequest) -> OrganizeDraft:
        raise AIProviderError("overloaded")

    explainer.organize = organize  # type: ignore[method-assign]
    sent = client.post(f"{API}/folders/{workspace}/chat/stream", json={"question": "sort"})
    assert json.loads(sent.text.splitlines()[-1])["status"] == 502
    assert client.get(f"{API}/folders/{workspace}/chat").json() == []


def test_no_other_chat_changes_anything(client: TestClient, explainer: ObligingExplainer) -> None:
    a, b = add(client, "2001.00001", "2001.00002")
    before = places(client)
    paths = [f"papers/{a}", f"reading-maps/{reading_map(client, a, b)}"]
    for path in [*paths, f"reviews/{add_review(client)}"]:
        extra = ask(client, path, "Please sort these")["extra"]
        assert not extra.keys() & {"changes", "proposal"}, path
    sent = client.post(f"{API}/assistant/chat/stream", json={"question": "sort it"})
    assert sent.status_code in (404, 405)
    assert explainer.requests == [] and places(client) == before


def test_an_empty_folder_has_nothing_to_ask_about(client: TestClient, workspace: str) -> None:
    sent = client.post(f"{API}/folders/{workspace}/chat/stream", json={"question": "sort"})
    last = json.loads(sent.text.splitlines()[-1])
    assert last["status"] == 409 and "no papers in this folder" in last["error"]


def test_a_large_folder_gets_shorter_entries() -> None:
    papers = [OrganizePaper(f"Paper {n}", ["Ada"], 2020, "word " * 100) for n in range(400)]
    block = organize_block(OrganizeRequest("q", papers, [], ["Draft"], ""))
    assert len(block) <= ORGANIZE_TOTAL_CHARS + 100
    assert "[P400] Paper 399" in block and "[N1] Draft" in block


# The assistant that was taken out on Dec 30, 2026 could delete things. That can still be undone.


def once_deleted(client: TestClient, *items: tuple[type[Any], str]) -> dict[str, Any]:
    """Delete them as that assistant did. Returns its message."""
    state: Any = client.app.state  # type: ignore[attr-defined]

    async def work() -> None:
        async with state.session_factory() as session:
            steps = []
            for kind, item_id in items:
                item = await session.get(kind, item_id)
                name = getattr(item, "title", None) or "It"
                steps.append(
                    {"op": "deleted", "key": await state.deleted.keep(session, item), "name": name}
                )
                if kind is Paper:
                    await discard_paper(state, session, item)
                else:
                    await session.delete(item)
                await session.flush()
            changes = {"done": [], "problems": [], "undo": steps, "undone": False}
            session.add(ListMessage(role="assistant", content="", extra={"changes": changes}))
            await session.commit()

    assert client.portal is not None
    client.portal.call(work)
    last: dict[str, Any] = client.get(f"{API}/assistant/chat").json()[-1]
    return last


def saved_files(client: TestClient) -> dict[str, bytes]:
    root = client.app.state.settings.storage_dir  # type: ignore[attr-defined]
    files = [p for p in root.rglob("*") if p.is_file() and "deleted" not in p.parts]
    return {str(p.relative_to(root)): p.read_bytes() for p in files}


def test_bringing_deleted_things_back(client: TestClient) -> None:
    a, b, c = add(client, "2001.00001", "2001.00002", "2001.00003")
    inside = folder(client, "Hindu LLM")
    for paper in (a, b):
        client.patch(f"{API}/papers/{paper}", json={"folder_id": inside, "summary": "Mine"})
    map_id, other = reading_map(client, a, b, c), reading_map(client, c)
    site = website(client, inside)
    note = {"page_number": 1, "y": 0.5, "text": "Remember this"}
    assert client.post(f"{API}/papers/{a}/margin-notes", json=note).status_code == 201
    ask(client, f"papers/{a}", "What is it?")
    ask(client, f"reading-maps/{other}", "What is it?")
    client.app.state.memory.path(a).write_text("My memory")  # type: ignore[attr-defined]

    def everything() -> list[Any]:
        kept = ("", "/margin-notes", "/chat", "/text", "/cost")
        found: list[Any] = [
            client.get(f"{API}/papers/{p}{part}").json() for p in (a, b) for part in kept
        ]
        chat = client.get(f"{API}/reading-maps/{other}/chat").json()
        links = client.get(f"{API}/web-links").json()
        return [*found, on_map(client, map_id), chat, links, folders(client), saved_files(client)]

    before = everything()
    message = once_deleted(
        client, (Paper, a), (Paper, b), (WebLink, site), (ReadingMap, other), (Folder, inside)
    )
    assert list(places(client)) == [c] and "Hindu LLM" not in folders(client)
    assert client.get(f"{API}/web-links").json() == []
    assert not [name for name in saved_files(client) if a in name]
    assert undo(client, message) == []
    assert everything() == before
    assert client.get(f"{API}/papers/{a}/pdf").status_code == 200


def test_what_is_deleted_is_kept_for_a_while_only(client: TestClient) -> None:
    a, b = add(client, "2001.00001", "2001.00002")
    first = once_deleted(client, (Paper, a))
    root = client.app.state.settings.storage_dir / "deleted"  # type: ignore[attr-defined]
    [old] = root.iterdir()
    os.utime(old, (0, 0))
    once_deleted(client, (Paper, b))
    assert len(list(root.iterdir())) == 1
    assert undo(client, first) == ["“A Study of Topic 2001.00001” could not be brought back."]
    assert places(client) == {}


def test_the_kept_copies_go_after_their_30_days(client: TestClient) -> None:
    a, b = add(client, "2001.00001", "2001.00002")
    once_deleted(client, (Paper, a), (Paper, b))
    state: Any = client.app.state  # type: ignore[attr-defined]
    root = state.settings.storage_dir / "deleted"
    old, new = root.iterdir()
    os.utime(old, (0, 0))

    async def a_day() -> None:
        with pytest.raises(TimeoutError):
            await asyncio.wait_for(state.deleted.clear_out_daily(), 0.5)

    assert client.portal is not None
    client.portal.call(a_day)
    assert list(root.iterdir()) == [new]
