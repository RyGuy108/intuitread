"""Filling an evidence table in a notebook: a short answer from each paper to each question.

The table itself is part of the writing, as any other table. Nothing is kept here.
"""

import asyncio

from fastapi import APIRouter, HTTPException, status

from app.ai.base import AIProviderError, AIRefusedError, EvidenceAnswer, EvidenceRequest
from app.api.deps import ExplainerDep, SessionDep
from app.api.routes.ai import require_text
from app.api.schemas import (
    EvidenceCellOut,
    EvidenceEstimateIn,
    EvidenceEstimateOut,
    EvidenceIn,
)
from app.db.models import Paper
from app.services.evidence_validator import validate_quotes
from app.services.paper_prep import load_context
from app.services.plans import in_credits

router = APIRouter(tags=["notebooks"])

# More than a cell should hold. A model that writes an essay there is cut short.
ANSWER_CHARS = 400


def _cell(answer: EvidenceAnswer | None, pages: list[tuple[int, str]]) -> EvidenceCellOut:
    if answer is None:  # the model left the question out
        return EvidenceCellOut(state="failed")
    if not answer.reported:
        return EvidenceCellOut(state="not_reported")
    text = " ".join(answer.answer.split())
    found = validate_quotes(pages, answer.quotes).citations
    if not found or not text:
        return EvidenceCellOut(state="not_found")
    if len(text) > ANSWER_CHARS:
        text = text[:ANSWER_CHARS].rsplit(" ", 1)[0] + "…"
    first = found[0]
    return EvidenceCellOut(
        state="found",
        answer=text,
        quote=first.quote,
        page_number=first.page_number,
        page_end=first.page_end,
    )


@router.post("/papers/{paper_id}/evidence", response_model=list[EvidenceCellOut])
async def find_evidence(
    paper_id: str, payload: EvidenceIn, session: SessionDep, explainer: ExplainerDep
) -> list[EvidenceCellOut]:
    """What the paper says on each question, in their order, each with a sentence that was found in
    the paper word for word. One AI call."""
    await require_text(session, paper_id, "searched")
    paper = await load_context(session, paper_id)
    await session.commit()  # hold no database connection while the AI reads
    try:
        draft = await explainer.find_evidence(paper, EvidenceRequest(payload.questions))
    except AIRefusedError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    answers = {answer.question: answer for answer in reversed(draft.answers)}
    return [
        _cell(answers.get(number), list(paper.pages))
        for number in range(1, len(payload.questions) + 1)
    ]


@router.post("/evidence/estimate", response_model=EvidenceEstimateOut)
async def estimate_evidence(
    payload: EvidenceEstimateIn, session: SessionDep, explainer: ExplainerDep
) -> EvidenceEstimateOut:
    """About what filling these rows would use, said before the reader starts it. Uses no AI."""
    total = 0.0
    for row in payload.rows:
        if await session.get(Paper, row.paper_id) is None:
            continue
        paper = await load_context(session, row.paper_id)
        request = EvidenceRequest(row.questions)
        cost = await asyncio.to_thread(explainer.evidence_cost, paper, request)
        if cost is None:
            return EvidenceEstimateOut(credits=None)
        total += cost
    return EvidenceEstimateOut(credits=in_credits(total))
