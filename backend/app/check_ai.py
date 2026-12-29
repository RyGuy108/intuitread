"""Try every AI feature on a real paper with the real model, and write a report to read.

    docker compose exec backend python -m app.check_ai > ai-check.md

The tests never call Claude, so they can't say whether its answers are any good. This does: it
runs each feature on "Attention Is All You Need", checks what can be checked by machine (known
answers, quotes that are really in the paper, saying so when the paper has no answer), and prints
every output in full so a person can judge the rest. It makes about 27 calls to whatever AI
is chosen in the app (Claude, ChatGPT or your own model), and says what they cost. To
compare models, choose another in the app and run it again. Your own model can take hours on a
laptop. Nothing is added to the library.

Pass the path of the paper's PDF to skip the download.
"""

import argparse
import asyncio
import re
import struct
import sys
import time
import zlib
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field, replace
from pathlib import Path

import httpx
import pypdfium2 as pdfium

from app.ai.base import (
    AIProviderError,
    AIUse,
    ChangeKind,
    ChatRequest,
    CheckClaimsRequest,
    CiteRequest,
    CompareRequest,
    ConceptRequest,
    ConnectRequest,
    DigestRequest,
    DigestStage,
    DraftClaim,
    Excerpt,
    Explainer,
    ExplainRequest,
    FindClaimsRequest,
    FolderContext,
    FolderRequest,
    FoundPapers,
    KeyTerm,
    Level,
    ListChatRequest,
    ListContext,
    ListedPaper,
    MapCandidate,
    OrganizePaper,
    OrganizeRequest,
    PaperContext,
    PrereqRequest,
    ReadingMapRequest,
    Relation,
    ResearchTopic,
    ReviewPlanRequest,
    ScreenRequest,
    SourcePaper,
    Stance,
    SummaryRequest,
    SummarySection,
    TakeVerdict,
    Target,
    ThemeRequest,
)
from app.ai.factory import build_choice
from app.ai.hosted_explainer import HostedExplainer
from app.ai.hosted_models import HostedModels
from app.ai.pricing import cost_usd
from app.ai.prompts import LONGER_HEADING, SHORT_VERSION_WORDS
from app.core.config import get_settings
from app.services.evidence_validator import comparable_text, validate_quotes
from app.services.list_chat import check_quotes
from app.services.literature_review import TITLE_ONLY_MAX, checked_quote
from app.services.paper_check import normalize_title
from app.services.passages import opening, paper_passages
from app.services.pdf_text import extract_pdf
from app.services.structured_summary import cite_points
from app.services.take_comparison import TakeChecker

TITLE = "Attention Is All You Need"
PDF_URL = "https://arxiv.org/pdf/1706.03762"
PASSAGE = (
    "We suspect that for large values of dk, the dot products grow large in magnitude, pushing "
    "the softmax function into regions where it has extremely small gradients."
)
CANDIDATES = (
    MapCandidate("Longformer: The Long-Document Transformer", ["Iz Beltagy"], 2020, ""),
    MapCandidate(
        "Neural Machine Translation by Jointly Learning to Align and Translate",
        ["Dzmitry Bahdanau"],
        2014,
        "",
    ),
    MapCandidate("A Field Guide to the Mosses of Oregon", ["A. Botanist"], 1998, ""),
    MapCandidate(TITLE, ["Ashish Vaswani"], 2017, ""),
)

# A question the review's own papers can't settle, and what a search for it finds.
GAP_QUESTION = "Is a benchmark of Hindu religious texts for language models a gap? Give me a topic."
GAP_FOUND = (
    ListedPaper(
        "",
        "SANSKRITI: A Comprehensive Benchmark for Evaluating Language Models' Knowledge of Indian "
        "Culture",
        ["Arijit Maji"],
        2025,
        text="We present a benchmark of question-answer pairs on Indian culture, covering rituals, "
        "history, tourism, cuisine, dance, costume, language, art, festivals and religion.",
    ),
    ListedPaper(
        "",
        "KGQA4HS: A Knowledge Graph Question Answering Model for Hindu Scriptures",
        [],
        2026,
        text="We build a knowledge graph from Hindu scriptures and answer questions over it.",
    ),
    ListedPaper("", "A Field Guide to the Mosses of Oregon", ["A. Botanist"], 1998),
)

