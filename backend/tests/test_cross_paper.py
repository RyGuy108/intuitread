"""Asking a whole folder, and connecting a passage to the reader's other papers."""

import asyncio
import json
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.ai.base import (
    AIProviderError,
    ConnectDraft,
    Connection,
    ConnectRequest,
    Excerpt,
    FolderContext,
    FolderDraft,
    FolderRequest,
    Level,
    Relation,
    SourcePaper,
)
from app.ai.demo_explainer import DemoExplainer
from app.ai.hosted_explainer import FOLDER_SCHEMA
from app.ai.prompts import connect_instruction, folder_block, folder_instruction
from app.services.cross_paper import Listed, Sources
from app.services.library_search import PassageKind
from app.services.passages import (
    PAGES_PER_PAPER,
    Found,
    opening,
    paper_passages,
    query_words,
    readable_sentences,
)
from tests.test_anthropic_explainer import FakeClient, _explainer
from tests.test_library_search import add as upload

FULL = "Full attention takes quadratic time in the length of the sequence."
WORSE = "Truncating the input lowers the accuracy of every model that we tried."
LINEAR = "We show that attention with linear time in the sequence length is possible."
DEFINES = "Kernel attention is a method that replaces the softmax with a feature map."
MOSS = "Mosses grow slowly on the northern side of the old trees in Oregon."

SLOW_PAPER = [
    ["On Attention", FULL, "It is the main cost of training such models today."],
    ["More Results", WORSE, "The loss is largest for questions about whole books."],
    ["References", "A. Bee. Attention with linear time in the sequence length. 2020."],
]
FAST_PAPER = [["Kernels", DEFINES, LINEAR, "Its memory use stays constant as well."]]
MOSS_PAPER = [["Mosses", MOSS, "They need shade and a good deal of rain."]]


RECT = {"x": 0.1, "y": 0.1, "w": 0.5, "h": 0.02}


class ScriptedExplainer(DemoExplainer):
    """Answers as told. A script gets the sentences it was shown, by their number."""

    def __init__(self) -> None:
        self.folders: list[tuple[FolderContext, FolderRequest]] = []
        self.connects: list[ConnectRequest] = []
        self.answer = "Full attention is slow [{0}]."
        self.cites: list[str] = [FULL]
        self.look_for: list[str] = []
        self.empty = 0  # replies with nothing in them before an answer
        self.relations: list[tuple[str, Relation]] = []
        self.error: Exception | None = None

    async def ask_folder(self, folder: FolderContext, request: FolderRequest) -> FolderDraft:
        self.folders.append((folder, request))
        if self.look_for and not request.looked_for:
            return FolderDraft(look_for=self.look_for)
        if self.empty:
            self.empty -= 1
            return FolderDraft(look_for=self.look_for)
        if self.error:
            raise self.error
        openings = [p.opening for p in folder.papers if p.opening]
        numbers = _numbers([*openings, *request.excerpts])
        answer = self.answer.format(*(f"E{numbers[text]}" for text in self.cites))
        if request.on_text:
            request.on_text(answer[:-3])
            request.on_text(answer)
        return FolderDraft(answer=answer)

    async def connect(self, paper_id: str, request: ConnectRequest) -> ConnectDraft:
        self.connects.append(request)
        if self.error:
            raise self.error
        numbers = _numbers(request.excerpts)
        found = [
            Connection(sentence=numbers.get(text, 999), relation=relation, note=" How it bears. ")
            for text, relation in self.relations
        ]
        return ConnectDraft(connections=found)


def _numbers(excerpts: list[Any] | Any) -> dict[str, int]:
    return {text: e.first + n for e in excerpts for n, text in enumerate(e.sentences)}


@pytest.fixture
def explainer() -> ScriptedExplainer:
    return ScriptedExplainer()


def add(client: TestClient, pages: list[list[str]], title: str, **form: str) -> str:
    paper_id = upload(client, pages, title, **form)
    renamed = client.patch(f"/api/v1/papers/{paper_id}", json={"title": title})
    assert renamed.status_code == 200, renamed.text
    return paper_id


def folder(client: TestClient, name: str = "Attention", parent: str | None = None) -> str:
    body = {"name": name, "parent_id": parent}
    response = client.post("/api/v1/folders", json=body)
    assert response.status_code == 201, response.text
    return str(response.json()["id"])


