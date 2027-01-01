"""Doing what a reader asks for in the library, and undoing it. No chat reaches the first part for
now (see app.services.organizer), so these tests call it themselves."""

import asyncio
import json
import os
from collections.abc import Callable, Sequence
from functools import partial
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, select

from app.ai.base import (
    AIProviderError,
    Change,
    ChangeKind,
    ListChatDraft,
    ListChatRequest,
    ListContext,
    OrganizeDraft,
    OrganizePaper,
    OrganizeRequest,
    PaperSuggestion,
)
from app.ai.demo_explainer import DemoExplainer
from app.ai.prompts import ORGANIZE_TOTAL_CHARS, organize_block
from app.api.discard import discard_paper
from app.db.models import ChatMessage, ListMessage
from app.domain.paper import PaperMetadata
from app.services.importer import ImportedPdf
from app.services.organizer import MAX_ADDED, Here, Organizer, Outside, chat_so_far, suggested
from app.services.paper_check import CheckedPaper
from app.services.pdf_fetcher import PdfDownloadError
from tests.conftest import FakeImporter, FakeTopicSearch
from tests.pdf_factory import make_pdf
from tests.test_list_chat import add_review

K = ChangeKind


class ObligingExplainer(DemoExplainer):
    """Takes every message as a request for changes, and answers with those it was given."""

    def __init__(self) -> None:
        self.requests: list[OrganizeRequest] = []
        self.drafts: list[OrganizeDraft] = []
        self.suggest: list[PaperSuggestion] = []
        self.meanwhile: Callable[[], None] | None = None

    async def organize(self, request: OrganizeRequest) -> OrganizeDraft:
        self.requests.append(request)
        if self.meanwhile:
            self.meanwhile()
        return self.drafts.pop(0)

    async def list_chat(self, listed: ListContext, request: ListChatRequest) -> ListChatDraft:
        if self.suggest:
            papers, self.suggest = self.suggest, []
            return ListChatDraft(answer="Try these.", papers=papers)
        return await super().list_chat(listed, request)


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


def tell(
    client: TestClient,
    path: str = "assistant",
    text: str = "Do it",
    here: Here | None = None,
    outside: Sequence[Outside] = (),
) -> dict[str, Any]:
    """The answer to a request for changes, saved in the chat it belongs to."""
    kind, _, item_id = path.partition("/")
    place = {"folders": "folder_id", "reading-maps": "map_id", "papers": "paper_id"}.get(kind)
    here = here or (Here(**{place: item_id}) if place else Here())
    state: Any = client.app.state  # type: ignore[attr-defined]

    async def work() -> None:
        organizer = Organizer(
            state.explainer,
            state.list_search,
            state.importer,
            state.storage,
            state.details,
            state.deleted,
            partial(discard_paper, state),
        )
        async with state.session_factory() as session:
            recent: Sequence[ListMessage] = []
            if place and place != "paper_id":
                asked_here = getattr(ListMessage, place) == item_id
                query = select(ListMessage).where(asked_here).order_by(ListMessage.created_at)
                recent = (await session.scalars(query)).all()
            made = await organizer.run(
                session,
                text,
                here,
                conversation=chat_so_far(recent),
                outside=[*outside, *suggested(recent)],
                on_step=lambda _: None,
                on_search=lambda _: None,
            )
            both: list[dict[str, Any]] = [
                {"role": "user", "content": text},
                {"role": "assistant", "content": made.answer, "extra": made.extra},
            ]
            for message in both:
                if place == "paper_id":
                    session.add(ChatMessage(paper_id=item_id, **message))
                else:
                    where = (
                        {"review_id" if kind == "reviews" else place: item_id} if item_id else {}
                    )
                    papers = [p.model_dump() for p in made.papers]
                    papers = papers if message["role"] == "assistant" else []
                    session.add(ListMessage(**where, papers=papers, **message))
                await session.flush()
            await session.commit()

    assert client.portal is not None
    client.portal.call(work)
    answer: dict[str, Any] = client.get(f"/api/v1/{path}/chat").json()[-1]
    return answer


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