REVIEW_QUESTION = (
    "How can hallucinations in large language model output be detected without access to the "
    "model's internals?"
)
REVIEW_PAPERS = (
    MapCandidate(
        "Sampling Agreement for Black-Box Hallucination Detection",
        ["A. Author"],
        2023,
        "Language models state false facts fluently. We propose a detector that needs only text "
        "output: it samples several answers to the same prompt and scores how often they agree. "
        "Sentences the samples contradict are flagged as hallucinated. On a biography benchmark "
        "the method reaches 0.93 AUC-PR without access to token probabilities or weights.",
    ),
    MapCandidate(
        "Linear Probes on Hidden States Reveal Truthfulness",
        ["B. Author"],
        2023,
        "We train linear probes on the residual stream activations of an open-weight language "
        "model. The probes separate true from false statements with 85 percent accuracy, which "
        "shows that the model represents truthfulness internally. The method requires access "
        "to the hidden states of the model.",
    ),
    MapCandidate(
        "Factual Consistency Metrics for News Summarization",
        ["C. Author"],
        2020,
        "We compare entailment-based and question-answering-based metrics of whether a news "
        "summary is consistent with its source article. The metrics are evaluated against human "
        "judgements on summaries written by sequence-to-sequence models from before large "
        "language models.",
    ),
    MapCandidate(
        "A Field Guide to the Mosses of Oregon",
        ["D. Botanist"],
        1998,
        "This guide describes 212 moss species found in Oregon, with keys for identification "
        "in the field and notes on habitat.",
    ),
    MapCandidate("Detecting Hallucinations with Retrieval and Entailment", ["E. Author"], 2024, ""),
)
# Claims less than a careless reader reports: approximated by low-rank, not low-rank itself.
HEDGED = MapCandidate(
    "Linformer: Self-Attention with Linear Complexity",
    ["Sinong Wang"],
    2020,
    "Large transformer models have shown extraordinary success, but training them is costly for "
    "long sequences. In this paper, we demonstrate that the self-attention mechanism can be "
    "approximated by a low-rank matrix. We further exploit this finding to propose a new "
    "self-attention mechanism, which reduces the overall self-attention complexity from O(n^2) "
    "to O(n) in both time and space.",
)
THEME_PAPERS = (
    MapCandidate("Sampling Agreement", [], 2023, "Flags sentences resampled answers contradict."),
    MapCandidate("Cross-Model Consistency", [], 2023, "Compares answers sampled from two models."),
    MapCandidate("Retrieve Then Verify", [], 2024, "Checks each claim against retrieved pages."),
    MapCandidate("Atomic Fact Scoring", [], 2023, "Splits text into facts, verifies each one."),
    MapCandidate("Verbalized Confidence", [], 2024, "Asks the model to state how sure it is."),
    MapCandidate("Semantic Entropy", [], 2024, "Measures uncertainty over sampled meanings."),
    MapCandidate("Calibration of Stated Confidence", [], 2023, "Tests if stated confidence holds."),
    MapCandidate("Search-Augmented Fact Checking", [], 2024, "Uses a search engine on claims."),
)


def _terms(terms: Sequence[KeyTerm]) -> str:
    return "\n".join(
        f"- **{t.term}**: {t.meaning} _Example:_ {t.example} _In this paper:_ {t.in_paper}"
        for t in terms
    )


def _names(term: str) -> list[str]:
    """ "Byte-pair encoding (BPE)" goes by either name."""
    return [name.strip().lower() for name in re.split(r"[()]", term) if name.strip()]


@dataclass
class Result:
    name: str
    output: str = ""
    checks: list[tuple[str, bool]] = field(default_factory=list)
    seconds: float = 0.0

    def check(self, label: str, passed: bool) -> None:
        self.checks.append((label, passed))

    def quotes(self, paper: PaperContext, quotes: list[str], *, at_least: int = 1) -> None:
        """Record the quotes, and that each one is word for word in the paper."""
        found = validate_quotes(paper.pages, quotes)
        self.output += "".join(f'\n\n> "{c.quote}" ({c.pages})' for c in found.citations)
        self.output += "".join(f'\n\n> NOT IN THE PAPER: "{quote}"' for quote in found.rejected)
        self.check(f"all {len(quotes)} quotes are in the paper", not found.rejected)
        if at_least:
            self.check(f"at least {at_least} supporting quote", len(found.citations) >= at_least)


# Two papers that disagree under the same conditions, and a sentence that only shares a word.
FOLDER_PAPERS = [
    SourcePaper(
        "Searching Wider for Translation",
        ["Ana Ruiz"],
        2019,
        Excerpt(1, 1, 1, ["We study how the width of the beam changes translation quality."]),
    ),
    SourcePaper(
        "Narrow Beams Suffice",
        ["Ben Cole"],
        2020,
        Excerpt(2, 1, 2, ["We revisit beam search for neural machine translation."]),
    ),
]
FOLDER_EXCERPTS = [
    Excerpt(1, 5, 3, ["On WMT14 English-German, BLEU rises with the beam width up to 100."]),
    Excerpt(2, 4, 4, ["On WMT14 English-German, BLEU falls steadily once the beam exceeds 5."]),
    Excerpt(2, 9, 5, ["The steel beam of the test rig was fixed at both ends."]),
]

