"""Offline stand-in for Claude, used when no API key is configured and in tests.

It never invents content: it restates the reader's selection and quotes real sentences from the
paper, so every downstream path (quote validation, citations, notes) runs end to end for free.
"""

import re

from app.ai.base import (
    LEVEL_GUIDE,
    ChatDraft,
    ChatRequest,
    DigestRequest,
    DigestStage,
    ExplainDraft,
    ExplainRequest,
    KeyTerm,
    PaperContext,
    Target,
)

DEMO_NOTICE = (
    "_Demo mode: no `ANTHROPIC_API_KEY` is set, so this is a placeholder built from the paper's "
    "own sentences rather than a real explanation._"
)
_SENTENCE = re.compile(r"(?<=[.!?])\s+")


class DemoExplainer:
    name = "demo"

    async def explain(self, paper: PaperContext, request: ExplainRequest) -> ExplainDraft:
        if request.target is Target.PAPER:
            source = " ".join(text for _, text in paper.pages[:1])
        elif request.text:
            source = request.text
        else:
            page = dict(paper.pages).get(request.page_number or 1, "")
            source = page
        sentences = _sentences(source)
        quotes = sentences[:2]
        heading = {
            Target.PAPER: f"**Summary of _{paper.title}_**",
            Target.SNIP: "**About the snipped region**",
            Target.PARAGRAPH: "**About this paragraph**",
            Target.SELECTION: "**About this passage**",
        }[request.target]
        body = " ".join(quotes) or "The selected region has no extractable text."
        return ExplainDraft(
            explanation=(
                f"{heading}\n\n{DEMO_NOTICE}\n\nWritten for {LEVEL_GUIDE[request.level]}.\n\n"
                f"In short: {body}"
            ),
            key_terms=[
                KeyTerm(term=word, meaning="(demo) a key term from the passage")
                for word in _key_terms(source)
            ],
            quotes=quotes,
        )

    async def chat(self, paper: PaperContext, request: ChatRequest) -> ChatDraft:
        words = {w.lower() for w in re.findall(r"[A-Za-z]{4,}", request.question)}
        best: tuple[int, str] = (0, "")
        for _, text in paper.pages:
            for sentence in _sentences(text):
                score = sum(1 for w in re.findall(r"[A-Za-z]{4,}", sentence) if w.lower() in words)
                if score > best[0]:
                    best = (score, sentence)
        if best[0] == 0:
            return ChatDraft(answer=f"{DEMO_NOTICE}\n\nI couldn't find that in the paper.")
        return ChatDraft(
            answer=f'{DEMO_NOTICE}\n\nThe most relevant sentence I found: "{best[1]}"',
            quotes=[best[1]],
        )

    async def digest(self, paper: PaperContext, request: DigestRequest) -> str:
        if request.stage is DigestStage.MAP:
            lines = [f"## Map of _{paper.title}_", "", DEMO_NOTICE, ""]
            for number, text in paper.pages:
                first = next(iter(_sentences(text)), "(no text on this page)")
                lines.append(f"- p. {number}: {first}")
            return "\n".join(lines)
        terms = _key_terms(" ".join(text for _, text in paper.pages))
        return "## Key terms\n\n" + "\n".join(f"- {t}" for t in terms) if terms else ""


def _sentences(text: str) -> list[str]:
    flat = " ".join(text.split())
    return [s.strip() for s in _SENTENCE.split(flat) if len(s.strip()) >= 20]


def _key_terms(text: str) -> list[str]:
    seen: list[str] = []
    for word in re.findall(r"\b[A-Za-z][A-Za-z\-]{7,}\b", text):
        if word.lower() not in (s.lower() for s in seen):
            seen.append(word)
        if len(seen) == 3:
            break
    return seen