def test_sorting_papers_into_folders_and_back(
    client: TestClient, explainer: ObligingExplainer
) -> None:
    a, b, c = add(client, "2001.00001", "2001.00002", "2001.00003")
    old = folder(client, "Old")
    client.patch(f"/api/v1/papers/{c}", json={"folder_id": old})
    explainer.drafts = [
        OrganizeDraft(
            changes=[
                change(K.CREATE_FOLDER, name="Methods", target="N1"),
                change(K.CREATE_FOLDER, name="Sparse", target="N2", into="N1"),
                change(K.MOVE, "P1", "[P3]", into="N1"),
                change(K.MOVE, "P2", into="N2"),
                change(K.DELETE_FOLDER, target="F1"),
            ],
            answer="I sorted them, with [P2] on its own in [N2].",
        )
    ]
    answer = tell(client)
    assert places(client) == {a: "Methods", c: "Methods", b: "Sparse"}
    assert answer["content"] == (
        f"I sorted them, with [A Study of Topic 2001.00002](paper:{b}) on its own in "
        "\u201cSparse\u201d."
    )
    changes = answer["extra"]["changes"]
    assert [d["text"] for d in changes["done"]] == [
        "Made the folder \u201cMethods\u201d",
        "Made the folder \u201cSparse\u201d in \u201cMethods\u201d",
        "Moved 2 papers to \u201cMethods\u201d",
        "Moved 1 paper to \u201cSparse\u201d",
        "Deleted the empty folder \u201cOld\u201d",
    ]
    assert changes["can_undo"] and "undo" not in changes
    state = explainer.requests[0].state
    assert "[F1] Old: P3" in state and "In no folder: P1, P2" in state

    assert undo(client, answer) == []
    assert places(client) == {a: "Unnamed workspace", b: "Unnamed workspace", c: "Old"}
    assert [f["name"] for f in client.get("/api/v1/folders").json()] == ["Old", "Unnamed workspace"]
    assert client.get("/api/v1/assistant/chat").json()[1]["extra"]["changes"]["undone"]
    assert client.post(f"/api/v1/changes/{answer['id']}/undo").status_code == 409


def test_suggestions_in_a_maps_chat_go_onto_the_map(
    client: TestClient, explainer: ObligingExplainer
) -> None:
    a, b = add(client, "2001.00001", "2001.00002")
    map_id = reading_map(client, a, b)
    path = f"reading-maps/{map_id}"
    explainer.suggest = [PaperSuggestion(title="Attention Is All You Need")]
    assert ask(client, path, "What is missing?")["papers"]
    explainer.drafts = [
        OrganizeDraft(changes=[change(K.ADD_TO_MAP, "S1", target="M1", position=2)], answer="Added")
    ]
    answer = tell(client, path, "Put it on my map")
    request = explainer.requests[0]
    assert [p.title for p in request.outside] == ["Attention Is All You Need"]
    assert "looking at reading map [M1]" in request.state and "What is missing?" in (
        request.conversation
    )
    first, new, last = on_map(client, map_id)
    assert (first, last) == (a, b) and new not in (a, b)
    assert [d["text"] for d in answer["extra"]["changes"]["done"]] == [
        "Added 1 paper to your library",
        "Added 1 paper to the map \u201cAttention\u201d",
    ]
    assert undo(client, answer) == []
    assert on_map(client, map_id) == [a, b]
    assert set(places(client)) == {a, b}  # the paper it had added is gone again