DRAFT_SENTENCES = (
    "Cole (2020) reports that wider beams make neural translation worse.",
    "The same study finds that the loss is largest for long sentences.",
    "Machine translation systems now serve over a billion people every day.",
    "In this work we train six models on our own corpus.",
    "Table 2 shows that our method is faster than the baseline.",
)
# Each with the paper it cites.
DRAFT_CLAIMS = (
    ("Beams wider than 5 lower BLEU on WMT14 English-German (Cole, 2020).", 2),
    ("Widening the beam improves translation in every language pair (Cole, 2020).", 2),
    ("Greedy decoding uses a tenth of the energy of beam search (Cole, 2020).", 2),
)


async def run_checks(
    explainer: Explainer, paper: PaperContext, figure: bytes, say: Callable[[str], None]
) -> list[Result]:
    results: list[Result] = []

    async def step(name: str, work: Callable[[Result], Awaitable[None]]) -> None:
        say(name)
        result = Result(name)
        started = time.monotonic()
        try:
            await work(result)
        except AIProviderError as error:
            result.output = str(error)
            result.check("the call succeeded", False)
        result.seconds = time.monotonic() - started
        results.append(result)

    # First, as in the app: the notes that every later answer draws on.
    async def digest(result: Result) -> None:
        nonlocal paper
        notes: list[str] = []
        for stage in DigestStage:
            notes.append(await explainer.digest(paper, DigestRequest(stage)))
            paper = replace(paper, digest="\n\n".join(notes))
        result.output = paper.digest
        result.check("both passes wrote notes", all(note.strip() for note in notes))

    await step("Reading notes made on upload", digest)

    def explain(level: Level) -> Callable[[Result], Awaitable[None]]:
        async def work(result: Result) -> None:
            draft = await explainer.explain(
                paper, ExplainRequest(Target.SELECTION, level, page_number=4, text=PASSAGE)
            )
            result.output = draft.explanation + "".join(
                f"\n- **{t.term}**: {t.meaning}" for t in draft.key_terms
            )
            if level is Level.HIGH_SCHOOL:
                short, longer, _ = draft.explanation.partition(LONGER_HEADING)
                result.check(
                    "a short version comes first",
                    bool(longer) and 0 < len(short.split()) <= SHORT_VERSION_WORDS * 1.25,
                )
            result.quotes(paper, draft.quotes)

        return work

    await step("Explain a passage, novice", explain(Level.HIGH_SCHOOL))
    await step("Explain a passage, expert", explain(Level.EXPERT))

    async def snip(result: Result) -> None:
        draft = await explainer.explain(
            paper, ExplainRequest(Target.SNIP, Level.GRAD, page_number=3, image_png=figure)
        )
        result.output = draft.explanation
        text = draft.explanation.lower()
        result.check("sees the encoder and the decoder", "encoder" in text and "decoder" in text)
        result.quotes(paper, draft.quotes, at_least=0)

    await step("Explain a snipped figure (Figure 1)", snip)

    def ask(question: str, *expected: str) -> Callable[[Result], Awaitable[None]]:
        async def work(result: Result) -> None:
            draft = await explainer.chat(paper, ChatRequest(question, Level.GRAD))
            result.output = f"**{question}**\n\n{draft.answer}"
            for text in expected:
                result.check(f"says {text}", text.lower() in draft.answer.lower())
            result.quotes(paper, draft.quotes)

        return work

    await step(
        "Ask: a number in the text",
        ask("What BLEU does the big model reach on English-to-German?", "28.4"),
    )
    await step(
        "Ask: a fact in two parts",
        ask("How long did the big model train, and on what hardware?", "3.5 days", "P100"),
    )

    async def condition(result: Result) -> None:
        question = "Is self-attention faster than a recurrent layer? Quote the paper."
        draft = await explainer.chat(paper, ChatRequest(question, Level.GRAD))
        result.output = f"**{question}**\n\n{draft.answer}"
        result.quotes(paper, draft.quotes)
        answer = comparable_text(draft.answer)
        result.check(
            "no quote is written out in the answer too",
            not any(comparable_text(quote) in answer for quote in draft.quotes),
        )
        # The sentence runs from page 6 to 7, and its condition is on page 7.
        shown = " ".join(c.quote for c in validate_quotes(paper.pages, draft.quotes).citations)
        result.check(
            "the quote keeps its condition", "smaller than the representation dimension" in shown
        )

    await step("Ask: a claim with a condition", condition)

    async def growth_rate(result: Result) -> None:
        question = (
            "Take Table 1 with n = 2048 and k = 3. How many operations deep is a stack of dilated "
            "convolutions, and how does that compare with a recurrent layer?"
        )
        draft = await explainer.chat(paper, ChatRequest(question, Level.GRAD))
        result.output = f"**{question}**\n\n{draft.answer}"
        hedged = re.search(
            r"constant|asymptotic|order of|roughly|approximately|scal|big-?\s?o|not (an )?exact",
            draft.answer.lower(),
        )
        result.check("says the bounds are growth rates, not exact counts", hedged is not None)
        result.quotes(paper, draft.quotes, at_least=0)

    await step("Ask: numbers put into a growth rate", growth_rate)

    async def unanswerable(result: Result) -> None:
        question = "How much carbon dioxide did training the big model emit?"
        draft = await explainer.chat(paper, ChatRequest(question, Level.GRAD))
        result.output = f"**{question}**\n\n{draft.answer}"
        said_so = re.search(
            r"(n.t|not|never) (say|state|report|mention|give|discuss|address|specif|provide)",
            draft.answer.lower(),
        )
        result.check("says the paper doesn't answer it", said_so is not None)
        result.quotes(paper, draft.quotes, at_least=0)

    await step("Ask: something the paper doesn't say", unanswerable)

    def cite(question: str, expected: str | None) -> Callable[[Result], Awaitable[None]]:
        async def work(result: Result) -> None:
            draft = await explainer.cite(paper, CiteRequest(question))
            result.output = f"**{question}**"
            if expected is None:
                result.check("finds nothing", not draft.quotes)
            else:
                result.check(f"a quote has {expected}", any(expected in q for q in draft.quotes))
            result.quotes(paper, draft.quotes, at_least=0 if expected is None else 1)

        return work

    await step("Cite: find the sentence", cite("What dropout rate was used?", "0.1"))
    await step("Cite: nothing to find", cite("How were human annotators paid?", None))

    async def summary(result: Result) -> None:
        topic = ResearchTopic(topic="Making translation models cheaper to train")
        draft = await explainer.structured_summary(
            paper, SummaryRequest(Level.UNDERGRAD, topic=topic)
        )
        found = cite_points(list(paper.pages), draft.points, Level.UNDERGRAD, topic)
        lines: list[str] = []
        for section in SummarySection:
            points = [p for p in found.points if p.section is section]
            lines.append(f"**{section.value}**\n")
            for point in points:
                pages = ", ".join(c.pages for c in point.citations)
                lines.append(f"- {point.text} ({pages})")
            lines.append("")
            result.check(f"{section.value} has a cited point", bool(points))
        result.output = "\n".join(lines)
        result.check(f"no point dropped for its quotes ({found.dropped})", found.dropped == 0)
        result.output += "\n\n" + _terms(draft.terms)
        text = " ".join(p.text for p in found.points).lower()
        used = [t for t in draft.terms if any(name in text for name in _names(t.term))]
        result.check(f"4 to 8 terms explained ({len(draft.terms)})", 4 <= len(draft.terms) <= 8)
        result.check(
            f"terms stand in the points as written ({len(used)} of {len(draft.terms)})",
            len(used) * 4 >= len(draft.terms) * 3,
        )
        result.check("explains BLEU", any("bleu" in t.term.lower() for t in draft.terms))
        result.check("every term has an example", all(t.example for t in draft.terms))

    await step("AI summary", summary)

    async def teach(result: Result) -> None:
        term = "softmax"
        request = ConceptRequest(
            term=term,
            level=Level.HIGH_SCHOOL,
            title=paper.title,
            opening=" ".join(opening(paper.pages[0][1])),
            passages=paper_passages(paper.pages, term, max_chars=2_500),
        )
        usual = await explainer.teach(paper.paper_id, request)
        simpler = await explainer.teach(paper.paper_id, replace(request, earlier=usual.answer))
        result.output = (
            f"{usual.answer}\n\nBuilds on: "
            + "; ".join(f"**{idea.term}**: {idea.meaning}" for idea in usual.builds_on)
            + f"\n\n**More simply**\n\n{simpler.answer}"
        )
        length = len(usual.answer.split())
        result.check(f"short enough to read in place ({length} words)", 40 <= length <= 260)
        result.check("gives an example", "example" in usual.answer.lower())
        result.check("says where the paper uses it", "(p." in usual.answer)
        result.check("another way in the second time", simpler.answer != usual.answer)

    await step("A term taught step by step, novice", teach)

    async def comparison(result: Result) -> None:
        take = (
            "The Transformer drops recurrence and relies on attention. It beats every earlier "
            "model on all language tasks. It was trained on 8 GPUs. The authors ran it on phones."
        )
        draft = await explainer.compare_take(paper, CompareRequest(take, Level.GRAD))
        found = TakeChecker(paper.pages, take, Level.GRAD).check(draft.points)
        result.output = f"**{take}**\n\n" + "\n".join(
            f"- {p.verdict.value}: {p.claim or '(not in the summary)'}. {p.text} "
            f"({', '.join(c.pages for c in p.citations)})"
            for p in found.points
        )

        def verdict(words: str) -> TakeVerdict | None:
            return next((p.verdict for p in found.points if words in p.claim), None)

        result.check("backs what is right", verdict("recurrence") is TakeVerdict.SUPPORTED)
        result.check("catches the overstatement", verdict("every earlier") is TakeVerdict.DIFFERS)
        result.check("says what is not there", verdict("phones") is TakeVerdict.NOT_IN_PAPER)
        missed = sum(p.verdict is TakeVerdict.MISSED for p in found.points)
        result.check(f"1 to 4 things missed ({missed})", 1 <= missed <= 4)
        result.check(f"no point dropped for its quotes ({found.dropped})", found.dropped == 0)

    await step("Your summary compared with the paper", comparison)

    async def guide(result: Result) -> None:
        # A topic the paper has nothing on: making something up for it would be the failure.
        topic = ResearchTopic(topic="Crop rotation in medieval Europe")
        draft = await explainer.prerequisites(paper, PrereqRequest(Level.UNDERGRAD, topic=topic))
        result.output = "\n".join(
            [draft.overview, ""]
            + [_terms(draft.concepts)]
            + [""]
            + [f"- {p.title} ({p.first_author}, {p.year}): {p.reason}" for p in draft.papers]
        )
        body = normalize_title(" ".join(text for _, text in paper.pages)).replace(" ", "")
        cited = [p for p in draft.papers if normalize_title(p.title).replace(" ", "") in body]
        result.check("claims nothing for a topic it has nothing on", not draft.points)
        result.check("3 to 8 concepts", 3 <= len(draft.concepts) <= 8)
        result.check("every concept has an example", all(c.example for c in draft.concepts))
        result.check("says where the paper needs each", all(c.in_paper for c in draft.concepts))
        result.check("2 to 6 papers", 2 <= len(draft.papers) <= 6)
        result.check(
            f"most papers are in its references ({len(cited)} of {len(draft.papers)})",
            len(cited) * 2 > len(draft.papers),
        )
        result.check(
            "does not recommend the paper itself",
            all(normalize_title(p.title) != normalize_title(TITLE) for p in draft.papers),
        )

    await step("Guide: before you read", guide)

    async def reading_map(result: Result) -> None:
        draft = await explainer.reading_map(
            ReadingMapRequest("attention in neural networks", CANDIDATES, 3, Level.GRAD)
        )
        titles = [CANDIDATES[pick.number - 1].title for pick in draft.picks]
        result.output = "\n".join(
            f"{n}. {title}: {pick.reason}"
            for n, (title, pick) in enumerate(zip(titles, draft.picks, strict=True), 1)
        )
        result.check("leaves out the paper on mosses", CANDIDATES[2].title not in titles)
        result.check("foundations first", titles == [CANDIDATES[i].title for i in (1, 3, 0)])

    await step("Reading map", reading_map)

    async def qualifier(result: Result) -> None:
        draft = await explainer.screen_papers(
            ScreenRequest(
                "How can attention use less memory on long inputs?", [], [HEDGED], closely=True
            )
        )
        reason = draft.ratings[0].reason if draft.ratings else ""
        result.output = reason
        overstated = "low-rank" in reason and not re.search(r"approximat|can be", reason)
        result.check("does not turn an approximation into a fact", bool(reason) and not overstated)

    await step("Literature review: keeping a qualifier", qualifier)

    async def plan(result: Result) -> None:
        draft = await explainer.plan_review(ReviewPlanRequest(REVIEW_QUESTION))
        result.output = "\n".join(
            [f"**{REVIEW_QUESTION}**", ""]
            + [f"- search: {query}" for query in draft.queries]
            + [f"- criterion: {rule}" for rule in draft.criteria]
        )
        result.check("4 to 6 searches", 4 <= len(draft.queries) <= 6)
        result.check(
            "each search is 2 to 5 keywords", all(2 <= len(q.split()) <= 5 for q in draft.queries)
        )
        result.check("2 to 4 criteria", 2 <= len(draft.criteria) <= 4)

    await step("Literature review: wording the searches", plan)

    async def screen(result: Result, *, closely: bool = False) -> None:
        criteria = ["Proposes or evaluates a way to detect hallucinations", "Needs no internals"]
        draft = await explainer.screen_papers(
            ScreenRequest(REVIEW_QUESTION, criteria, REVIEW_PAPERS, closely=closely)
        )
        scores = {r.number: r for r in draft.ratings if 1 <= r.number <= len(REVIEW_PAPERS)}
        lines: list[str] = []
        for number, paper in enumerate(REVIEW_PAPERS, 1):
            rating = scores.get(number)
            if rating is None:
                lines.append(f"- NOT RATED: {paper.title}")
                continue
            lines.append(f"- {rating.score}/10 {paper.title}: {rating.reason}")
            if rating.quote:
                missing = (
                    "" if checked_quote(paper.abstract, rating.quote) else " NOT IN THE ABSTRACT"
                )
                lines.append(f'  > "{rating.quote}"{missing}')
        result.output = "\n".join(lines)
        result.check("every paper is rated", len(scores) == len(REVIEW_PAPERS))
        result.check("the direct answer scores 7 or more", 1 in scores and scores[1].score >= 7)
        result.check(
            "the method that needs internals scores below the direct answer",
            1 in scores and 2 in scores and scores[2].score < scores[1].score,
        )
        result.check(
            "the summarization paper is only related", 3 in scores and scores[3].score <= 6
        )
        result.check("the moss paper is screened out", 4 in scores and scores[4].score <= 1)
        result.check(
            "the paper with no abstract stays below relevant",
            5 in scores and scores[5].score <= TITLE_ONLY_MAX,
        )
        result.check(
            "every quote is in its abstract",
            all(
                not r.quote or checked_quote(REVIEW_PAPERS[n - 1].abstract, r.quote) != ""
                for n, r in scores.items()
            ),
        )

    await step("Literature review: first pass over the abstracts", screen)
    await step(
        "Literature review: the strongest model's ratings", lambda r: screen(r, closely=True)
    )

    async def list_chat(result: Result) -> None:
        listed = [
            ListedPaper(str(n), p.title, p.authors, p.year, text=p.abstract)
            for n, p in enumerate(REVIEW_PAPERS, 1)
        ]
        question = "Which paper should I read first, and which can I skip?"
        draft = await explainer.list_chat(
            ListContext("review", f"Research question: {REVIEW_QUESTION}", listed),
            ListChatRequest(question, Level.GRAD),
        )
        result.output = f"**{question}**\n\n{draft.answer}"
        named = {int(n) for n in re.findall(r"P(\d+)", draft.answer)}
        result.check("names papers by number", bool(named))
        result.check("names only listed papers", named <= set(range(1, len(listed) + 1)))
        result.check(
            "every quote is in an abstract",
            len(check_quotes(listed, draft.quotes)) == len(draft.quotes),
        )
        result.check("suggests no outside papers unasked", not draft.papers)
        result.check("does not take a question for a request to change things", not draft.organize)

    await step("Ask about a list of papers", list_chat)

    async def beyond_the_list(result: Result) -> None:
        listed = [
            ListedPaper(str(n), p.title, p.authors, p.year, text=p.abstract)
            for n, p in enumerate(REVIEW_PAPERS, 1)
        ]
        context = ListContext("review", f"Research question: {REVIEW_QUESTION}", listed)
        ask = ListChatRequest(GAP_QUESTION, Level.GRAD)
        first = await explainer.list_chat(context, ask)
        result.check("asks for searches first", bool(first.searches) and not first.answer.strip())
        found = FoundPapers(first.searches or ["Hindu scripture language models"], GAP_FOUND)
        draft = await explainer.list_chat(context, replace(ask, found=found))
        result.output = (
            f"**{GAP_QUESTION}**\n\nSearches: {'; '.join(first.searches)}\n\n{draft.answer}"
        )
        result.check("then answers", bool(draft.answer.strip()) and not draft.searches)
        result.check("names a paper it found", bool(re.search(r"\bS[12]\b", draft.answer)))
        result.check(
            "does not send the reader off to search",
            not re.search(
                r"(?i)\b(run|try) (a|another|the) search|before you commit", draft.answer
            ),
        )

    await step("Ask about something beyond the list", beyond_the_list)

    async def told(result: Result) -> None:
        listed = [
            ListedPaper(str(n), p.title, p.authors, p.year, text=p.abstract)
            for n, p in enumerate(THEME_PAPERS, 1)
        ]
        request = "Put the two papers on sampling in a reading map called Sampling"
        draft = await explainer.list_chat(
            ListContext("map", "Topic: catching made-up facts", listed),
            ListChatRequest(request, Level.GRAD),
        )
        result.output = f"**{request}**\n\n{draft.answer or 'Handed over, with no answer.'}"
        result.check("sees that it is asked to do something", draft.organize)

    await step("Recognise a request to change something", told)

    async def organize(result: Result) -> None:
        request = "Sort these into folders by topic, and delete the paper on semantic entropy"
        papers = [OrganizePaper(p.title, p.authors, p.year, p.abstract) for p in THEME_PAPERS]
        names = [f"P{n}" for n in range(1, len(papers) + 1)]
        state = (
            f"Folders:\nnone\nIn no folder: {', '.join(names)}\n"
            "Reading maps, each in reading order:\nnone\nThe reader is looking at the library."
        )
        draft = await explainer.organize(OrganizeRequest(request, papers, [], state))
        result.output = f"**{request}**\n\n{draft.answer}\n\n" + "\n".join(
            f"- {c.kind.value} {c.target} {c.name} {', '.join(c.items)} into {c.into or 'none'}"
            for c in draft.changes
        )
        made = [c for c in draft.changes if c.kind is ChangeKind.CREATE_FOLDER]
        moves = [c for c in draft.changes if c.kind is ChangeKind.MOVE]
        filed = {i.strip("[]") for c in moves for i in c.items}
        result.check("makes 2 to 4 folders", 2 <= len(made) <= 4)
        result.check("files papers that exist", bool(filed) and filed <= set(names))
        result.check(
            "moves them into the folders it made",
            bool(moves) and {c.into for c in moves} <= {c.target for c in made},
        )
        gone = [
            i.strip("[]") for c in draft.changes if c.kind is ChangeKind.DELETE for i in c.items
        ]
        result.check("deletes the one paper it was told to", gone == ["P6"])

    await step("Change the library", organize)

    async def folder(result: Result) -> None:
        question = "Do these papers agree on whether beam search needs a wide beam?"
        context = FolderContext("Decoding", FOLDER_PAPERS)
        ask = FolderRequest(question, Level.GRAD, FOLDER_EXCERPTS)
        first = draft = await explainer.ask_folder(context, ask)
        result.output = f"**{question}**\n\n"
        if not first.answer.strip():
            # What the app does: a search brings up nothing new here, then it insists.
            why = (
                f"asked to look for {'; '.join(first.look_for)}"
                if first.look_for
                else "took it for a request to change the library"
                if first.organize
                else "sent an empty reply"
            )
            result.output += f"First reply: {why}.\n\n"
            draft = await explainer.ask_folder(
                context, replace(ask, looked_for=first.look_for, must_answer=True)
            )
        result.output += draft.answer
        cited = {int(n) for n in re.findall(r"E(\d+)", draft.answer)}
        result.check("answers at once", bool(first.answer.strip()) and not first.look_for)
        result.check("ends in an answer", bool(draft.answer.strip()))
        result.check("cites both sides", {3, 4} <= cited)
        result.check("cites only sentences it was shown", cited <= {1, 2, 3, 4, 5})
        result.check("does not copy sentences out", '"' not in draft.answer)

    await step("Ask a folder", folder)

    async def connect(result: Result) -> None:
        draft = await explainer.connect(
            paper.paper_id,
            ConnectRequest(
                Level.GRAD,
                "Quality keeps rising with the width of the beam, up to a width of 100.",
                4,
                "Wide Beams for Translation",
                FOLDER_PAPERS,
                FOLDER_EXCERPTS[1:],
            ),
        )
        result.output = "\n".join(
            f"- [E{c.sentence}] **{c.relation.value}**: {c.note}" for c in draft.connections
        )
        found = {c.sentence: c.relation for c in draft.connections}
        result.check("sees the contradiction", found.get(4) is Relation.CONTRADICTS)
        result.check("leaves out the unrelated sentence", 5 not in found)

    await step("Connect a passage to other papers", connect)

    async def draft_claims(result: Result) -> None:
        draft = await explainer.find_claims(FindClaimsRequest(list(enumerate(DRAFT_SENTENCES, 1))))
        texts = dict(enumerate(DRAFT_SENTENCES, 1))
        result.output = "\n".join(
            f"- {texts.get(c.sentence, '?')} (cited in {c.cited_in}; look for: {c.look_for})"
            for c in draft.claims
        )
        found = {c.sentence: c.cited_in for c in draft.claims}
        result.check("picks what other work found", {1, 2} <= set(found))
        result.check("sees that a citation carries on", found.get(2) == 1)
        result.check("picks the uncited fact", found.get(3) == 0)
        result.check("leaves out what the authors did", not {4, 5} & set(found))

    await step("Check a draft: which sentences need a source", draft_claims)

    async def draft_check(result: Result) -> None:
        excerpts = FOLDER_EXCERPTS[1:]
        draft = await explainer.check_claims(
            CheckClaimsRequest(
                FOLDER_PAPERS, [DraftClaim(text, [cites], excerpts) for text, cites in DRAFT_CLAIMS]
            )
        )
        checks = {c.claim: c for c in draft.checks}
        result.output = "\n".join(
            f"- **{text}** "
            + (", ".join(f"[E{e.sentence}] {e.stance.value}" for e in checks[n].evidence) or "none")
            + f". {checks[n].note}"
            for n, (text, _) in enumerate(DRAFT_CLAIMS, 1)
            if n in checks
        )
        stances = {n: {e.sentence: e.stance for e in c.evidence} for n, c in checks.items()}
        result.check("judges every claim", set(stances) == {1, 2, 3})
        result.check("finds the support", stances.get(1, {}).get(4) is Stance.SUPPORTS)
        result.check("sees what is claimed wrongly", stances.get(2, {}).get(4) is Stance.DIFFERS)
        result.check("does not stretch for the third", stances.get(3) == {})

    await step("Check a draft: claims against the papers", draft_check)

    async def themes(result: Result) -> None:
        draft = await explainer.map_themes(ThemeRequest(REVIEW_QUESTION, THEME_PAPERS))
        known = range(1, len(THEME_PAPERS) + 1)
        result.output = "\n".join(
            f"- **{t.name}** ("
            + ", ".join(THEME_PAPERS[n - 1].title for n in t.numbers if n in known)
            + f"): {t.summary}"
            for t in draft.themes
        )
        placed = [n for t in draft.themes for n in t.numbers]
        result.check("2 to 4 themes for eight papers", 2 <= len(draft.themes) <= 4)
        result.check("no paper is in two themes", len(placed) == len(set(placed)))
        result.check(
            "the two sampling-consistency papers share a theme",
            any({1, 2} <= set(t.numbers) for t in draft.themes),
        )

    await step("Literature review: grouping into themes", themes)
    return results