def ask(client: TestClient, folder_id: str, question: str) -> list[dict[str, Any]]:
    response = client.post(f"/api/v1/folders/{folder_id}/chat/stream", json={"question": question})
    assert response.status_code == 200, response.text
    return [json.loads(line) for line in response.text.splitlines()]


def passages(request: FolderRequest) -> str:
    return " ".join(text for e in request.excerpts for text in e.sentences)


# Finding passages


def test_different_forms_of_a_word_are_one() -> None:
    assert query_words("How is the scaling scaled?") == ["scal", "scal"]
    assert query_words("What is it about?") == []


def test_only_whole_sentences_are_shown() -> None:
    text = (
        "Table 2: Results of all the models\nModel Size Score Time\nBase Large Small 0.91 0.96\n"
        "This is a whole sentence of the paper, which is as long as a line.\n"
        "And this one goes on over the page without"
    )
    assert readable_sentences(text) == [
        "This is a whole sentence of the paper, which is as long as a line.",
        "And this one goes on over the page without",
    ]


def test_sentences_that_give_numbers_are_read() -> None:
    told = [
        "At n = 100, Theorem 1.2 gives at most 118 edges (or 117 in the bipartite case), compared "
        "with 123 and 122 in [8], while lowering the leading coefficient from 29/24 by 1/120.",
        "Females slept more than males (main effect of sex: F(1, 32) = 5.89, p = 0.021, η = 0.16).",
    ]
    for sentence in told:
        assert readable_sentences(sentence) == [sentence]
    for symbols in (
        "0 ≤ 2m − 12f = 2m − 12(m − n + χ), 5m ≤ 6(n − χ).",
        "Ours 2.41 9.68 2.45 9.73 2.38 9.83 2.20 9.89.",
    ):
        assert readable_sentences(symbols) == []


def test_the_best_sentence_may_be_on_a_page_that_is_not_among_the_best() -> None:
    often = (
        "In total there were nine. Night fell on the cages. The female left. Some mice like sleep."
    )
    pages = [(n, often) for n in range(1, PAGES_PER_PAPER + 3)]
    filler = " ".join(f"The chamber was cleaned before session {n} began again." for n in range(30))
    answer = "Total sleep fell significantly in female mice only."
    pages.append((20, f"{filler} {answer}"))
    found = paper_passages(pages, "total sleep fell in female mice", max_chars=800)
    assert found[0][0] == 20
    assert answer in found[0][1]


def test_an_opening_is_the_abstract() -> None:
    page = f"A Title\nAda Bee, Some University\nAbstract\n{FULL} {WORSE}\n1 Introduction\n" + MOSS
    assert opening(page)[0] == FULL
    assert opening(page, 70) == (FULL,)


# Citing by number


def _sources() -> Sources:
    sources = Sources(
        [
            Listed("aaa", "On [Attention]", ["Vaswani, A.", "Noam Shazeer", "Niki Parmar"], 2017),
            Listed("bbb", "Untitled Notes", [], None),
        ]
    )
    sources.add(Found("aaa", 3, ("One.", "Two.", "Three.")))
    sources.add(Found("bbb", 1, ("Four.",), PassageKind.HIGHLIGHT, note="Check this"))
    return sources


def test_numbers_become_links_to_sentences() -> None:
    text = "[P1] is fast [E1, E2]. So is [P2] [E4]; again [E1-E2] [E3]. Not [E9] or [P7]."
    linked, cited = _sources().link(text)
    assert linked == (
        "[Vaswani et al. 2017](paper:aaa) is fast ([p.\u00a03](cite:0)). So is "
        "[Untitled Notes](paper:bbb) ([your highlight, p.\u00a01](cite:1)); again "
        "([Vaswani et al. 2017, p.\u00a03](cite:0)) ([p.\u00a03](cite:2)). Not or."
    )
    assert [c.quote for c in cited] == ["One. Two.", "Four.", "Three."]
    assert cited[1].note == "Check this"


def test_a_paper_is_named_again_on_a_new_line_or_after_two() -> None:
    linked, _ = _sources().link("[P1] is fast.\n\nIt is [E1]. [P1, P2] are [E3].")
    assert linked.count("[Vaswani et al. 2017, p.\u00a03]") == 2