def test_changing_a_map(client: TestClient, explainer: ObligingExplainer) -> None:
    a, b, c = add(client, "2001.00001", "2001.00002", "2001.00003")
    map_id = reading_map(client, a, b)
    explainer.drafts = [
        OrganizeDraft(
            changes=[
                change(K.ADD_TO_MAP, "P3", "P1", target="M1"),
                change(K.REORDER_MAP, "P3", target="M1"),
                change(K.REMOVE_FROM_MAP, "P2", target="M1"),
                change(K.RENAME_MAP, target="M1", name="Better"),
                change(K.SET_STATUS, "P1", "P3", status="read"),
            ],
            answer="Done",
        )
    ]
    answer = tell(client, f"reading-maps/{map_id}")
    found = client.get(f"/api/v1/reading-maps/{map_id}").json()
    assert found["topic"] == "Better" and on_map(client, map_id) == [c, a]
    assert found["papers"][1]["reason"] == f"why {a}"
    assert {p["reading_status"] for p in found["papers"]} == {"read"}
    undo(client, answer)
    found = client.get(f"/api/v1/reading-maps/{map_id}").json()
    assert found["topic"] == "Attention" and on_map(client, map_id) == [a, b]
    assert found["papers"][0]["reading_status"] == "not_started"


def test_a_map_from_a_review(
    client: TestClient, explainer: ObligingExplainer, importer: ManyPapers
) -> None:
    review_id = add_review(client)
    [owned] = add(client, "2001.00001")
    client.patch(f"/api/v1/papers/{owned}", json={"title": "Linear Attention"})
    explainer.drafts = [
        OrganizeDraft(
            changes=[
                change(K.CREATE_MAP, "S1", "S2", target="N1", name="Linear"),
                change(K.KEEP, "S2"),
                change(K.SKIP, "S1"),
            ],
            answer="Made [N1].",
        )
    ]
    results = [
        Outside(CheckedPaper(title=p["title"], source="search", link=link), review_paper_id=p["id"])
        for p, link in zip(
            client.get(f"/api/v1/reviews/{review_id}").json()["papers"][:2],
            ["2001.00001", None],
            strict=True,
        )
    ]
    answer = tell(client, f"reviews/{review_id}", here=Here(review="Linear"), outside=results)
    listed = explainer.requests[0].outside
    assert "in the library as P1" in listed[0].facts
    assert "no open copy, so it can't be added" in listed[1].facts
    [made] = client.get("/api/v1/reading-maps").json()
    assert on_map(client, made["id"]) == [owned]
    changes = answer["extra"]["changes"]
    assert changes["problems"] == [
        "\u201cSparse Transformers\u201d was not added: it has no open copy to fetch."
    ]
    assert [p["title"] for p in answer["papers"]] == ["Sparse Transformers"]

    def decisions() -> list[str | None]:
        papers = client.get(f"/api/v1/reviews/{review_id}").json()["papers"]
        return [p["decision"] for p in papers]

    assert decisions() == ["skip", "keep", "skip"]
    undo(client, answer)
    assert decisions() == ["keep", None, "skip"]
    assert client.get("/api/v1/reading-maps").json() == []


def test_it_searches_for_papers_nobody_has_named(
    client: TestClient,
    explainer: ObligingExplainer,
    importer: ManyPapers,
) -> None:
    search = FakeTopicSearch()
    client.app.state.list_search = search  # type: ignore[attr-defined]
    empty = folder(client, "Attention")
    explainer.drafts = [
        OrganizeDraft(searches=["efficient attention"]),
        OrganizeDraft(changes=[change(K.MOVE, "S1", "S2", into="F1")], answer="Found two."),
    ]
    answer = tell(client, f"folders/{empty}", "Find two papers on attention for this folder")
    assert search.queries == [["efficient attention"]]
    assert len(explainer.requests[1].outside) == 4
    assert set(places(client).values()) == {"Attention"} and len(places(client)) == 2
    assert answer["extra"]["searched"] == ["efficient attention"]
    assert answer["extra"]["changes"]["done"][0]["text"] == (
        "Added 2 papers to \u201cAttention\u201d"
    )


def test_the_chat_beside_a_paper(client: TestClient, explainer: ObligingExplainer) -> None:
    [paper] = add(client, "2001.00001")
    explainer.drafts = [
        OrganizeDraft(changes=[change(K.CREATE_MAP, "P1", name="To read")], answer="Made it.")
    ]
    answer = tell(client, f"papers/{paper}", "Start a map with this")
    assert "reading [P1]" in explainer.requests[0].state
    assert explainer.requests[0].paper_id == paper
    assert answer["content"] == "Made it." and answer["extra"]["changes"]["can_undo"]
    assert "undo" not in client.get(f"/api/v1/papers/{paper}/chat").json()[1]["extra"]["changes"]
    undo(client, answer)
    assert client.get("/api/v1/reading-maps").json() == []


