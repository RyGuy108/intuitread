"""Asking from a notebook, about everything the reader has."""

import asyncio
import json
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.ai.base import (
    Excerpt,
    FolderRequest,
    Level,
    LibraryContext,
    NotebookText,
    SourcePaper,
    Writing,
)
from app.ai.hosted_explainer import with_turns
from app.ai.prompts import (
    FOLDER_SYSTEM_PROMPT,
    LIST_SYSTEM_PROMPT,
    SYSTEM_PROMPT,
    WRITES_NOTHING,
    WRITING_SYSTEM_PROMPT,
    folder_block,
    folder_instruction,
    folder_rules,
)
from app.core.viewer import LOCAL_USER_ID
from app.services.notebooks import around, written
from tests.test_caching import Clock, clock, make  # noqa: F401
from tests.test_cross_paper import (
    FAST_PAPER,
    FULL,
    LINEAR,
    MOSS,
    MOSS_PAPER,
    SLOW_PAPER,
    WORSE,
    ScriptedExplainer,
    add,
    folder,
    passages,
)

API = "/api/v1"


@pytest.fixture
def explainer() -> ScriptedExplainer:
    return ScriptedExplainer()


def _paragraph(*texts: str) -> dict[str, Any]:
    content = [{"type": "text", "text": text} for text in texts]
    return {"type": "paragraph", "content": content}


def _notebook(client: TestClient, title: str, *blocks: dict[str, Any]) -> str:
    made = client.post(f"{API}/notebooks", json={"title": title}).json()
    saved = client.put(
        f"{API}/notebooks/{made['id']}/content",
        json={"content": {"type": "doc", "content": list(blocks)}, "revision": made["revision"]},
    )
    assert saved.status_code == 200, saved.text
    return str(made["id"])


def _ask(client: TestClient, notebook: str, question: str, **more: str) -> list[dict[str, Any]]:
    response = client.post(
        f"{API}/notebooks/{notebook}/chat/stream", json={"question": question, **more}
    )
    assert response.status_code == 200, response.text
    return [json.loads(line) for line in response.text.splitlines()]


def test_asking_from_a_notebook(client: TestClient, explainer: ScriptedExplainer) -> None:
    speed = folder(client, "Speed")
    slow = add(client, SLOW_PAPER, "Slow", folder_id=speed)
    add(client, FAST_PAPER, "Fast")
    add(client, MOSS_PAPER, "Mosses")
    trees = _notebook(client, "Trees", _paragraph("Mosses need shade in Oregon."))
    essay = _notebook(client, "Essay", _paragraph("Attention is slow for long books."))
    explainer.answer = "[P1] finds it slow [{0}], as you wrote in [N1, N2]."

    *words, last = _ask(client, essay, "Is full attention slow for a long sequence?")
    context, request = explainer.folders[0]
    assert isinstance(context, LibraryContext)
    assert [paper.title for paper in context.papers] == ["Slow", "Fast", "Mosses"]
    assert "- Speed. Papers: P1" in context.outline
    assert context.notebooks == ["Trees", "Essay"]
    assert request.writing and request.writing.notebook.notebook == 2
    assert "Attention is slow for long books." in request.writing.notebook.text
    assert FULL in passages(request)

    question, answer = last["result"]
    assert question["content"] == "Is full attention slow for a long sequence?"
    assert f"[Trees](notebook:{trees}), [Essay](notebook:{essay})" in answer["content"]
    assert f"(paper:{slow})" in answer["content"]
    assert [(q["paper_id"], q["quote"]) for q in answer["quotes"]] == [(slow, FULL)]
    assert "[N" not in "".join(w.get("text", "") for w in words)

    assert len(client.get(f"{API}/notebooks/{essay}/chat").json()) == 2
    assert client.get(f"{API}/notebooks/{trees}/chat").json() == []
    # It is told of in words the next time, and the notebook itself is as it was.
    _ask(client, essay, "And why?")
    said = explainer.folders[1][1].conversation
    assert "as you wrote in Trees, Essay" in said and "notebook:" not in said
    kept = client.get(f"{API}/notebooks/{essay}").json()["content"]
    assert kept["content"] == [_paragraph("Attention is slow for long books.")]

    assert client.delete(f"{API}/notebooks/{essay}/chat").status_code == 204
    assert client.get(f"{API}/notebooks/{essay}/chat").json() == []