def test_sentences_that_do_not_follow_on_are_not_run_together() -> None:
    linked, cited = _sources().link("So [E1, E3].")
    assert [c.quote for c in cited] == ["One.", "Three."]
    assert linked.count("cite:") == 2


@pytest.mark.parametrize("cut", ["[", "[E", "[E1", "[E1, ", "[E1 and E", "[P"])
def test_a_half_written_number_is_held_back(cut: str) -> None:
    assert _sources().link_so_far(f"It is fast {cut}") == "It is fast"


# Ask a folder


def test_asking_a_folder(client: TestClient, explainer: ScriptedExplainer) -> None:
    top = folder(client)
    inner = folder(client, "Fast", parent=top)
    slow = add(client, SLOW_PAPER, "Slow", folder_id=top)
    fast = add(client, FAST_PAPER, "Fast", folder_id=inner)
    add(client, MOSS_PAPER, "Mosses")
    explainer.answer = "It is slow [{0}], but need not be [{1}]. It costs accuracy [{2}] [E999]."
    explainer.cites = [FULL, LINEAR, WORSE]
    *words, last = ask(client, top, "How does the accuracy of truncating compare?")

    context, request = explainer.folders[0]
    assert context.name == "Attention"
    assert [p.title for p in context.papers] == ["Slow", "Fast"]  # with the folder inside it
    assert WORSE in passages(request)
    assert MOSS not in passages(request)

    question, answer = last["result"]
    assert question["content"] == "How does the accuracy of truncating compare?"
    assert answer["content"] == "".join(w["text"] for w in words)
    assert answer["content"].endswith("It costs accuracy ([Slow, p.\u00a02](cite:2)).")
    assert [(q["paper_id"], q["page_number"], q["quote"]) for q in answer["quotes"]] == [
        (slow, 1, FULL),
        (fast, 1, LINEAR),
        (slow, 2, WORSE),
    ]

    assert [m["role"] for m in client.get(f"/api/v1/folders/{top}/chat").json()] == [
        "user",
        "assistant",
    ]
    assert client.get(f"/api/v1/folders/{inner}/chat").json() == []

    explainer.cites = [FULL] * 3
    ask(client, top, "And why?")
    follow_up = explainer.folders[1][1]
    # A short follow-up is about what was asked before it, and remembers the answer in words.
    assert WORSE in passages(follow_up)
    assert "It costs accuracy (Slow, p.\u00a02)." in follow_up.conversation

    assert client.delete(f"/api/v1/folders/{top}/chat").status_code == 204
    assert client.get(f"/api/v1/folders/{top}/chat").json() == []
    ask(client, top, "Is it slow?")
    assert client.delete(f"/api/v1/folders/{top}").status_code == 204


def test_other_words_are_looked_for_when_asked(
    client: TestClient, explainer: ScriptedExplainer
) -> None:
    top = folder(client)
    add(client, SLOW_PAPER, "Slow", folder_id=top)
    explainer.look_for = ["whole books", "  ", "whole books"]
    explainer.answer = "Books suffer most [{0}]."
    explainer.cites = ["The loss is largest for questions about whole books."]
    first, *_, last = ask(client, top, "Quadratic?")
    assert first["searching"] == ["whole books"]
    before, after = (request for _, request in explainer.folders)
    assert "whole books" not in passages(before)
    assert after.looked_for == ["whole books"]
    assert "whole books" in passages(after)
    answer = last["result"][1]
    assert answer["extra"]["searched"] == ["whole books"]
    assert answer["quotes"][0]["page_number"] == 2


@pytest.mark.parametrize("look_for", [[], ["whole books"]])
def test_a_reply_without_an_answer_is_asked_for_again(
    client: TestClient, explainer: ScriptedExplainer, look_for: list[str]
) -> None:
    """Also when it asks to look again after the app has looked."""
    top = folder(client)
    add(client, SLOW_PAPER, "Slow", folder_id=top)
    explainer.look_for = look_for
    explainer.empty = 1
    last = ask(client, top, "Is attention slow?")[-1]
    assert last["error"] is None
    assert last["result"][1]["content"].startswith("Full attention is slow")
    *before, insisting = [request for _, request in explainer.folders]
    assert insisting.must_answer and not any(request.must_answer for request in before)
    assert list(insisting.looked_for) == look_for
    assert insisting.excerpts == before[-1].excerpts

    explainer.empty = 2
    assert "wrote no answer" in ask(client, top, "Is attention slow?")[-1]["error"]