def test_the_readers_later_work_is_kept(client: TestClient, explainer: ObligingExplainer) -> None:
    a, b = add(client, "2001.00001", "2001.00002")
    mine = folder(client, "Mine")
    explainer.drafts = [
        OrganizeDraft(
            changes=[
                change(K.CREATE_FOLDER, name="Theirs", target="N1"),
                change(K.MOVE, "P1", "P2", into="N1"),
            ],
            answer="Done",
        )
    ]
    answer = tell(client)
    client.patch(f"/api/v1/papers/{a}", json={"folder_id": mine})
    theirs = next(f["id"] for f in client.get("/api/v1/folders").json() if f["name"] == "Theirs")
    folder(client, "Inside", theirs)
    kept = undo(client, answer)
    assert places(client) == {a: "Mine", b: "Unnamed workspace"}
    assert len(kept) == 2 and "Theirs" in kept[1]


def saved_files(client: TestClient) -> dict[str, bytes]:
    root = client.app.state.settings.storage_dir  # type: ignore[attr-defined]
    files = [p for p in root.rglob("*") if p.is_file() and "deleted" not in p.parts]
    return {str(p.relative_to(root)): p.read_bytes() for p in files}


def test_deleting_papers_and_bringing_them_back(
    client: TestClient, explainer: ObligingExplainer
) -> None:
    # As Postgres does: what belongs to a paper goes with it.
    engine = client.app.state.engine.sync_engine  # type: ignore[attr-defined]
    if engine.dialect.name == "sqlite":
        event.listen(engine, "connect", lambda db, _: db.execute("PRAGMA foreign_keys=ON"))
        engine.dispose(close=False)

    a, b, c = add(client, "2001.00001", "2001.00002", "2001.00003")
    inside = folder(client, "Hindu LLM")
    for paper in (a, b):
        client.patch(f"/api/v1/papers/{paper}", json={"folder_id": inside, "summary": "Mine"})
    map_id = reading_map(client, a, b, c)
    note = {"page_number": 1, "y": 0.5, "text": "Remember this"}
    assert client.post(f"/api/v1/papers/{a}/margin-notes", json=note).status_code == 201
    explainer.drafts = [OrganizeDraft(answer="Hello")]
    tell(client, f"papers/{a}")
    client.app.state.memory.path(a).write_text("My memory")  # type: ignore[attr-defined]

    def everything() -> list[Any]:
        kept = ("", "/margin-notes", "/chat", "/text", "/cost")
        found: list[Any] = [
            client.get(f"/api/v1/papers/{p}{part}").json() for p in (a, b) for part in kept
        ]
        return [*found, on_map(client, map_id), saved_files(client)]

    before = everything()
    explainer.drafts = [
        OrganizeDraft(
            changes=[
                change(K.DELETE, "P1", "[P2]", "P1"),
                change(K.DELETE_FOLDER, target="F1"),
                change(K.MOVE, "P1", into=""),
            ],
            answer="I deleted [P1] and [P2]. [P3] is left.",
        )
    ]
    answer = tell(client)
    assert list(places(client)) == [c] and on_map(client, map_id) == [c]
    assert [f["name"] for f in client.get("/api/v1/folders").json()] == ["Unnamed workspace"]
    assert client.get(f"/api/v1/papers/{a}/pdf").status_code == 404
    assert not [name for name in saved_files(client) if a in name]
    assert f"](paper:{a})" not in answer["content"] and f"](paper:{c})" in answer["content"]
    changes = answer["extra"]["changes"]
    assert [d["text"] for d in changes["done"]] == [
        "Deleted 2 papers with their notes and highlights",
        "Deleted the empty folder \u201cHindu LLM\u201d",
    ]
    assert len(changes["problems"]) == 1

    assert undo(client, answer) == []
    assert everything() == before
    assert client.get(f"/api/v1/papers/{a}/pdf").status_code == 200