def test_what_is_selected_is_looked_for_too(
    client: TestClient, explainer: ScriptedExplainer
) -> None:
    add(client, SLOW_PAPER, "Slow")
    add(client, MOSS_PAPER, "Mosses")
    _notebook(client, "Trees", _paragraph("Mosses like old trees."), _paragraph("Bread is good."))
    essay = _notebook(client, "Essay", _paragraph("Truncating the input lowers the accuracy."))
    explainer.answer, explainer.cites = "It does [{0}].", [WORSE]
    _ask(client, essay, "What have I missed?", selection="Truncating the input lowers accuracy")
    request = explainer.folders[0][1]
    assert WORSE in passages(request) and MOSS not in passages(request)
    assert request.writing and request.writing.others == []

    # The words of the asking are not looked for: a paper here has one about "paragraph".
    add(client, [["Bears", "Every paragraph of our notes bears on papers about large bears."]], "B")
    explainer.cites = [MOSS]
    _ask(
        client,
        essay,
        "What in my notes bears on this paragraph?",
        paragraph="Mosses grow on old trees",
    )
    request = explainer.folders[1][1]
    assert MOSS in passages(request) and "large bears" not in passages(request)
    assert request.writing and request.writing.others == [NotebookText(1, "Mosses like old trees.")]


def test_the_folders_question_stands_in_for_writing(
    client: TestClient, explainer: ScriptedExplainer
) -> None:
    top = folder(client, "Trees")
    inner = folder(client, "Drafts", parent=top)
    client.patch(f"{API}/folders/{top}", json={"topic": "Why do mosses grow so slowly?"})
    add(client, MOSS_PAPER, "Mosses", folder_id=top)
    essay = _notebook(client, "Essay")
    client.patch(f"{API}/notebooks/{essay}", json={"folder_id": inner})
    explainer.answer, explainer.cites = "Slowly [{0}].", [MOSS]
    _ask(client, essay, "Where do my papers disagree?")
    request = explainer.folders[0][1]
    assert MOSS in passages(request)
    assert request.writing and "Why do mosses grow so slowly?" in request.writing.state


def test_it_looks_again_in_other_words(client: TestClient, explainer: ScriptedExplainer) -> None:
    add(client, FAST_PAPER, "Fast")
    essay = _notebook(client, "Essay")
    explainer.look_for = ["linear time attention"]
    explainer.answer, explainer.cites = "It can be [{0}].", [LINEAR]
    events = _ask(client, essay, "Could it be quicker?")
    assert events[-1]["result"][1]["extra"]["searched"] == ["linear time attention"]


def test_the_library_reads_the_same_until_it_changes(
    client: TestClient, explainer: ScriptedExplainer
) -> None:
    paper = add(client, SLOW_PAPER, "Slow")
    first = _notebook(client, "First", _paragraph("One."))
    second = _notebook(client, "Second", _paragraph("Two."))
    explainer.answer, explainer.cites = "Nothing.", []
    _ask(client, first, "Is attention slow?")
    # Reading, writing and asking elsewhere change nothing in what is kept in the cache.
    client.patch(f"{API}/papers/{paper}", json={"reading_status": "read"})
    revision = client.get(f"{API}/notebooks/{first}").json()["revision"]
    client.put(
        f"{API}/notebooks/{first}/content",
        json={"content": {"type": "doc", "content": [_paragraph("New")]}, "revision": revision},
    )
    _ask(client, second, "Is attention slow?")
    before, after = (context for context, _ in explainer.folders)
    assert folder_block(before) == folder_block(after)
    assert before.saved_as == after.saved_as == f"library:{LOCAL_USER_ID}"
    writing = explainer.folders[1][1].writing
    assert writing and "have read: P1" in writing.state


