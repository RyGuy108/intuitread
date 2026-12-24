"""The reader's own summary, compared with the paper."""

from collections.abc import Callable

from fastapi import APIRouter, HTTPException, Request, status
from fastapi.responses import StreamingResponse

from app.ai.base import AIProviderError, AIRefusedError, CompareRequest, TakePoint
from app.api.deps import (
    AnswersDep,
    ComparisonDep,
    ExplainerDep,
    PrepDep,
    SessionDep,
    load_paper,
)
from app.api.routes.ai import require_text
from app.api.schemas import AnswerEvent, TakeIn
from app.services.paper_prep import load_context
from app.services.take_comparison import TakeChecker, TakeComparison

router = APIRouter(tags=["ai"])


@router.get("/papers/{paper_id}/comparison", response_model=TakeComparison | None)
async def get_comparison(
    paper_id: str, session: SessionDep, comparisons: ComparisonDep
) -> TakeComparison | None:
    """The last comparison of the reader's summary with the paper, or null before the first."""
    await load_paper(session, paper_id)
    return comparisons.read(paper_id)


@router.post(
    "/papers/{paper_id}/comparison/stream",
    response_class=StreamingResponse,
    responses={200: {"content": {"application/x-ndjson": {}}}},
)
async def compare(
    request: Request,
    paper_id: str,
    payload: TakeIn,
    explainer: ExplainerDep,
    prep: PrepDep,
    comparisons: ComparisonDep,
    answers: AnswersDep,
) -> StreamingResponse:
    """Compare the reader's summary with the paper (one AI call). Each point is sent as soon as it
    is written and its quotes are found in the paper (see ``AnswerEvent``)."""

    async def work(send: Callable[[AnswerEvent], None]) -> TakeComparison:
        async with request.app.state.session_factory() as session:
            await require_text(session, paper_id, "compared with your summary")
            prep.start(paper_id, extras=False, opened=True)
            context = await load_context(session, paper_id, prep.digest(paper_id))
        # The database connection is given back before the wait for the AI.
        checker = TakeChecker(context.pages, payload.take, payload.level)

        def on_points(points: list[TakePoint]) -> None:
            send(AnswerEvent(points=checker.check(points).points))

        try:
            draft = await explainer.compare_take(
                context, CompareRequest(payload.take, payload.level, on_points)
            )
        except AIRefusedError as error:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
        except AIProviderError as error:
            raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
        found = checker.check(draft.points)
        async with request.app.state.session_factory() as session:
            await load_paper(session, paper_id)  # it may have been deleted meanwhile
        comparisons.write(paper_id, found)
        return found

    return answers.stream(work)