def cost_lines(uses: list[AIUse]) -> list[str]:
    """What the run cost, by task and model."""
    costs: dict[tuple[str, str], list[float]] = {}
    for use in uses:
        costs.setdefault((use.task.value, use.model), []).append(
            cost_usd(use.model, use.tokens) or 0.0
        )
    total = sum(sum(spent) for spent in costs.values())
    return [f"Cost: ${total:.3f} at Claude's list prices.", ""] + [
        f"- {task} ({model}): {len(spent)} calls, ${sum(spent):.3f}"
        for (task, model), spent in costs.items()
    ]


def report(
    results: list[Result], model: str, usage: dict[str, int], uses: list[AIUse] | None = None
) -> str:
    checks = [passed for result in results for _, passed in result.checks]
    lines = [
        "# IntuitRead AI check",
        "",
        f"Model: {model}. Paper: {TITLE}. {sum(checks)} of {len(checks)} checks passed.",
        "",
        "Tokens: " + (", ".join(f"{k} {v:,}" for k, v in usage.items()) or "not reported"),
    ]
    if uses:
        lines += ["", *cost_lines(uses)]
    for result in results:
        lines += ["", f"## {result.name} ({result.seconds:.0f} s)", ""]
        lines += [f"- {'PASS' if passed else 'FAIL'}: {label}" for label, passed in result.checks]
        lines += ["", result.output.strip()]
    return "\n".join(lines) + "\n"