def test_the_readers_own_words_count(client: TestClient, explainer: ScriptedExplainer) -> None:
    top = folder(client)
    paper = add(client, SLOW_PAPER, "Slow", folder_id=top)
    mark = {"page_number": 2, "rects": [RECT], "quote": WORSE, "note": "Contradicts Lee on dropout"}
    assert client.post(f"/api/v1/papers/{paper}/highlights", json=mark).status_code == 201
    ask(client, top, "What did I note about dropout?")
    excerpt = next(e for e in explainer.folders[0][1].excerpts if "dropout" in e.label)
    assert excerpt.label.startswith("highlighted by the reader")


def test_a_scan_is_named_as_left_out(client: TestClient, explainer: ScriptedExplainer) -> None:
    top = folder(client)
    add(client, SLOW_PAPER, "Slow", folder_id=top)
    add(client, [[]], "A Scan", folder_id=top)
    assert ask(client, top, "Is it slow?")[-1]["result"][1]["extra"]["unread"] == ["A Scan"]


def test_a_folder_that_cannot_be_asked(client: TestClient, explainer: ScriptedExplainer) -> None:
    top = folder(client)
    assert ask(client, "nope", "Hello?")[-1]["status"] == 404
    add(client, SLOW_PAPER, "Slow", folder_id=top)
    explainer.error = AIProviderError("overloaded")
    assert ask(client, top, "Is it slow?")[-1] | {"text": None} == {
        "searching": None,
        "doing": None,
        "text": None,
        "points": None,
        "quotes": None,
        "restart": False,
        "result": None,
        "error": "overloaded",
        "status": 502,
    }
    assert client.get(f"/api/v1/folders/{top}/chat").json() == []


# Connect a passage


def test_connecting_a_passage(client: TestClient, explainer: ScriptedExplainer) -> None:
    slow = add(client, SLOW_PAPER, "Slow")
    fast = add(client, FAST_PAPER, "Fast")
    add(client, MOSS_PAPER, "Mosses")
    body = {"text": FULL, "page_number": 1}

    near = client.post(f"/api/v1/papers/{slow}/connect/nearby", json=body).json()
    assert near["searched"] == 2
    assert [(p["paper_id"], p["quote"]) for p in near["passages"]] == [(fast, LINEAR)]
    assert not explainer.connects

    explainer.relations = [
        (LINEAR, Relation.CONTRADICTS),
        ("Never shown.", Relation.AGREES),
        (LINEAR, Relation.ADDS),
        (DEFINES, Relation.DEFINES),
    ]
    found = client.post(f"/api/v1/papers/{slow}/connect", json=body).json()
    assert [(c["relation"], c["note"], c["passage"]["quote"]) for c in found] == [
        ("contradicts", "How it bears.", LINEAR),
        ("defines", "How it bears.", DEFINES),
    ]
    assert found[0]["passage"]["title"] == "Fast"
    assert [p.title for p in explainer.connects[0].papers] == ["Fast"]

    explainer.error = AIProviderError("overloaded")
    assert client.post(f"/api/v1/papers/{slow}/connect", json=body).status_code == 502


def test_nothing_close_needs_no_ai(client: TestClient, explainer: ScriptedExplainer) -> None:
    slow = add(client, SLOW_PAPER, "Slow")
    body = {"text": FULL, "page_number": 1}
    near = client.post(f"/api/v1/papers/{slow}/connect/nearby", json=body).json()
    assert near == {"searched": 0, "passages": []}
    add(client, MOSS_PAPER, "Mosses")
    assert client.post(f"/api/v1/papers/{slow}/connect", json=body).json() == []
    assert not explainer.connects


def test_a_list_of_references_is_no_evidence(client: TestClient) -> None:
    add(client, SLOW_PAPER, "Slow")
    fast = add(client, FAST_PAPER, "Fast")
    body = {"text": LINEAR, "page_number": 1}
    near = client.post(f"/api/v1/papers/{fast}/connect/nearby", json=body).json()
    assert [p["page_number"] for p in near["passages"]] == [1]


