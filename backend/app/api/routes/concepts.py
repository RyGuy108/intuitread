"""Teaching a term or idea the reader met in a paper, or in what was written about it."""

from fastapi import APIRouter, HTTPException, Request, status
from fastapi.responses import StreamingResponse

from app.ai.base import AIProviderError, AIRefusedError, AnswerWatcher, ConceptRequest
from app.api.answer_stream import SearchWatcher, StepWatcher
from app.api.deps import AnswersDep, ConceptDep, ExplainerDep, load_paper
from app.api.schemas import ConceptIn
from app.services.concepts import Lesson
from app.services.paper_prep import load_context
from app.services.passages import opening, paper_passages

router = APIRouter(tags=["ai"])

# Enough to see how the paper uses the term, at a small part of what the whole paper costs.
PASSAGES_CHARS = 2_500


@router.post(
    "/papers/{paper_id}/concepts/stream",
    response_class=StreamingResponse,
    responses={200: {"content": {"application/x-ndjson": {}}}},
)
async def teach(
    request: Request,
    paper_id: str,
    payload: ConceptIn,
    explainer: ExplainerDep,
    concepts: ConceptDep,
    answers: AnswersDep,
) -> StreamingResponse:
    """Teach a term step by step, sent as it is written (see ``AnswerEvent``). One short AI call
    the first time; after that the saved explanation is sent at once."""

    async def work(on_text: AnswerWatcher, _: SearchWatcher, __: StepWatcher) -> Lesson:
        sessions = request.app.state.session_factory
        async with sessions() as session:
            await load_paper(session, paper_id)
            saved = concepts.read(paper_id, payload.term, payload.level, payload.simpler)
            if saved:
                return saved
            paper = await load_context(session, paper_id)
        # The database connection is given back before the wait for the AI.
        usual = concepts.read(paper_id, payload.term, payload.level) if payload.simpler else None
        try:
            draft = await explainer.teach(
                paper_id,
                ConceptRequest(
                    term=payload.term,
                    level=payload.level,
                    title=paper.title,
                    opening=" ".join(opening(paper.pages[0][1])) if paper.pages else "",
                    passages=paper_passages(paper.pages, payload.term, max_chars=PASSAGES_CHARS),
                    meaning=payload.meaning,
                    context=payload.context,
                    earlier=usual.explanation if usual else "",
                    on_text=on_text,
                ),
            )
        except AIRefusedError as error:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
        except AIProviderError as error:
            raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
        if not draft.answer.strip():
            raise HTTPException(status.HTTP_502_BAD_GATEWAY, "the AI wrote nothing; try again")
        lesson = Lesson(
            term=payload.term,
            level=payload.level,
            simpler=payload.simpler,
            explanation=draft.answer,
            builds_on=draft.builds_on[:3],
        )
        async with sessions() as session:
            await load_paper(session, paper_id)  # it may have been deleted meanwhile
        concepts.write(paper_id, lesson)
        return lesson

    return answers.respond(work)