def test_deleting_maps_and_websites(client: TestClient, explainer: ObligingExplainer) -> None:
    [a] = add(client, "2001.00001")
    here, other = reading_map(client, a), reading_map(client, a)
    site = client.post("/api/v1/web-links", json={"url": "https://example.com/post"}).json()["id"]
    explainer.drafts = [OrganizeDraft(answer="Hello")]
    tell(client, f"reading-maps/{other}")
    explainer.drafts = [
        OrganizeDraft(changes=[change(K.DELETE, "M1", "M2", "W1")], answer="Deleted.")
    ]
    answer = tell(client, f"reading-maps/{here}")
    assert [m["id"] for m in client.get("/api/v1/reading-maps").json()] == [here]
    assert client.get("/api/v1/web-links").json() == []
    assert list(places(client)) == [a]
    assert "this chat belongs to it" in answer["extra"]["changes"]["problems"][0]
    undo(client, answer)
    assert {m["id"] for m in client.get("/api/v1/reading-maps").json()} == {here, other}
    assert len(client.get(f"/api/v1/reading-maps/{other}/chat").json()) == 2
    assert [w["id"] for w in client.get("/api/v1/web-links").json()] == [site]


def test_the_open_paper_is_not_deleted_from_its_own_chat(
    client: TestClient, explainer: ObligingExplainer
) -> None:
    [a] = add(client, "2001.00001")
    explainer.drafts = [OrganizeDraft(changes=[change(K.DELETE, "P1")], answer="Deleted.")]
    changes = tell(client, f"papers/{a}")["extra"]["changes"]
    assert list(places(client)) == [a]
    assert changes["done"] == [] and "open here" in changes["problems"][0]


def test_what_is_deleted_is_kept_for_a_while_only(
    client: TestClient, explainer: ObligingExplainer
) -> None:
    add(client, "2001.00001", "2001.00002")
    first = OrganizeDraft(changes=[change(K.DELETE, "P1")], answer="Deleted.")
    explainer.drafts = [first, first]
    answer = tell(client)
    root = client.app.state.settings.storage_dir / "deleted"  # type: ignore[attr-defined]
    [old] = root.iterdir()
    os.utime(old, (0, 0))
    tell(client)
    assert len(list(root.iterdir())) == 1
    assert undo(client, answer) == [
        "\u201cA Study of Topic 2001.00001\u201d could not be brought back."
    ]
    assert places(client) == {}


def test_what_cannot_be_done_is_said(client: TestClient, explainer: ObligingExplainer) -> None:
    [a] = add(client, "2001.00001")
    outer = folder(client, "Outer")
    folder(client, "Inner", outer)
    client.patch(f"/api/v1/papers/{a}", json={"folder_id": outer})
    explainer.drafts = [
        OrganizeDraft(
            changes=[
                change(K.DELETE_FOLDER, target="F1"),
                change(K.MOVE_FOLDER, target="F1", into="F2"),
                change(K.MOVE, "P9", into="F1"),
                change(K.MOVE, "P1", into="F7"),
            ],
            answer="Done",
        ),
        OrganizeDraft(changes=[change(K.MOVE, "P1", into="F1")], answer="Done"),
        OrganizeDraft(answer="Which map do you mean?"),
    ]
    changes = tell(client)["extra"]["changes"]
    assert places(client) == {a: "Outer"}
    assert changes["done"] == [] and not changes["can_undo"] and len(changes["problems"]) == 3
    already = tell(client)["extra"]
    assert already["changes"]["problems"] == [
        "Nothing was changed: everything was already that way."
    ]
    question = tell(client)
    assert question["content"] == "Which map do you mean?" and question["extra"] == {}