def test_a_notebook_in_a_folder_is_asked_about_its_research(
    client: TestClient, explainer: ScriptedExplainer
) -> None:
    thesis = folder(client, "Thesis")
    speed = folder(client, "Speed", parent=thesis)
    deep = folder(client, "Linear", parent=speed)
    slow = add(client, SLOW_PAPER, "Slow", folder_id=thesis)
    add(client, FAST_PAPER, "Fast", folder_id=folder(client, "Elsewhere"))
    _notebook(client, "Loose")
    essay = _notebook(client, "Essay", _paragraph(FULL))
    client.patch(f"{API}/notebooks/{essay}", json={"folder_id": deep})
    explainer.answer, explainer.cites = "Nothing.", []
    _ask(client, essay, "Is attention slow or linear?")
    context, asked = explainer.folders[-1]
    # From the innermost folder up to the outermost, and nothing of another one.
    assert [paper.title for paper in context.papers] == ["Slow"]
    assert context.notebooks == ["Essay"]
    assert context.saved_as == f"library:{LOCAL_USER_ID}:{thesis}"
    assert "Elsewhere" not in context.outline and "Linear (inside Speed)" in context.outline
    assert asked.excerpts and {excerpt.paper for excerpt in asked.excerpts} == {1}

    found = client.post(f"{API}/sources/find", json={"text": FULL, "folder_id": deep}).json()
    assert found["searched"] == 1
    assert {passage["paper_id"] for passage in found["passages"]} == {slow}


def test_only_a_notebook_that_is_there_can_be_asked(client: TestClient) -> None:
    essay = _notebook(client, "Essay")
    assert client.post(f"{API}/notebooks/{essay}/keep-ready").status_code == 204
    assert client.post(f"{API}/notebooks/x/keep-ready").status_code == 404
    lost = _ask(client, "x", "Is it slow?")
    assert "error" in lost[-1]


LIBRARY = LibraryContext(
    "",
    [SourcePaper(f"A title of a paper, number {n}", ["Ada"], 2020) for n in range(200)],
    "library:a",
    outline="Folders:\n- Speed",
    notebooks=["Essay"],
)


def _request(text: str, said: str = "") -> FolderRequest:
    excerpts = [Excerpt(1, 1, 1, [FULL])]
    writing = Writing(NotebookText(1, text), paragraph="Two.")
    return FolderRequest("Why?", Level.GRAD, excerpts=excerpts, conversation=said, writing=writing)


def test_what_changes_most_comes_last() -> None:
    turns = "Reader: A?\n\nYou: B."
    asked = folder_instruction(_request("Mine.", turns))
    order = ["<conversation>", "<notebook>", "Two.", "<passages>", "Question: Why?"]
    places = [asked.index(part) for part in order]
    assert places == sorted(places) and places[0] == 0
    assert len(with_turns(asked).earlier) == 1
    for rules in (SYSTEM_PROMPT, LIST_SYSTEM_PROMPT, FOLDER_SYSTEM_PROMPT):
        assert WRITES_NOTHING in rules
    assert folder_rules(LIBRARY) == WRITING_SYSTEM_PROMPT != FOLDER_SYSTEM_PROMPT


def test_the_next_question_reads_the_library_from_the_cache(clock: Clock) -> None:  # noqa: F811
    explainer, uses = make(clock)

    async def run() -> None:
        await explainer.ask_folder(LIBRARY, _request("One."))
        clock.now += 60
        await explainer.ask_folder(LIBRARY, _request("One. Two, and more."))

    asyncio.run(run())
    first, second = uses
    assert second.cache_read >= first.cache_write_5m > 1500


def test_a_notebook_as_the_ai_reads_it() -> None:
    cite = {"type": "citation", "attrs": {"paperId": "a", "page": 4}}
    web = {"type": "citation", "attrs": {"work": {"title": "A blog"}}}
    item = {"type": "listItem", "content": [_paragraph("An item")]}
    document = {
        "type": "doc",
        "content": [
            {
                "type": "heading",
                "attrs": {"level": 1},
                "content": [{"type": "text", "text": "Top"}],
            },
            {"type": "paragraph", "content": [{"type": "text", "text": "So "}, cite, web]},
            {"type": "bulletList", "content": [item]},
            {"type": "passage", "attrs": {"paperId": "a", "quote": "A quote."}},
            _paragraph("End."),
        ],
    }
    assert written(document, {"a": 3}) == [
        "## Top",
        "So [P3, p. 4][A blog]",
        "- An item",
        "> A quote. [P3]",
        "End.",
    ]


def test_of_a_long_notebook_the_part_being_written_is_shown() -> None:
    blocks = ["## Start", *(f"Paragraph {n} " + "word " * 40 for n in range(100)), "## End"]
    shown = around(blocks, "Paragraph 50 word", 2_000)
    assert "## Start" in shown and "## End" in shown and "Paragraph 50 " in shown
    assert "Paragraph 10 " not in shown and len(shown) < 2_300
