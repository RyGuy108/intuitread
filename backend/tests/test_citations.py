"""Citations and the reader's library: reading reference lists, and what a cited paper says."""

from fastapi.testclient import TestClient

from app.services.cited_passage import claim_at
from app.services.references import cited_in, ids_in, parse_reference, read_references
from tests.conftest import FakeLookup
from tests.pdf_factory import make_pdf

RESIDUAL = "[1] Kaiming He and Jian Sun. Deep residual learning for image recognition. CVPR, 2016."
MEMORY = "[2] Sepp Hochreiter and J. Schmidhuber. Long short-term memory. Neural Computation, 1997."
ATTENTION = "[3] Ashish Vaswani and Noam Shazeer. Attention is all you need. NeurIPS, 2017."
SHORTCUTS = "Shortcut connections are those that skip one or more layers of the network [1]."


def _upload(
    client: TestClient,
    title: str,
    body: list[str],
    references: list[str],
    folder: str | None = None,
) -> str:
    pdf = make_pdf([[title, *body], ["References", *references]], title=title)
    response = client.post(
        "/api/v1/papers/upload",
        files={"file": (f"{title}.pdf", pdf, "application/pdf")},
        data={"folder_id": folder} if folder else {},
    )
    assert response.status_code == 201, response.text
    paper_id: str = response.json()["id"]
    return paper_id


def _residual(client: TestClient) -> str:
    body = [
        "Deeper neural networks are more difficult to train than shallow ones.",
        SHORTCUTS,
        "We evaluate the method on a large collection of labelled photographs.",
    ]
    older = "[1] Christopher Bishop. Neural networks for pattern recognition. Oxford, 1995."
    return _upload(client, "Deep residual learning for image recognition", body, [older])


def test_reads_entries_in_the_usual_styles() -> None:
    read = [
        parse_reference(text)
        for text in (
            RESIDUAL,
            "[30] Ofir Press and Lior Wolf. Using the output embedding to improve language "
            "models. arXiv:1608.05859, 2016.",
            "Kingma, D. P., & Ba, J. (2015). Adam: A method for stochastic optimization. ICLR.",
            'S. Hochreiter and J. Schmidhuber, "Long short-term memory," Neural Comput., 1997.',
        )
    ]
    assert [(r.title, r.byline, r.year) for r in read] == [
        ("Deep residual learning for image recognition", "He et al.", 2016),
        ("Using the output embedding to improve language models", "Press et al.", 2016),
        ("Adam: A method for stochastic optimization", "Kingma et al.", 2015),
        ("Long short-term memory", "Hochreiter et al.", 1997),
    ]


def test_finds_the_entries_a_sentence_cites() -> None:
    numbered = read_references(["Text.\nReferences\n" + "\n".join([RESIDUAL, MEMORY, ATTENTION])])
    assert [r.key for r in cited_in("As in [1, 3] and [2-3].", numbered)] == ["1", "3", "2"]
    named = read_references(
        [
            "Text.\nReferences\n"
            "Kaiming He and Jian Sun. Deep residual learning for image recognition. CVPR, 2016.\n"
            "Ashish Vaswani and Noam Shazeer. Attention is all you need. NeurIPS, 2017.\n"
        ]
    )
    cited = cited_in("Attention (Vaswani et al., 2017) replaced it.", named)
    assert [r.title for r in cited] == ["Attention is all you need"]


def test_reads_the_ids_an_entry_prints() -> None:
    assert ids_in("A. Author. A title. arXiv preprint arXiv:1607.06450, 2016.")[0] == "1607.06450"
    assert ids_in("A. Author. A title. doi:10.1000/xyz.12.") == (None, "10.1000/xyz.12")
    assert ids_in("A. Author. A title. Journal 1234.56789, 2016.") == (None, None)


def test_takes_the_sentence_around_a_citation_and_what_it_is_for() -> None:
    context = (
        "It works well.\nWe employ a residual connection [1] around each of the two sub-\n"
        "layers, followed by layer normalization [2]. That is all."
    )
    claim = claim_at(context, context.index("2]"))
    assert claim.text.startswith("We employ a residual connection [1]")
    assert claim.text.endswith("followed by layer normalization [2].")
    assert claim.part == "around each of the two sublayers, followed by layer normalization"
    first = claim_at(context, context.index("1]"))
    assert first.part == "We employ a residual connection"
    # Alone in its sentence, a citation is for all of it.
    assert claim_at("Networks learn [4] by example.", 16).part == ""
    assert (
        claim_at("A left-to-\nright model reads [4].", 27).text
        == "A left-to-right model reads [4]."
    )
    broken = (
        "The usual models of this kind (which read a sentence word by word, as in\nCho, 2014;\n"
        "Ba, 2016), translate whole sentences at once and do it rather well."
    )
    for name in ("Cho", "Ba"):
        whole = claim_at(broken, broken.index(name)).text
        assert whole.startswith("The usual models") and whole.endswith("rather well.")
    assert claim_at("", 5).text == ""