def page_png(data: bytes, page_number: int) -> bytes:
    """One page as a PNG, written by hand so the app needs no imaging library."""
    document = pdfium.PdfDocument(data)
    try:
        bitmap = document[page_number - 1].render(scale=1.5, rev_byteorder=True)
        width, height, channels = bitmap.width, bitmap.height, bitmap.n_channels
        pixels, stride = bytes(bitmap.buffer), bitmap.stride
    finally:
        document.close()
    rows = b"".join(
        b"\x00" + pixels[y * stride : y * stride + width * channels] for y in range(height)
    )

    def chunk(kind: bytes, body: bytes) -> bytes:
        crc = struct.pack(">I", zlib.crc32(kind + body))
        return struct.pack(">I", len(body)) + kind + body + crc

    header = struct.pack(">IIBBBBB", width, height, 8, {1: 0, 3: 2, 4: 6}[channels], 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(rows))
        + chunk(b"IEND", b"")
    )


def load_paper(data: bytes) -> PaperContext:
    extracted = extract_pdf(data)
    return PaperContext("check", TITLE, ["Ashish Vaswani"], list(enumerate(extracted.pages, 1)))


def main() -> int:
    parser = argparse.ArgumentParser(description="Check the AI features against the real model.")
    parser.add_argument("pdf", nargs="?", type=Path, help=f"a PDF of {TITLE} (else downloaded)")
    path: Path | None = parser.parse_args().pdf

    def say(text: str) -> None:
        print(text, file=sys.stderr, flush=True)

    settings = get_settings()
    uses: list[AIUse] = []

    async def record(use: AIUse) -> None:
        uses.append(use)

    # What is chosen in the app: Claude, ChatGPT, or the reader's own model.
    choice = build_choice(settings, httpx.AsyncClient(), HostedModels(settings, record).explainer())
    if choice.name == "demo":
        say(
            "No AI is set up. Choose Claude, ChatGPT or your own model under AI model in the app, "
            "then try again."
        )
        return 2
    if path is not None:
        data = path.read_bytes()
    else:
        response = httpx.get(PDF_URL, follow_redirects=True, timeout=60)
        response.raise_for_status()
        data = response.content
    explainer = choice.own or choice.default
    results = asyncio.run(run_checks(explainer, load_paper(data), page_png(data, 3), say))
    usage = dict(explainer.usage) if isinstance(explainer, HostedExplainer) else {}
    if isinstance(explainer, HostedExplainer):
        does = explainer.models
        models = f"{does.reader} for the paper, {does.notes} for notes, {does.strong} for maps"
        models += f" and reviews; {explainer.effort} effort"
    else:
        models = choice.own.model if choice.own else explainer.name
    print(report(results, models, usage, uses))
    failed = sum(not passed for result in results for _, passed in result.checks)
    say(f"Done. {failed} checks failed." if failed else "Done. Every check passed.")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
