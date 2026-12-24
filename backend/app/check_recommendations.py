"""Measure how reliable the recommended papers are, with the live search services and real model.

    docker compose exec backend python -m app.check_recommendations > recommendations.md

Each topic below comes with papers any expert would expect to see. For each topic this makes a
reading map and counts how many of them the search put in front of the model and how many it picked,
then has the model rate them for a literature review beside papers from other fields. It makes 4
calls to Claude per topic, billed to ANTHROPIC_API_KEY. Name topics to run only those:

    python -m app.check_recommendations "minimum wage"

``--search-only`` checks the search alone, with the topic as the only query and no calls to Claude.

Most must-have papers can only come from OpenAlex, so a topic it did not answer for says nothing
about the recommendations. OpenAlex is asked first whether it will cover the run, before any call to
Claude, and the run stops if it turns the searches away; those topics are listed as not tested.
"""
# ruff: noqa: E501 - paper titles are long

import argparse
import asyncio
import sys
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass, field

import httpx

from app.ai.base import (
    AIProviderError,
    Explainer,
    Level,
    MapCandidate,
    ReadingMapRequest,
    ReviewPlanRequest,
    ScreenRequest,
)
from app.ai.hosted_explainer import HostedExplainer
from app.ai.hosted_models import HostedModels
from app.core.config import get_settings
from app.providers.arxiv import ArxivProvider
from app.providers.base import ProviderResponseError
from app.providers.datacite import DataCiteProvider
from app.providers.openalex import OpenAlexProvider
from app.providers.semantic_scholar import SemanticScholarProvider
from app.services.literature_review import RELATED, RELEVANT, clean_queries, within_evidence
from app.services.literature_search import (
    LiteratureSearch,
    SearchReport,
    SearchUnavailableError,
)
from app.services.paper_check import normalize_title, title_match
from app.services.reading_map import NoResultsError, ReadingMapFinder, as_map_candidate

MAP_SIZE = 10
SAME_PAPER = 0.93
# A title at least this many words long is not another paper's opening words.
DISTINCTIVE_WORDS = 8
DECOYS = 6
# What one topic costs in OpenAlex searches, in dollars, rounded up: each search is run twice (best
# match, most cited), then citations are followed.
TOPIC_USD = 0.02
TOPIC_USD_SEARCH_ONLY = 0.006
SERVICES = {"openalex": "OpenAlex", "semantic_scholar": "Semantic Scholar", "arxiv": "arXiv"}