def test_a_paper_deleted_while_the_ai_worked_is_skipped(
    client: TestClient, explainer: ObligingExplainer
) -> None:
    a, b = add(client, "2001.00001", "2001.00002")
    portal = client.portal
    assert portal is not None

    async def delete() -> None:
        from app.db.models import Paper

        async with client.app.state.session_factory() as session:  # type: ignore[attr-defined]
            await session.delete(await session.get(Paper, a))
            await session.commit()

    async def organize(request: OrganizeRequest) -> OrganizeDraft:
        await delete()
        return OrganizeDraft(
            changes=[
                change(K.CREATE_FOLDER, name="New", target="N1"),
                change(K.MOVE, "P1", "P2", into="N1"),
            ],
            answer="Done",
        )

    explainer.organize = organize  # type: ignore[method-assign]
    changes = tell(client)["extra"]["changes"]
    assert places(client) == {b: "New"} and len(changes["problems"]) == 1


def test_there_is_a_limit_to_what_is_added_at_once(
    client: TestClient, explainer: ObligingExplainer
) -> None:
    found = [
        PaperMetadata(title=f"Paper number {n}", arxiv_id=f"2001.{n:05}")
        for n in range(MAX_ADDED + 5)
    ]
    client.app.state.list_search = FakeTopicSearch(found)  # type: ignore[attr-defined]
    names = [f"S{n + 1}" for n in range(len(found))]
    explainer.drafts = [
        OrganizeDraft(searches=["numbers"]),
        OrganizeDraft(changes=[change(K.MOVE, *names)], answer="Done"),
    ]
    changes = tell(client)["extra"]["changes"]
    assert len(places(client)) == MAX_ADDED
    assert changes["problems"] == ["Stopped after adding 20 papers. Ask again to add the rest."]


def test_a_failed_call_changes_nothing(client: TestClient, explainer: ObligingExplainer) -> None:
    async def organize(request: OrganizeRequest) -> OrganizeDraft:
        raise AIProviderError("overloaded")

    explainer.organize = organize  # type: ignore[method-assign]
    with pytest.raises(AIProviderError):
        tell(client)
    assert client.get("/api/v1/assistant/chat").json() == []


def test_no_chat_changes_anything(client: TestClient, explainer: ObligingExplainer) -> None:
    a, b = add(client, "2001.00001", "2001.00002")
    inside = folder(client, "Attention")
    client.patch(f"/api/v1/papers/{a}", json={"folder_id": inside})
    before = places(client)
    places_to_ask = [
        f"papers/{a}",
        f"folders/{inside}",
        f"reading-maps/{reading_map(client, a, b)}",
        f"reviews/{add_review(client)}",
    ]
    for path in places_to_ask:
        assert "changes" not in ask(client, path, "Delete these papers")["extra"], path
    sent = client.post("/api/v1/assistant/chat/stream", json={"question": "Sort it"})
    assert sent.status_code in (404, 405)
    assert explainer.requests == [] and places(client) == before


def test_empty_places_are_not_organized(client: TestClient, explainer: ObligingExplainer) -> None:
    empty = folder(client, "Attention")
    sent = client.post(f"/api/v1/folders/{empty}/chat/stream", json={"question": "Fill it"})
    last = json.loads(sent.text.splitlines()[-1])
    assert last["status"] == 409 and "no papers in this folder" in last["error"]
    [a] = add(client, "2001.00001")
    map_id = reading_map(client, a)
    client.delete(f"/api/v1/papers/{a}")
    assert ask(client, f"reading-maps/{map_id}", "What is missing?")["content"]
    assert explainer.requests == []


def test_the_kept_copies_go_after_their_30_days(
    client: TestClient, explainer: ObligingExplainer
) -> None:
    add(client, "2001.00001", "2001.00002")
    explainer.drafts = [
        OrganizeDraft(changes=[change(K.DELETE, "P1", "P2")], answer="Deleted."),
    ]
    tell(client)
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


def test_a_large_library_gets_shorter_entries() -> None:
    papers = [OrganizePaper(f"Paper {n}", ["Ada"], 2020, "word " * 100) for n in range(400)]
    block = organize_block(OrganizeRequest("q", papers, [], ""))
    assert len(block) <= ORGANIZE_TOTAL_CHARS + 100 and "[P400] Paper 399" in block
