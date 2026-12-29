"""The ways to answer that are being tested, against a stand-in for Claude."""

import asyncio
from dataclasses import replace
from typing import Any

import pytest

from app.ai.anthropic_explainer import AnthropicExplainer
from app.ai.base import ChatRequest, Level, PaperContext
from app.ai.prompts import COMPLETE_ANSWER, NO_THINKING
from app.ai.shorter_paper import shorter
from app.compare_savings import ARMS, Arm
from app.services.evidence_validator import validate_quotes
from tests.test_ai_costs import HAIKU, OPUS, SONNET
from tests.test_compare_savings import Claude

BODY = """Sparse attention looks at a few words at a time and so it needs much
less memory than looking at all of them, as we show for long documents in
the experiments that follow, where the memory in use fell by a factor of
eight without a loss in accuracy.
Model Score
A 0.91
B 0.87
We trained the model on the documents of a public library for three days on
one machine, and we did not tune any setting on the test documents at all."""
LIST = """The end of the text.
References
[1] A. Vaswani, N. Shazeer, N. Parmar, and J. Uszkoreit. Attention is all you need. In Advances
in Neural Information Processing Systems, pages 5998-6008, 2017.
[2] Something that cannot be read as an entry"""
PAPER = PaperContext("p", "Sparse", ["Ada"], [(1, BODY), (2, LIST), (3, "Appendix\nA. Proofs")])


def sent(arm: Arm, question: str) -> dict[str, Any]:
    claude = Claude()
    explainer: AnthropicExplainer = arm.kind(
        claude,  # type: ignore[arg-type]
        model=OPUS,
        reader_model=SONNET,
        screen_model=HAIKU,
        effort="recommended",
        max_tokens=16000,
        savings=arm.on,
    )
    asyncio.run(explainer.chat(PAPER, ChatRequest(question, Level.EXPERT)))
    (call,) = claude.calls
    return call


@pytest.mark.parametrize("question", ["How well does it work?", "Derive the loss."])
def test_the_rules_reach_calculations_only_in_the_test(question: str) -> None:
    before, tested = (sent(arm, question) for arm in ARMS)
    app = sent(replace(ARMS[-1], kind=AnthropicExplainer), question)
    rule = COMPLETE_ANSWER.splitlines()[0]
    derived = question.startswith("Derive")
    assert [rule in str(call["messages"]) for call in (before, tested, app)] == [
        False,
        True,
        not derived,
    ]
    assert all((NO_THINKING[:40] in str(call["messages"])) is not derived for call in (app, tested))
    # The app and the test read one copy of the paper, and what was on before another.
    assert app["system"] == tested["system"] != before["system"]
    assert (app == tested) is not derived


def test_a_paper_in_fewer_tokens_says_the_same() -> None:
    pages = shorter(PAPER.pages)
    text = "\n".join(text for _, text in pages)
    assert [number for number, _ in pages] == [1, 2, 3]
    assert "it needs much less memory than looking at all of them" in text
    assert "Model Score\nA 0.91\nB 0.87\n" in text
    assert "[1] Vaswani et al. 2017. Attention is all you need" in text
    assert "5998" not in text
    assert "[2] Something that cannot be read as an entry" in text
    assert "A. Proofs" in text
    # What is quoted from it is found in the paper itself.
    quote = "where the memory in use fell by a factor of eight without a loss in accuracy."
    assert quote in text
    assert len(validate_quotes(PAPER.pages, [quote]).citations) == 1


def test_a_paper_without_references_stays_whole() -> None:
    assert shorter([(1, "One line."), (2, "")]) == [(1, "One line."), (2, "")]
