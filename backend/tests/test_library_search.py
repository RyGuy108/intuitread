import re
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.domain.search_text import fold, parse_search, search_text, shown_text
from tests.pdf_factory import make_pdf

SURVEY = [
    [
        "A Survey of Normalization",
        "Deep networks are hard to train, and many remedies have been proposed so far.",
        "Layer normalization is a method that rescales the inputs of each hidden layer.",
        "It is used with pre-training on large corpora before the model is fine-tuned.",
    ],
    [
        "Batch statistics are noisy when the batches are small, as others have noted.",
        "The normalization of a layer was studied before in several other settings.",
        "Generative adversarial networks (GANs) were trained with the same recipe here.",
    ],
    [
        "References",
        "J. Ba and J. Kiros. Layer normalization for recurrent networks. 2016.",
    ],
]


def add(client: TestClient, pages: list[list[str]], title: str, **form: str) -> str:
    response = client.post(
        "/api/v1/papers/upload",
        files={"file": (f"{title}.pdf", make_pdf(pages, title=title), "application/pdf")},
        data=form,
    )
    assert response.status_code == 201, response.text
    return str(response.json()["id"])


def search(client: TestClient, q: str, **params: Any) -> dict[str, Any]:
    response = client.get("/api/v1/search", params={"q": q, **params})
    assert response.status_code == 200, response.text
    return dict(response.json())


def shown(passage: dict[str, Any]) -> str:
    return "".join(part["text"] for part in passage["parts"])


def hits(passage: dict[str, Any]) -> list[str]:
    return [part["text"] for part in passage["parts"] if part["hit"]]


@pytest.mark.parametrize(
    ("page", "query"),
    [
        ("We use pre-training.", "pretraining"),
        ("We use pretraining.", "pre-training"),
        ("We use pre training.", "pre-training"),
        ("We use self-attention.", "self attention"),
        ("We use self-attention.", "attention"),
        ("A transformer.", "transformers"),
        ("Many strategies.", "strategy"),
        ("Two GANs.", "GAN"),
        ("Bayes rules apply.", '"bayes rule"'),
        ("The Poincar\u00e9 ball.", "poincare"),
        ("An e\ufb03cient model.", "efficient"),
        ("What the model says.", "the"),
        ("\u6211\u4eec\u4f7f\u7528\u6ce8\u610f\u529b\u673a\u5236", "\u6ce8\u610f\u529b"),
    ],
)
def test_words_match_however_they_are_written(page: str, query: str) -> None:
    words = search_text(page)
    folded = fold(shown_text(page))
    for term in parse_search(query).terms:
        assert any(pattern.strip("%") in words for pattern in term.patterns())
        assert re.search(term.regex, folded)


@pytest.mark.parametrize(
    ("page", "query"),
    [
        ("A gang of four.", "GAN"),
        ("We regenerate it.", "generate"),
        ("A theorem.", "theory"),
        ("Layer or norm.", '"layer norm"'),
    ],
)
def test_words_that_do_not_match(page: str, query: str) -> None:
    words = search_text(page)
    assert not all(
        any(pattern.strip("%") in words for pattern in term.patterns())
        for term in parse_search(query).terms
    )


def test_folding_keeps_every_place() -> None:
    text = shown_text("\u0130stanbul \U0001d465 na\u00efve \u00df \u2212 \u00bd")
    assert len(fold(text)) == len(text)


def test_common_words_are_dropped_only_beside_others() -> None:
    assert [t.words for t in parse_search("what is layer normalization").terms] == [
        ("layer",),
        ("normalization",),
    ]
    assert [t.words for t in parse_search("the").terms] == [("the",)]
    assert parse_search(" -- ? ").terms == ()


def test_finds_passages_with_their_pages(client: TestClient, paper_id: str) -> None:
    survey = add(client, SURVEY, "A Survey of Normalization")
    found = search(client, "layer normalization")
    assert found["total_papers"] == 1
    [paper] = found["papers"]
    assert paper["paper_id"] == survey
    first = paper["passages"][0]
    assert first["page_number"] == 1
    assert shown(first).startswith("Layer normalization is a method")
    assert hits(first) == ["Layer normalization"]
    assert (first["cut_start"], first["cut_end"]) == (False, False)
    assert first["meaning"] == "definition"
    reference = paper["passages"][-1]
    assert (reference["kind"], reference["page_number"]) == ("reference", 3)

    [gan] = search(client, "gan")["papers"][0]["passages"]
    assert gan["meaning"] == "abbreviation"
    assert hits(gan) == ["GANs"]
    assert search(client, "tokens windows")["papers"][0]["paper_id"] == paper_id
    assert search(client, "diffusion")["papers"] == []
    assert search(client, "")["papers"] == []