# Chosen before any search was run.
TOPICS: dict[str, tuple[str, ...]] = {
    # From the Dec 23 audit, where a five-paper map had only one of the first five.
    "efficient attention for long sequences": (
        "Longformer: The Long-Document Transformer",
        "Big Bird: Transformers for Longer Sequences",
        "Reformer: The Efficient Transformer",
        "Linformer: Self-Attention with Linear Complexity",
        "Rethinking Attention with Performers",
        "Transformers are RNNs: Fast Autoregressive Transformers with Linear Attention",
        "Generating Long Sequences with Sparse Transformers",
        "FlashAttention: Fast and Memory-Efficient Exact Attention with IO-Awareness",
    ),
    "retrieval augmented generation": (
        "Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks",
        "REALM: Retrieval-Augmented Language Model Pre-Training",
        "Dense Passage Retrieval for Open-Domain Question Answering",
        "Reading Wikipedia to Answer Open-Domain Questions",
        "Improving language models by retrieving from trillions of tokens",
        "Leveraging Passage Retrieval with Generative Models for Open Domain Question Answering",
        "Self-RAG: Learning to Retrieve, Generate, and Critique through Self-Reflection",
        "Lost in the Middle: How Language Models Use Long Contexts",
    ),
    "diffusion models for image generation": (
        "Deep Unsupervised Learning using Nonequilibrium Thermodynamics",
        "Denoising Diffusion Probabilistic Models",
        "Generative Modeling by Estimating Gradients of the Data Distribution",
        "Score-Based Generative Modeling through Stochastic Differential Equations",
        "Denoising Diffusion Implicit Models",
        "Diffusion Models Beat GANs on Image Synthesis",
        "High-Resolution Image Synthesis with Latent Diffusion Models",
        "Classifier-Free Diffusion Guidance",
    ),
    "graph neural networks": (
        "The Graph Neural Network Model",
        "Semi-Supervised Classification with Graph Convolutional Networks",
        "Graph Attention Networks",
        "Inductive Representation Learning on Large Graphs",
        "Neural Message Passing for Quantum Chemistry",
        "How Powerful are Graph Neural Networks?",
        "Convolutional Neural Networks on Graphs with Fast Localized Spectral Filtering",
        "A Comprehensive Survey on Graph Neural Networks",
    ),
    "CRISPR genome editing": (
        "A Programmable Dual-RNA-Guided DNA Endonuclease in Adaptive Bacterial Immunity",
        "Multiplex Genome Engineering Using CRISPR/Cas Systems",
        "RNA-Guided Human Genome Engineering via Cas9",
        "Programmable editing of a target base in genomic DNA without double-stranded DNA cleavage",
        "Search-and-replace genome editing without double-strand breaks or donor DNA",
        "CRISPR Provides Acquired Resistance Against Viruses in Prokaryotes",
        "Cpf1 Is a Single RNA-Guided Endonuclease of a Class 2 CRISPR-Cas System",
        "CRISPR-Cas9 Gene Editing for Sickle Cell Disease and β-Thalassemia",
    ),
    "replication crisis in psychology": (
        "Estimating the reproducibility of psychological science",
        "Why Most Published Research Findings Are False",
        "False-Positive Psychology: Undisclosed Flexibility in Data Collection and Analysis Allows Presenting Anything as Significant",
        "Measuring the Prevalence of Questionable Research Practices With Incentives for Truth Telling",
        "Power failure: why small sample size undermines the reliability of neuroscience",
        "Investigating Variation in Replicability: A “Many Labs” Replication Project",
        "The preregistration revolution",
        "Feeling the Future: Experimental Evidence for Anomalous Retroactive Influences on Cognition and Affect",
    ),
    "mindfulness meditation for anxiety and depression": (
        "Meditation Programs for Psychological Stress and Well-being: A Systematic Review and Meta-analysis",
        "The effect of mindfulness-based therapy on anxiety and depression: A meta-analytic review.",
        "Prevention of relapse/recurrence in major depression by mindfulness-based cognitive therapy.",
        "Effectiveness of a meditation-based stress reduction program in the treatment of anxiety disorders",
        "Mindfulness-based stress reduction and health benefits: A meta-analysis",
        "Efficacy of Mindfulness-Based Cognitive Therapy in Prevention of Depressive Relapse",
        "Mindfulness-based therapy: A comprehensive meta-analysis",
        "Mindfulness-Based Stress Reduction vs Escitalopram for the Treatment of Adults With Anxiety Disorders",
    ),
    "perovskite solar cells": (
        "Organometal Halide Perovskites as Visible-Light Sensitizers for Photovoltaic Cells",
        "Efficient Hybrid Solar Cells Based on Meso-Superstructured Organometal Halide Perovskites",
        "Lead Iodide Perovskite Sensitized All-Solid-State Submicron Thin Film Mesoscopic Solar Cell with Efficiency Exceeding 9%",
        "Sequential deposition as a route to high-performance perovskite-sensitized solar cells",
        "Efficient planar heterojunction perovskite solar cells by vapour deposition",
        "Electron-Hole Diffusion Lengths Exceeding 1 Micrometer in an Organometal Trihalide Perovskite Absorber",
        "Compositional engineering of perovskite materials for high-performance solar cells",
        "Cesium-containing triple cation perovskite solar cells: improved stability, reproducibility and high efficiency",
    ),
    "minimum wage effects on employment": (
        "Minimum Wages and Employment: A Case Study of the Fast-Food Industry in New Jersey and Pennsylvania",
        "Minimum Wage Effects Across State Borders: Estimates Using Contiguous Counties",
        "The Effect of Minimum Wages on Low-Wage Jobs",
        "Minimum Wages and Employment",
        "Revisiting the Minimum Wage—Employment Debate: Throwing Out the Baby with the Bathwater?",
        "The Effect of the Minimum Wage on Employment and Unemployment",
        "Do Minimum Wages Really Reduce Teen Employment? Accounting for Heterogeneity and Selectivity in State Panel Data",
        "Myth and Measurement: The New Economics of the Minimum Wage",
    ),
}


@dataclass
class Outcome:
    topic: str
    lines: list[str]
    expected: int = 0
    offered: int = 0
    picked: int = 0
    # Must-have papers rated relevant, of those offered; papers from other fields let through.
    rated: int = 0
    wrong: int = 0
    # Set when OpenAlex did not do its part, so the other numbers mean nothing: why.
    untested: str = ""
    # What the services that failed did, for those that failed at least one search.
    trouble: list[str] = field(default_factory=list)


def _find(title: str, titles: Sequence[str]) -> int | None:
    """Where the paper is in the list. Its record may add a subtitle ("...: A Randomized Trial")."""
    for n, other in enumerate(titles):
        if title_match(other, title) >= SAME_PAPER:
            return n
    start = normalize_title(title)
    if len(start.split()) < DISTINCTIVE_WORDS:
        return None
    return next(
        (n for n, t in enumerate(titles) if normalize_title(t).startswith(f"{start} ")), None
    )


