"""Measure how reliable the recommended papers are, with the live search services and real model.

    docker compose exec backend python -m app.check_recommendations > recommendations.md

Each topic below comes with papers any expert would expect to see. For each topic this makes a
reading map and counts how many of them the search put in front of the model and how many it picked,
then has the model rate them for a literature review beside papers from other fields. It makes 3
calls to Claude per topic, billed to ANTHROPIC_API_KEY. Name topics to run only those:

    python -m app.check_recommendations "minimum wage"

``--search-only`` checks the search alone, with the topic as the only query and no calls to Claude.
"""
# ruff: noqa: E501 - paper titles are long

import argparse
import asyncio
import sys
from collections.abc import Sequence
from dataclasses import dataclass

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
from app.providers.openalex import OpenAlexProvider
from app.providers.semantic_scholar import SemanticScholarProvider
from app.services.literature_review import RELATED, RELEVANT, clean_queries
from app.services.literature_search import LiteratureSearch, SearchUnavailableError
from app.services.paper_check import title_match
from app.services.reading_map import NoResultsError, ReadingMapFinder, as_map_candidate

MAP_SIZE = 10
SAME_PAPER = 0.93
DECOYS = 6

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


def _find(title: str, titles: Sequence[str]) -> int | None:
    return next((n for n, t in enumerate(titles) if title_match(t, title) >= SAME_PAPER), None)


async def check_topic(topic: str, finder: ReadingMapFinder, explainer: Explainer | None) -> Outcome:
    wanted = TOPICS[topic]
    result = Outcome(topic, [f"## {topic}", ""], expected=len(wanted))
    try:
        queries, criteria = [topic], ["Is about the topic"]
        if explainer is not None:
            plan = await explainer.plan_review(ReviewPlanRequest(topic))
            queries, criteria = clean_queries([topic, *plan.queries], topic), plan.criteria
        found, _, _ = await finder.candidates(topic, queries)
        shown = [as_map_candidate(c) for c in found]
        places = {title: _find(title, [c.title for c in shown]) for title in wanted}
        result.offered = sum(n is not None for n in places.values())
        result.lines += [f"Searches: {'; '.join(queries)}", ""]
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
            good = paper in right
            if good:
                result.rated += score is not None and score >= RELEVANT
            else:
                result.wrong += score is not None and score >= RELATED
            before = f" (first pass {first.get(number)})" if screen.first_pass else ""
            field = "" if good else "(another field) "
            result.lines.append(f"- {score}{before} {field}{paper.title}")
    except (AIProviderError, NoResultsError, SearchUnavailableError) as error:
        result.lines.append(f"FAILED: {error}")
    return result


def report(outcomes: Sequence[Outcome], *, with_model: bool) -> str:
    def total(name: str) -> int:
        return sum(getattr(o, name) for o in outcomes)

    head = [
        "# How reliable the recommendations are",
        "",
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
        httpx.AsyncClient(
            base_url=settings.arxiv_base_url, timeout=timeout, follow_redirects=True
        ) as arxiv,
    ):
        finder = ReadingMapFinder(
            LiteratureSearch(
                openalex=OpenAlexProvider(openalex, api_key=secret(settings.openalex_api_key)),
                scholar=SemanticScholarProvider(
                    scholar, api_key=secret(settings.semantic_scholar_api_key)
                ),
                arxiv=ArxivProvider(arxiv),
            )
        )
        outcomes = []
        for topic in chosen:  # one at a time: the free search services limit their callers
            print(topic, file=sys.stderr)
            outcomes.append(await check_topic(topic, finder, explainer))
    print(report(outcomes, with_model=explainer is not None))
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