def test_known_references(client: TestClient) -> None:
    residual = _residual(client)
    client.patch(f"/api/v1/papers/{residual}", json={"reading_status": "read"})
    paper = _upload(client, "A first study of stacked layers", ["Text."], [RESIDUAL, MEMORY])
    _upload(client, "A second study of gated layers", ["Text."], [MEMORY.replace("[2]", "[1]")])
    answer = client.post(
        f"/api/v1/papers/{paper}/references", json={"references": [RESIDUAL, MEMORY, ATTENTION]}
    ).json()
    assert [(r["paper_id"], r["reading_status"], r["cited_by"]) for r in answer] == [
        (residual, "read", 0),
        (None, None, 1),
        (None, None, 0),
    ]


def test_cited_passage_sits_beside_the_claim(client: TestClient) -> None:
    residual = _residual(client)
    paper = _upload(client, "A first study of stacked layers", ["Text."], [RESIDUAL])
    context = "Our network adds shortcut connections that skip layers [1]. It is fast."
    answer = client.post(
        f"/api/v1/papers/{paper}/cited-passage",
        json={"reference": RESIDUAL, "context": context, "at": context.index("[1]")},
    ).json()
    assert answer["claim"] == "Our network adds shortcut connections that skip layers [1]."
    assert answer["paper"]["id"] == residual
    best = answer["passages"][0]
    assert best["passage"]["quote"] == SHORTCUTS
    assert best["passage"]["page_number"] == 1
    # The sentence cites a work itself, which can be followed in turn.
    [older] = best["cites"]
    assert (older["title"], older["byline"], older["year"]) == (
        "Neural networks for pattern recognition",
        "Bishop",
        1995,
    )
    onward = client.post(
        f"/api/v1/papers/{residual}/cited-passage",
        json={"reference": older["reference"], "claim": best["passage"]["quote"]},
    ).json()
    assert onward["paper"] is None and onward["title"] == "Neural networks for pattern recognition"


def test_says_what_a_passage_takes_its_claim_from(client: TestClient) -> None:
    paper = _residual(client)
    # Only the start of the sentence was highlighted: its citation comes after.
    for quote, page, titles in (
        (
            "Shortcut connections are those that skip",
            1,
            ["Neural networks for pattern recognition"],
        ),
        ("We evaluate the method on a large collection", 1, []),
        ("Not on this page", 1, []),
        ("Not on this page [1]", 9, ["Neural networks for pattern recognition"]),
    ):
        answer = client.post(
            f"/api/v1/papers/{paper}/sentence-cites", json={"quote": quote, "page": page}
        )
        assert [work["title"] for work in answer.json()] == titles, quote


def test_says_so_when_nothing_is_close(client: TestClient) -> None:
    _residual(client)
    paper = _upload(client, "A first study of stacked layers", ["Text."], [RESIDUAL])
    answer = client.post(
        f"/api/v1/papers/{paper}/cited-passage",
        json={"reference": RESIDUAL, "claim": "Penguins migrate across frozen seas every winter."},
    ).json()
    assert answer["passages"] == []
    assert answer["paper"]["has_text"] is True
    assert "difficult to train" in answer["opening"]
    neither = client.post(f"/api/v1/papers/{paper}/cited-passage", json={"reference": RESIDUAL})
    assert neither.status_code == 422


def test_often_cited_works_of_a_folder(client: TestClient) -> None:
    folder = client.post("/api/v1/folders", json={"name": "Layers"}).json()["id"]
    inside = client.post("/api/v1/folders", json={"name": "Deep", "parent_id": folder}).json()["id"]
    _residual(client)  # in the library, so it is not listed
    listed = [RESIDUAL, MEMORY, ATTENTION]
    first = _upload(client, "A first study of stacked layers", ["Text."], listed, folder)
    second = _upload(client, "A second study of gated layers", ["Text."], listed[:2], inside)
    _upload(
        client, "A third study of attention layers", ["Text."], [ATTENTION.replace("3", "1", 1)]
    )

    here = client.get("/api/v1/often-cited", params={"folder_id": folder}).json()
    assert (here["papers"], here["with_references"], here["total"]) == (2, 2, 1)
    assert here["works"][0]["title"] == "Long short-term memory"
    assert sorted(here["works"][0]["cited_by"]) == sorted([first, second])

    everywhere = client.get("/api/v1/often-cited").json()
    assert {w["title"] for w in everywhere["works"]} == {
        "Long short-term memory",
        "Attention is all you need",
    }


def test_finds_the_record_of_a_reference(client: TestClient, lookup: FakeLookup) -> None:
    def find(reference: str) -> dict[str, object] | None:
        response = client.post("/api/v1/references/find", json={"reference": reference})
        assert response.status_code == 200, response.text
        found: dict[str, object] | None = response.json()
        return found

    found = find(ATTENTION)
    assert found and found["arxiv_id"] == "1706.03762" and found["link"]
    assert find(MEMORY) is None
    asked = len(lookup.titles)
    printed = find("[4] Jimmy Ba. Layer normalization. arXiv preprint arXiv:1607.06450, 2016.")
    assert printed and printed["link"] == "1607.06450"
    assert len(lookup.titles) == asked  # the entry says where it is
