"""Sends an answer to the reader while the AI is still writing it."""

import asyncio
import logging
from collections.abc import AsyncIterator, Awaitable, Callable

from fastapi import HTTPException, status
from fastapi.responses import StreamingResponse

from app.ai.base import AnswerWatcher
from app.api.schemas import AnswerEvent, ChatMessageOut, ExplainOut, ListMessageOut
from app.services.concepts import Lesson
from app.services.take_comparison import TakeComparison

Result = ExplainOut | list[ChatMessageOut] | list[ListMessageOut] | TakeComparison | Lesson
# Hears which searches are being run before an answer is written.
SearchWatcher = Callable[[list[str]], None]
# Hears what is being done in the library, when the reader asked for changes.
StepWatcher = Callable[[str], None]

# Hears that the answer is written and being compared with the paper.
CheckWatcher = Callable[[], None]

logger = logging.getLogger(__name__)


class AnswerStreams:
    """The answers being written now. One whose reader has left is still finished and saved, as it
    is already being paid for and will be in the chat when they come back."""

    def __init__(self) -> None:
        self._tasks: set[asyncio.Task[None]] = set()

    async def aclose(self) -> None:
        tasks = list(self._tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    def respond(
        self,
        work: Callable[[AnswerWatcher, SearchWatcher, StepWatcher], Awaitable[Result]],
    ) -> StreamingResponse:
        """See ``respond_checked``, for answers that nothing is done with once they are written."""
        return self.respond_checked(lambda text, search, step, _: work(text, search, step))

    def respond_checked(
        self,
        work: Callable[
            [AnswerWatcher, SearchWatcher, StepWatcher, CheckWatcher],
            Awaitable[Result],
        ],
    ) -> StreamingResponse:
        """Each line is a JSON object: ``searching`` with searches being run before the answer,
        ``doing`` with a step of changing the library, ``checking``
        once the answer is written and being compared with the paper, or ``text`` to add to the
        answer (or to start it again with, when ``restart`` is set), then as the last line
        ``result``, or ``error`` with the status the plain request would have failed with, since
        200 was already sent."""

        async def write(send: Callable[[AnswerEvent], None]) -> Result:
            sent = ""

            def on_text(answer: str) -> None:
                nonlocal sent
                if answer.startswith(sent):
                    send(AnswerEvent(text=answer[len(sent) :]))
                else:
                    send(AnswerEvent(text=answer, restart=True))
                sent = answer

            def on_search(queries: list[str]) -> None:
                send(AnswerEvent(searching=queries))

            def on_step(step: str) -> None:
                send(AnswerEvent(doing=step))

            def on_check() -> None:
                send(AnswerEvent(checking=True))

            return await work(on_text, on_search, on_step, on_check)

        return self.stream(write)

    def stream(
        self, work: Callable[[Callable[[AnswerEvent], None]], Awaitable[Result]]
    ) -> StreamingResponse:
        """The lines ``work`` sends, then its result or error (see ``respond``)."""
        lines: asyncio.Queue[AnswerEvent | None] = asyncio.Queue()

        async def run() -> None:
            try:
                last = AnswerEvent(result=await work(lines.put_nowait))
            except HTTPException as error:
                last = AnswerEvent(error=str(error.detail), status=error.status_code)
            except Exception:  # noqa: BLE001 - the reader must hear about it on the open stream
                logger.warning("answer_stream.failed", exc_info=True)
                last = AnswerEvent(
                    error="Something went wrong while answering. Try again.",
                    status=status.HTTP_500_INTERNAL_SERVER_ERROR,
                )
            lines.put_nowait(last)
            lines.put_nowait(None)

        async def body() -> AsyncIterator[str]:
            while (line := await lines.get()) is not None:
                yield line.model_dump_json() + "\n"

        task = asyncio.create_task(run())
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return StreamingResponse(
            body(),
            media_type="application/x-ndjson",
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
        )
