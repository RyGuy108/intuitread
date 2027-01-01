"""Checking the reader's own draft against the papers in their library."""

import asyncio
import io
import json
import time
import zipfile
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.ai.base import (
    AILimitError,
    AIProviderError,
    CheckClaimsRequest,
    ClaimCheck,
    ClaimChecksDraft,
    ClaimEvidence,
    ClaimsDraft,
    DraftClaim,
    Excerpt,
    FindClaimsRequest,
    FoundClaim,
    LeftOutSentence,
    NoSourceNeeded,
    SourcePaper,
    Stance,
)
from app.ai.demo_explainer import DemoExplainer
from app.ai.prompts import check_claims_instruction
from app.services.manuscript import (
    Cite,
    Record,
    UnreadableDraftError,
    draft_title,
    is_own_copy,
    read_draft,
    take_apart,
)
from app.services.manuscript_check import CitedWork, Evidence, Reason, Verdict, verdict_of
from tests.pdf_factory import make_pdf
from tests.test_anthropic_explainer import FakeClient, _explainer
from tests.test_cross_paper import (
    FAST_PAPER,
    FULL,
    LINEAR,
    MOSS_PAPER,
    SLOW_PAPER,
    WORSE,
    folder,
)
from tests.test_cross_paper import add as add_paper

API = "/api/v1/manuscripts"

VASWANI = Record("v", "Attention Is All You Need", ("Ashish Vaswani", "Noam Shazeer"), 2017)
BA = Record("b", "Layer Normalization", ("Jimmy Lei Ba", "Jamie Ryan Kiros"), 2016)
XIONG = Record("x", "On Layer Normalization in the Transformer", ("Ruibin Xiong",), 2020)
KINGMA = Record("k", "Adam: A Method for Stochastic Optimization", ("Diederik P. Kingma",), 2014)
MAATEN = Record("m", "Visualizing Data using t-SNE", ("Laurens van der Maaten",), 2008)
LIBRARY = [VASWANI, BA, XIONG, KINGMA, MAATEN]


def cites(text: str, library: list[Record] = LIBRARY) -> list[Cite]:
    return [cite for s in take_apart(text, library).sentences for cite in s.cites]


def ids(text: str, library: list[Record] = LIBRARY) -> list[str | None]:
    return [cite.paper_id for cite in cites(text, library)]


# Reading files ----------------------------------------------------------------------------------


def docx(body: str) -> bytes:
    space = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        xml = f'<w:document xmlns:w="{space}"><w:body>{body}</w:body></w:document>'
        archive.writestr("word/document.xml", xml)
    return out.getvalue()


def test_a_word_file_without_deleted_text_and_field_codes() -> None:
    body = (
        "<w:p><w:r><w:t>First </w:t></w:r><w:ins><w:r><w:t>added.</w:t></w:r></w:ins>"
        "<w:del><w:r><w:delText>gone</w:delText></w:r></w:del>"
        "<w:r><w:instrText>ADDIN ZOTERO</w:instrText></w:r></w:p>"
        "<w:p/><w:p><w:r><w:t>Second.</w:t></w:r></w:p>"
    )
    assert read_draft("draft.docx", docx(body)) == "First added.\n\nSecond."


def test_other_files() -> None:
    assert "quadratically" in read_draft("a.pdf", make_pdf([["Cost grows quadratically."]]))
    assert read_draft("a.tex", "Caf\u00e9.".encode()) == "Caf\u00e9."
    for name, data in [("a.docx", b"PK nonsense"), ("a.doc", b"\xd0\xcf\x00"), ("a.txt", b"  ")]:
        with pytest.raises(UnreadableDraftError):
            read_draft(name, data)


def test_a_title_for_a_pasted_draft() -> None:
    assert draft_title("\\title{On\n Mosses}\nText") == "On Mosses"
    assert draft_title("Some text.", "my draft") == "my draft"
    assert draft_title("\n# My draft\n\nText.") == "My draft"


# Citations --------------------------------------------------------------------------------------


def test_latex_keys_are_looked_up_in_the_entries() -> None:
    text = r"""
    \documentclass{article}
    \begin{document}
    \section{Intro}
    Attention replaced recurrence in most models~\citep[see][]{foo, Vaswani17}. % \cite{no}
    A key that means nothing here is kept as it is \cite{unknown99}.
    \begin{equation} x = 1 \end{equation}
    \end{document}
    @article{foo,
      title = {Adam: {A} Method for
               Stochastic Optimization},
    }
    """
    assert cites(text) == [
        Cite("Adam: A Method for Stochastic Optimization", "k"),
        Cite("Vaswani17", "v"),
        Cite("unknown99"),
    ]