def service_trouble(report: SearchReport) -> list[str]:
    lines = []
    for source in report.failed:
        partly = source in report.found
        did = "answered only some of the searches" if partly else "did not answer any search"
        why = f" {report.problems[source]}" if source in report.problems else ""
        lines.append(f"{SERVICES.get(source, source)} {did}.{why}")
    return lines


async def openalex_problem(openalex: OpenAlexProvider, topics: int, each_usd: float) -> str | None:
    """Why OpenAlex can't cover a run of this many topics, or None when it can."""
    try:
        await openalex.by_ids(["W2741809807"])  # the cheapest request that is still counted
    except ProviderResponseError as error:
        return error.advice or "OpenAlex is not answering. Try again later."
    left, needed = openalex.remaining_usd, topics * each_usd
    if left is None or left >= needed:
        return None
    fits = int(left / each_usd)
    fewer = f", or name topics to run at most {fits} today" if fits else ""
    return (
        f"This run needs about ${needed:.2f} of OpenAlex searches and today's allowance has "
        f"${left:.2f} left. A free key from openalex.org/settings/api, set as OPENALEX_API_KEY in "
        f".env, allows $1 a day. Set one{fewer}, or wait for the allowance to refill."
    )


async def check_topic(topic: str, finder: ReadingMapFinder, explainer: Explainer | None) -> Outcome:
    wanted = TOPICS[topic]
    result = Outcome(topic, [f"## {topic}", ""], expected=len(wanted))
    try:
        queries, criteria = [topic], ["Is about the topic"]
        if explainer is not None:
            plan = await explainer.plan_review(ReviewPlanRequest(topic))
            queries, criteria = clean_queries([topic, *plan.queries], topic), plan.criteria
        found, searched, _ = await finder.candidates(topic, queries)
        result.trouble = service_trouble(searched)
        if "openalex" in searched.failed and (
            "openalex" not in searched.found or "openalex" in searched.problems
        ):
            result.untested = searched.problems.get("openalex", "OpenAlex did not answer.")
            result.lines.append(f"NOT TESTED: {result.untested}")
            return result
        shown = [as_map_candidate(c) for c in found]
        places = {title: _find(title, [c.title for c in shown]) for title in wanted}
        result.offered = sum(n is not None for n in places.values())
        result.lines += [f"Searches: {'; '.join(queries)}", ""]
        if result.trouble:
            result.lines += [*result.trouble, "Papers may be missing below because of that.", ""]
        result.lines += [f"- NOT FOUND: {t}" for t, n in places.items() if n is None]
        if explainer is None:
            return result

        draft = await explainer.reading_map(
            ReadingMapRequest(topic, shown, MAP_SIZE, Level.UNDERGRAD)
        )
        picks = [(shown[p.number - 1], p.reason) for p in draft.picks if p.number <= len(shown)]
        result.picked = sum(_find(t, [c.title for c, _ in picks]) is not None for t in wanted)
        result.lines += ["", "Reading map:", ""]
        result.lines += [
            f"{n}. {c.title} ({c.year}): {reason}" for n, (c, reason) in enumerate(picks, 1)
        ]

        right = [shown[n] for n in places.values() if n is not None]
        others = [papers for name, papers in TOPICS.items() if name != topic]
        decoys = [MapCandidate(papers[0], (), None, "") for papers in others][:DECOYS]
        # Decoys go first and last, so position gives nothing away.
        mixed = [*decoys[: DECOYS // 2], *right, *decoys[DECOYS // 2 :]]
        screen = await explainer.screen_papers(ScreenRequest(topic, criteria, mixed))
        scores = {r.number: r.score for r in screen.ratings}
        first = dict(scores)
        if screen.first_pass:
            # As in a review: what the small model gives any score is rated again by the strongest.
            again = [n for n in range(1, len(mixed) + 1) if first.get(n, 0) > 0]
            close = ScreenRequest(topic, criteria, [mixed[n - 1] for n in again], closely=True)
            closer = await explainer.screen_papers(close)
            scores |= {
                again[r.number - 1]: r.score for r in closer.ratings if 1 <= r.number <= len(again)
            }
        result.lines += ["", "Literature review ratings:", ""]
        for number, paper in enumerate(mixed, 1):
            score = scores.get(number)
            if score is not None:
                score = within_evidence(score, paper.abstract)
            good = paper in right
            if good:
                result.rated += score is not None and score >= RELEVANT
            else:
                result.wrong += score is not None and score >= RELATED
            before = f" (first pass {first.get(number)})" if screen.first_pass else ""
            field = "" if good else "(another field) "
            result.lines.append(f"- {score}{before} {field}{paper.title}")
    except SearchUnavailableError as error:
        result.untested = str(error)
        result.lines.append(f"NOT TESTED: {error}")
    except (AIProviderError, NoResultsError) as error:
        result.lines.append(f"FAILED: {error}")
    return result


def report(outcomes: Sequence[Outcome], *, with_model: bool) -> str:
    tested = [o for o in outcomes if not o.untested]

    def total(name: str) -> int:
        return sum(getattr(o, name) for o in tested)

    head = ["# How reliable the recommendations are", ""]
    if len(tested) < len(outcomes):
        why = next(o.untested for o in outcomes if o.untested)
        head += [
            f"**{len(outcomes) - len(tested)} of {len(outcomes)} topics could not be tested, and "
            f"are not in the numbers below.** {why}",
            "",
        ]
    # Each once, with how many topics it was the same for.
    trouble = Counter(line for o in tested for line in o.trouble)
    if trouble:
        head += ["Some searches failed, so some papers may be missing for that reason:", ""]
        head += [f"- In {n} of {len(tested)} topics, {line}" for line, n in trouble.items()]
        head += [""]
    head += [
        f"- Must-have papers the search found: {total('offered')} of {total('expected')}",
    ]
    if with_model:
        head += [
            f"- Must-have papers in the {MAP_SIZE}-paper reading maps: {total('picked')}",
            f"- Must-have papers rated relevant: {total('rated')} of {total('offered')}",
            f"- Papers from other fields let through: {total('wrong')}",
        ]
    return "\n".join([*head, "", *("\n".join([*o.lines, ""]) for o in outcomes)])


async def main() -> int:
    parser = argparse.ArgumentParser(description="Measure how reliable the recommendations are.")
    parser.add_argument("topics", nargs="*", help="run only topics containing these words")
    parser.add_argument("--search-only", action="store_true", help="make no calls to Claude")
    args = parser.parse_args()
    chosen = [t for t in TOPICS if not args.topics or any(a.lower() in t for a in args.topics)]
    if not chosen:
        print(f"No such topic. There are: {', '.join(TOPICS)}", file=sys.stderr)
        return 2
    settings = get_settings()
    explainer = None if args.search_only else HostedModels(settings).explainer()
    if explainer is not None and not isinstance(explainer, HostedExplainer):
        print(
            "Choose Claude or ChatGPT under AI model in the app first, or use --search-only.",
            file=sys.stderr,
        )
        return 2

    def secret(value: object) -> str | None:
        return value.get_secret_value() if hasattr(value, "get_secret_value") else None

    timeout = settings.provider_timeout_seconds
    async with (
        httpx.AsyncClient(base_url=settings.openalex_base_url, timeout=timeout) as openalex,
        httpx.AsyncClient(base_url=settings.semantic_scholar_base_url, timeout=timeout) as scholar,
        httpx.AsyncClient(base_url=settings.datacite_base_url, timeout=timeout) as datacite,
        httpx.AsyncClient(
            base_url=settings.arxiv_base_url, timeout=timeout, follow_redirects=True
        ) as arxiv,
    ):
        provider = OpenAlexProvider(openalex, api_key=secret(settings.openalex_api_key))
        each_usd = TOPIC_USD_SEARCH_ONLY if explainer is None else TOPIC_USD
        problem = await openalex_problem(provider, len(chosen), each_usd)
        if problem is not None:
            print(f"Stopped before any call to Claude. {problem}", file=sys.stderr)
            return 1
        finder = ReadingMapFinder(
            LiteratureSearch(
                openalex=provider,
                scholar=SemanticScholarProvider(
                    scholar, api_key=secret(settings.semantic_scholar_api_key)
                ),
                arxiv=ArxivProvider(arxiv),
                datacite=DataCiteProvider(datacite),
            )
        )
        outcomes: list[Outcome] = []
        for topic in chosen:  # one at a time: the free search services limit their callers
            print(topic, file=sys.stderr)
            outcomes.append(await check_topic(topic, finder, explainer))
            if outcomes[-1].untested:
                break  # the next topics would pay Claude for searches that fail the same way
    stopped = outcomes[-1].untested
    for topic in chosen[len(outcomes) :]:
        outcomes.append(Outcome(topic, [f"## {topic}", "", "NOT TESTED"], untested=stopped))
    print(report(outcomes, with_model=explainer is not None))
    if stopped:
        print(f"Stopped early. {stopped}", file=sys.stderr)
    return 1 if stopped else 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