def test_finding_a_source_for_a_sentence_of_ones_own(
    client: TestClient, explainer: ScriptedExplainer
) -> None:
    empty = client.post("/api/v1/sources/find", json={"text": FULL}).json()
    assert empty == {"searched": 0, "passages": []}
    slow = add(client, SLOW_PAPER, "Slow")
    fast = add(client, FAST_PAPER, "Fast")
    add(client, MOSS_PAPER, "Mosses")
    client.patch(f"/api/v1/papers/{slow}", json={"summary": FULL})

    found = client.post("/api/v1/sources/find", json={"text": FULL}).json()
    assert found["searched"] == 3
    # The paper being read can be the source too, but what the reader wrote about it cannot.
    assert {p["paper_id"] for p in found["passages"]} == {slow, fast}
    assert {p["kind"] for p in found["passages"]} == {"text"}
    assert not explainer.connects
    assert client.post("/api/v1/sources/find", json={"text": "  "}).status_code == 422


def test_a_repeated_sentence_is_one_source(client: TestClient) -> None:
    add(client, [*SLOW_PAPER, *SLOW_PAPER], "Slow")
    found = client.post("/api/v1/sources/find", json={"text": FULL}).json()["passages"]
    assert found
    assert len({(p["page_number"], p["quote"]) for p in found}) == len(found)


def test_the_papers_of_a_reference_list(client: TestClient) -> None:
    slow, fast = add(client, SLOW_PAPER, "Slow"), add(client, FAST_PAPER, "Fast")
    found = client.post("/api/v1/papers/to-cite", json={"ids": [fast, "gone", slow, fast]}).json()
    assert [paper["title"] for paper in found] == ["Fast", "Slow"]
    assert "abstract" in found[0]


# What the model is sent


PAPERS = [SourcePaper("On Attention", ["A", "B", "C", "D"], 2017, Excerpt(1, 1, 1, ["One."]))]


def test_the_folder_is_cached_and_the_passages_are_not() -> None:
    client = FakeClient(json.dumps({"look_for": [], "answer": "Yes [E1]."}))
    request = FolderRequest("Is it?", Level.GRAD, [Excerpt(1, 4, 2, ["Two.", "Three."], "noted")])
    draft = asyncio.run(_explainer(client).ask_folder(FolderContext("Mine", PAPERS), request))
    assert draft.answer == "Yes [E1]."
    sent = client.calls[0]
    assert "[P1] On Attention (A, B, C et al., 2017)\n[E1] One." in sent["system"][-1]["text"]
    assert sent["system"][-1]["cache_control"]
    assert "[P1], p. 4, noted: [E2] Two. [E3] Three." in json.dumps(sent["messages"])


def test_an_answer_that_must_come_is_asked_for_in_the_format_the_folder_is_cached_with() -> None:
    client = FakeClient(json.dumps({"answer": "Yes [E1]."}))
    request = FolderRequest("Is it?", Level.GRAD, [], must_answer=True)
    draft = asyncio.run(_explainer(client).ask_folder(FolderContext("Mine", PAPERS), request))
    assert draft.answer == "Yes [E1]."
    sent = client.calls[0]
    assert len(client.calls) == 1
    assert sent["output_config"]["format"]["schema"] == FOLDER_SCHEMA
    assert "a question to answer now" in json.dumps(sent["messages"])


def test_connecting_asks_for_a_quick_answer() -> None:
    reply = {"connections": [{"sentence": 2, "note": "So.", "relation": "agrees"}]}
    client = FakeClient(json.dumps(reply))
    request = ConnectRequest(
        Level.GRAD, "A claim.", 3, "Mine", PAPERS, [Excerpt(1, 4, 2, ["Two."])]
    )
    draft = asyncio.run(_explainer(client).connect("p", request))
    assert draft.connections == [Connection(sentence=2, relation=Relation.AGREES, note="So.")]
    assert client.calls[0]["output_config"]["effort"] == "low"
    assert "<selected>\nA claim.\n</selected>" in connect_instruction(request)


def test_what_was_looked_for_is_said() -> None:
    request = FolderRequest("Why?", Level.GRAD, [], looked_for=["other words"])
    assert "The app has looked for: other words." in folder_instruction(request)
    assert "'Mine'" in folder_block(FolderContext("Mine", PAPERS))