def test_a_missing_work_is_named_by_its_entry() -> None:
    text = (
        "State space models read long inputs in linear time \\cite{gu, gu2}.\n"
        "\\begin{thebibliography}{9}\n\\bibitem{gu} A. Gu. Mamba. 2023.\n\\end{thebibliography}\n"
        "@misc{gu2, year = 2024, title = {Transformers are {SSM}s}}\n"
    )
    assert [c.label for c in cites(text)] == ["A. Gu. Mamba. 2023.", "Transformers are SSMs"]


def test_numbers_are_looked_up_in_the_list() -> None:
    text = (
        "Attention replaced recurrence in most of the models [1, 3]. "
        "It is also stable to train [1-3]. "
        "All of the scores are scaled to lie in [0, 1].\n\nReferences\n"
        "[1] A. Vaswani. Attention is all you\nneed. 2017.\n"
        "[2] R. Xiong. On layer normalization in the transformer. 2020.\n"
        "[3] C. Dee. Something else. 2001.\n"
    )
    assert ids(text) == ["v", None, "v", "x", None]
    assert cites(text)[1].label == "[3] C. Dee. Something else. 2001."
    assert not take_apart(text, LIBRARY).list_missing


def test_initials_and_a_year_are_looked_up_in_the_list() -> None:
    text = (
        "Attention replaced recurrence in most of the models [VSP+17, Dee01]. "
        "We call our own model by the name of [NEW24] here.\n\nReferences\n"
        "[Dee01] C. Dee. Something else. 2001.\n"
        "[VSP+17] A. Vaswani, N. Shazeer. Attention is all\nyou need. 2017.\n"
    )
    assert ids(text) == ["v", None]


def test_numbers_without_a_list() -> None:
    draft = take_apart("Attention replaced recurrence in most of the models [4].", LIBRARY)
    assert draft.sentences[0].cites == (Cite("[4]"),) and draft.list_missing


@pytest.mark.parametrize(
    ("sentence", "expected"),
    [
        ("Attention is enough for translation (Vaswani et al., 2017).", ["v"]),
        ("Vaswani et al. (2017) show that attention is enough.", ["v"]),
        ("Vaswani and Shazeer (2018) show that attention is enough.", ["v"]),
        ("Vaswani and Brown (2017) show that something else is enough.", [None]),
        ("Points are laid out in the plane (van der Maaten, 2008).", ["m"]),
        ("Two things help here (Ba et al., 2016; Kingma, 2015).", ["b", "k"]),
        ("Attention is enough for translation [@vaswani2017attention].", ["v"]),
        ("Nobody has this paper in the library (Brown et al., 2020).", [None]),
        ("Write to ada@deepmind.com about ImageNet 2012 and June 2020.", []),
        ("It was first shown at the conference (NIPS 2017) in Long Beach.", []),
    ],
)
def test_names_and_years(sentence: str, expected: list[str | None]) -> None:
    assert ids(sentence) == expected


def test_headings_and_whole_sentences() -> None:
    text = "My title\n\n# Related work\nThe first sentence stands here.\n\n2 Method\n\nA short one."
    draft = take_apart(text + " This is the second whole sentence.", [])
    assert [(s.text, s.section) for s in draft.sentences] == [
        ("The first sentence stands here.", "Related work"),
        ("This is the second whole sentence.", "Method"),
    ]


def test_text_in_the_line_of_a_latex_heading_is_read() -> None:
    text = (
        "Some earlier text stands here first.\n"
        "\\paragraph{Models.} We train the first of two models \\cite{a}. "
        "It works well in practice.\n"
        "\\section{Results}\\label{sec:r}\n"
        "The second model is better by far."
    )
    assert [(s.section, s.text) for s in take_apart(text, []).sentences] == [
        ("", "Some earlier text stands here first."),
        ("Models.", "We train the first of two models \\cite{a}."),
        ("Models.", "It works well in practice."),
        ("Results", "The second model is better by far."),
    ]