def test_all_passages_of_one_paper(client: TestClient) -> None:
    lines = [[f"Attention sentence number {n} is here for the reader."] for n in range(6)]
    many = add(client, lines, "Many mentions")
    [paper] = search(client, "attention")["papers"]
    assert (len(paper["passages"]), paper["total"]) == (3, 6)
    [paper] = search(client, "attention", paper_id=many)["papers"]
    assert [p["page_number"] for p in paper["passages"]] == [1, 2, 3, 4, 5, 6]


def test_own_notes_come_first(client: TestClient, paper_id: str) -> None:
    quote = "We find that global tokens are essential for question answering accuracy."
    base = f"/api/v1/papers/{paper_id}"
    rects = [{"x": 0.1, "y": 0.1, "w": 0.5, "h": 0.02}]
    mark = {"page_number": 2, "rects": rects, "quote": quote, "color": "yellow"}
    client.post(f"{base}/highlights", json={**mark, "note": "Compare with registers"})
    client.post(f"{base}/margin-notes", json={"page_number": 1, "y": 0.5, "text": "cf. registers"})
    client.patch(base, json={"summary": "Shows that sparsity is enough."})

    [paper] = search(client, "registers")["papers"]
    assert {p["kind"] for p in paper["passages"]} == {"highlight", "note"}
    assert next(p for p in paper["passages"] if p["kind"] == "highlight")["quote"] == quote
    assert search(client, "registers")["total_papers"] == 1
    [summary] = search(client, "sparsity")["papers"][0]["passages"]
    assert (summary["kind"], summary["page_number"]) == ("summary", None)

    # A highlighted sentence is listed once, as the reader's highlight.
    passages = search(client, "question answering")["papers"][0]["passages"]
    assert [p["kind"] for p in passages] == ["highlight"]


def test_capitals_mean_the_abbreviation(client: TestClient) -> None:
    add(client, SURVEY, "A Survey of Normalization")
    add(client, [["This other work was done together with Zhe Gan and others."]], "By Zhe Gan")
    assert search(client, "GAN")["total_papers"] == 1
    assert search(client, "gan")["total_papers"] == 2
    # Nobody writes this one in capitals, so any spelling will do.
    assert search(client, "ZHE")["total_papers"] == 1


def test_long_sentences_are_cut_around_the_match(client: TestClient) -> None:
    line = "the model keeps on reading more and more of the very long text"
    add(client, [[*[line] * 4, "until it meets attention somewhere", *[line] * 4]], "Long")
    [passage] = search(client, "attention")["papers"][0]["passages"]
    assert (passage["cut_start"], passage["cut_end"]) == (True, True)
    assert "attention" in shown(passage) and len(shown(passage)) <= 320


def test_scope(client: TestClient, paper_id: str) -> None:
    outer = client.post("/api/v1/folders", json={"name": "Thesis"}).json()["id"]
    inner = client.post("/api/v1/folders", json={"name": "Ch 1", "parent_id": outer}).json()["id"]
    lines = [["Global tokens are discussed in this other paper as well."]]
    filed = add(client, lines, "Another paper", folder_id=inner)

    def ids(**params: Any) -> set[str]:
        return {p["paper_id"] for p in search(client, "global tokens", **params)["papers"]}

    assert ids() == {paper_id, filed}
    assert ids(folder_id=outer) == {filed}
    assert ids(unfiled=True) == {paper_id}
    client.patch(f"/api/v1/papers/{filed}", json={"reading_status": "read"})
    assert ids(status="read") == {filed}


def test_counts_papers_without_text(client: TestClient) -> None:
    add(client, [[]], "Scanned paper")
    assert search(client, "anything")["without_text"] == 1


def test_notes_and_text_can_be_searched_apart(client: TestClient) -> None:
    paper = add(client, SURVEY, "Survey")
    other = add(client, [["Nothing on the subject is said in this one."]], "Other")
    note = client.post(
        f"/api/v1/papers/{other}/margin-notes",
        json={"page_number": 1, "x": 0.1, "y": 0.1, "text": "Compare layer normalization"},
    ).json()
    text = search(client, "layer normalization", own=False)
    assert [each["paper_id"] for each in text["papers"]] == [paper]
    assert {p["kind"] for p in text["papers"][0]["passages"]} <= {"text", "reference"}
    notes = search(client, "layer normalization", own=True)
    assert [each["paper_id"] for each in notes["papers"]] == [other]
    assert notes["total_papers"] == 1
    assert notes["papers"][0]["passages"][0]["note_id"] == note["id"]
    assert search(client, "layer normalization")["total_papers"] == 2