def test_the_draft_itself_is_no_source() -> None:
    assert is_own_copy(VASWANI, "Attention Is All\nYou Need\n\nAbstract")
    assert is_own_copy(VASWANI, "Submitted to NIPS\n# Attention is all you need*\nBy us")
    # Naming or listing a paper does not make the draft a copy of it.
    assert not is_own_copy(VASWANI, "Attention Is All You Need changed the field for good.")
    tex = "\\title{Mine}\n\\bibitem{v} A. Vaswani.\nAttention Is All You Need\n2017."
    assert not is_own_copy(VASWANI, tex)


# Verdicts ---------------------------------------------------------------------------------------

HAVE = CitedWork(label="a", paper_id="a", title="A")
MISSING = CitedWork(label="b", unread=Reason.NOT_IN_LIBRARY)


def evidence(stance: Stance, *, cited: bool) -> Evidence:
    return Evidence(
        stance=stance, cited=cited, paper_id="a", title="A", authors=[], year=None, quote="q",
        page_number=1,
    )  # fmt: skip


@pytest.mark.parametrize(
    ("works", "found", "expected"),
    [
        ([HAVE], [evidence(Stance.SUPPORTS, cited=True)], Verdict.SUPPORTED),
        ([HAVE], [evidence(Stance.SUPPORTS, cited=False)], Verdict.NOT_FOUND),
        ([HAVE], [], Verdict.NOT_FOUND),
        ([HAVE, MISSING], [], Verdict.UNCHECKED),
        ([HAVE, MISSING], [evidence(Stance.SUPPORTS, cited=True)], Verdict.SUPPORTED),
        ([], [evidence(Stance.SUPPORTS, cited=False)], Verdict.UNCITED),
        ([], [], Verdict.NO_SOURCE),
        ([], [evidence(Stance.DIFFERS, cited=False)], Verdict.DIFFERS),
    ],
)
def test_verdicts(works: list[CitedWork], found: list[Evidence], expected: Verdict) -> None:
    assert verdict_of(works, found) is expected


# A whole check ----------------------------------------------------------------------------------

BACKED = "Full attention needs time that is quadratic in the length of the sequence (Bee, 2020)."
WRONG = "Truncating the input does not lower the accuracy of a model (Bee, 2020)."
NOWHERE = "Full attention was invented by a team in the city of Montreal (Bee, 2020)."
BARE = "Attention with linear time in the sequence length is possible."
LOST = "Convolutions are faster than attention on short sequences (Cee, 2019)."
OURS = "In this work we train ten models on our own data."
DRAFT = f"""My Own Paper About Attention

# Introduction

{BACKED} {WRONG} {NOWHERE}

{BARE} {LOST} {OURS}
"""


class ScriptedExplainer(DemoExplainer):
    """Takes every sentence but one as a claim, and judges it as told."""

    def __init__(self) -> None:
        self.found: list[FindClaimsRequest] = []
        self.checked: list[CheckClaimsRequest] = []
        self.settled = {
            BACKED: [(FULL, Stance.SUPPORTS)],
            WRONG: [(WORSE, Stance.DIFFERS)],
            BARE: [(LINEAR, Stance.SUPPORTS)],
        }
        # Sentences it says nothing about the first time, and those it never does.
        self.passes_over: list[str] = []
        self.never_sorts: list[str] = []
        self.find_error: Exception | None = None
        self.check_error: Exception | None = None
        # How many times it judges claims before the reader's credits run out.
        self.credits: int | None = None

    async def find_claims(self, request: FindClaimsRequest) -> ClaimsDraft:
        self.found.append(request)
        if self.find_error:
            raise self.find_error
        shown = [(n, text) for n, text in request.sentences if text not in self.passes_over]
        self.passes_over = self.never_sorts
        return ClaimsDraft(
            claims=[FoundClaim(sentence=n) for n in [*(n for n, t in shown if t != OURS), 999]],
            left_out=[
                LeftOutSentence(sentence=n, why=NoSourceNeeded.OWN) for n, t in shown if t == OURS
            ],
        )

    async def check_claims(self, request: CheckClaimsRequest) -> ClaimChecksDraft:
        self.checked.append(request)
        if self.credits is not None and len(self.checked) > self.credits:
            raise AILimitError("Out of credits.")
        if self.check_error:
            raise self.check_error
        checks = []
        for number, claim in enumerate(request.claims, 1):
            shown = {t: e.first + n for e in claim.excerpts for n, t in enumerate(e.sentences)}
            settled = [
                ClaimEvidence(sentence=shown.get(text, 999), stance=stance)
                for text, stance in self.settled.get(claim.text, [])
            ]
            checks.append(ClaimCheck(claim=number, note=" Why. ", evidence=settled))
        return ClaimChecksDraft(checks=checks)


@pytest.fixture
def explainer() -> ScriptedExplainer:
    return ScriptedExplainer()


def add(
    client: TestClient, pages: list[list[str]], title: str, author: str = "", **more: str
) -> str:
    paper_id = add_paper(client, pages, title, **more)
    known = {"authors": [author], "year": 2020}
    assert client.patch(f"/api/v1/papers/{paper_id}", json=known).is_success
    return paper_id


@pytest.fixture
def papers(client: TestClient) -> dict[str, str]:
    return {
        "slow": add(client, SLOW_PAPER, "Slow Attention", "Ada Bee"),
        "fast": add(client, FAST_PAPER, "Fast Attention", "Bo Dee"),
        "moss": add(client, MOSS_PAPER, "Mosses", "Cy Eff"),
    }


def check(client: TestClient, text: str = DRAFT, **more: Any) -> dict[str, Any]:
    response = client.post(API, json={"text": text, **more})
    assert response.status_code == 202, response.text
    found = response.json()
    until = time.monotonic() + 20
    while found["status"] == "running" and time.monotonic() < until:
        time.sleep(0.02)
        found = client.get(f"{API}/{found['id']}").json()
    assert found["status"] != "running"
    return dict(found)


def test_each_claim_against_the_papers(
    client: TestClient, papers: dict[str, str], explainer: ScriptedExplainer
) -> None:
    done = check(client)
    assert done["status"] == "done" and done["title"] == "My Own Paper About Attention"
    claims = {claim["text"]: claim for claim in done["claims"]}
    assert {text: claim["verdict"] for text, claim in claims.items()} == {
        BACKED: "supported",
        WRONG: "differs",
        NOWHERE: "not_found",
        BARE: "uncited",
        LOST: "unchecked",
    }
    assert [claim["number"] for claim in done["claims"]] == [1, 2, 3, 4, 5]
    [shown] = claims[WRONG]["evidence"]
    assert (shown["quote"], shown["page_number"], shown["paper_id"], shown["cited"]) == (
        WORSE,
        2,
        papers["slow"],
        True,
    )
    assert claims[WRONG]["note"] == "Why." and claims[WRONG]["section"] == "Introduction"
    assert claims[BARE]["evidence"][0]["paper_id"] == papers["fast"]
    assert claims[LOST]["cites"][0]["unread"] == "not_in_library"
    # Nothing to hold it against, so the AI was not asked.
    assert LOST not in [claim.text for request in explainer.checked for claim in request.claims]
    assert done["stats"]["sentences"] == 6 and done["stats"]["papers"] == 3
    assert done["counts"]["supported"] == 1

    [listed] = client.get(API).json()
    assert listed["id"] == done["id"] and listed["counts"] == done["counts"]
    # What was found stands when a paper is gone, but it can't be opened.
    assert client.delete(f"/api/v1/papers/{papers['slow']}").is_success
    again = client.get(f"{API}/{done['id']}").json()
    assert again["claims"][0]["evidence"][0]["paper_id"] is None
    assert again["claims"][0]["evidence"][0]["quote"] == FULL
    assert client.delete(f"{API}/{done['id']}").status_code == 204
    assert client.get(API).json() == []


def test_a_sentence_that_was_passed_over_is_asked_about_again(
    client: TestClient, papers: dict[str, str], explainer: ScriptedExplainer
) -> None:
    done = check(client)
    assert len(explainer.found) == 1
    assert [(s["text"], s["why"]) for s in done["stats"]["skipped"]] == [(OURS, "own")]

    explainer.found.clear()
    explainer.passes_over = [WRONG, BARE]
    done = check(client)
    assert [text for _, text in explainer.found[1].sentences] == [WRONG, BARE]
    assert len(done["claims"]) == 5 and len(done["stats"]["skipped"]) == 1

    # Once is enough. What is still missing is not passed off as checked.
    explainer.found.clear()
    explainer.passes_over = explainer.never_sorts = [WRONG]
    done = check(client)
    assert len(explainer.found) == 2 and len(done["claims"]) == 4
    assert {s["text"]: s["why"] for s in done["stats"]["skipped"]} == {OURS: "own", WRONG: None}


def test_a_sentence_that_was_not_shown_is_no_evidence(
    client: TestClient, papers: dict[str, str], explainer: ScriptedExplainer
) -> None:
    explainer.settled = {BACKED: [("Made up.", Stance.SUPPORTS)]}
    done = check(client, BACKED)
    assert done["claims"][0]["verdict"] == "not_found" and not done["claims"][0]["evidence"]


def test_a_folder_limits_the_papers_that_are_not_cited(
    client: TestClient, papers: dict[str, str], explainer: ScriptedExplainer
) -> None:
    inside = folder(client, "Mosses only")
    client.patch(f"/api/v1/papers/{papers['moss']}", json={"folder_id": inside})
    done = check(client, folder_id=inside)
    verdicts = {claim["text"]: claim["verdict"] for claim in done["claims"]}
    assert verdicts[BARE] == "no_source" and verdicts[BACKED] == "supported"


def test_a_copy_of_the_draft_does_not_back_it(client: TestClient, papers: dict[str, str]) -> None:
    add(client, [["Mine", BARE]], "My Own Paper About Attention", "Me")
    done = check(client)
    assert done["stats"]["own"] == ["My Own Paper About Attention"]
    assert done["stats"]["papers"] == 3


def test_a_draft_check_keeps_what_was_checked_before_the_credits_ran_out(
    client: TestClient,
    papers: dict[str, str],
    explainer: ScriptedExplainer,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("app.services.manuscript_check.CLAIMS_AT_ONCE", 1)
    explainer.credits = 1
    done = check(client)
    assert done["status"] == "done" and done["stats"]["stopped"] == "Out of credits."
    assert done["stats"]["failed"] == len(explainer.checked) - 1 > 0
    assert len([c for c in done["claims"] if c["verdict"] == "supported"]) == 1


def test_when_the_ai_fails(
    client: TestClient, papers: dict[str, str], explainer: ScriptedExplainer
) -> None:
    explainer.check_error = AIProviderError("Out of credit.")
    assert check(client)["error"] == "Out of credit."
    explainer.find_error = AIProviderError("No key.")
    failed = check(client)
    assert (failed["status"], failed["error"]) == ("failed", "No key.")
    nothing = check(client, "Only a title of six words")
    assert nothing["status"] == "failed" and "sentences" in nothing["error"]


def test_what_can_not_be_checked(client: TestClient) -> None:
    assert client.post(API, json={"text": " "}).status_code == 422
    assert client.post(API, json={"text": DRAFT, "folder_id": "no"}).status_code == 404
    assert client.get(f"{API}/no").status_code == 404
    assert client.delete(f"{API}/no").status_code == 404
    bad = client.post(f"{API}/read", files={"file": ("a.docx", b"PK no")})
    assert bad.status_code == 422 and "Word" in bad.json()["detail"]
    long = client.post(f"{API}/read", files={"file": ("a.txt", b"word " * 40_000)})
    assert long.status_code == 422 and "at a time" in long.json()["detail"]
    read = client.post(f"{API}/read", files={"file": ("my draft.txt", b"Some text.")})
    assert read.json() == {"title": "my draft", "text": "Some text."}


# What the model is asked ------------------------------------------------------------------------


def test_what_the_model_is_asked() -> None:
    client = FakeClient(json.dumps({"claims": [{"sentence": 2, "cited_in": 1, "look_for": "x"}]}))
    request = FindClaimsRequest([(1, "One."), (2, "Two.")])
    found = asyncio.run(_explainer(client).find_claims(request))
    assert found.claims == [FoundClaim(sentence=2, cited_in=1, look_for="x")]
    assert client.calls[0]["output_config"]["effort"] == "low"

    reply = {"claim": 1, "note": "", "evidence": [{"sentence": 1, "stance": "supports"}]}
    client = FakeClient(json.dumps({"checks": [reply]}))
    asked = CheckClaimsRequest(
        [SourcePaper("A Paper", ["Ada"], 2020)],
        [DraftClaim("A claim.", [1], [Excerpt(1, 4, 1, ["Two."])], "Before.")],
    )
    draft = asyncio.run(_explainer(client).check_claims(asked))
    assert draft.checks[0].evidence[0].stance is Stance.SUPPORTS
    text = check_claims_instruction(asked)
    assert "Claim: A claim.\nCites: [P1]" in text and "Before it in the draft: Before." in text
