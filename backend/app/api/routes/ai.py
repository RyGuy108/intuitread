import asyncio
import base64
import binascii
import logging
from collections.abc import Callable, Sequence
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request, Response, status
from fastapi.responses import PlainTextResponse, StreamingResponse
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.base import (
    AIProviderError,
    AIRefusedError,
    AnswerWatcher,
    ChatDraft,
    ChatRequest,
    CiteRequest,
    ExplainDraft,
    Explainer,
    ExplainRequest,
    KeyTerm,
    Level,
    PaperContext,
    Target,
)
from app.ai.hosted_explainer import HostedExplainer
from app.ai.hosted_models import HostedModels
from app.ai.model_choice import ModelChoice
from app.ai.savings import Saving
from app.api.answer_stream import SearchWatcher, StepWatcher
from app.api.deps import (
    AnswersDep,
    DetailsDep,
    ExplainerDep,
    MemoryDep,
    PrepDep,
    SessionDep,
    SummaryDep,
    load_paper,
)
from app.api.schemas import (
    AIStatusOut,
    AnswerEvent,
    ChatIn,
    ChatMessageOut,
    CitationOut,
    CiteIn,
    ExplainIn,
    ExplainOut,
    KeyTermOut,
    MemoryIn,
    MemoryOut,
    PaperCostOut,
    PaperPassageOut,
    PrepOut,
    SummaryIn,
)
from app.api.security import runs_this_app
from app.core.config import Settings
from app.db.models import ChatMessage, Paper
from app.services.ai_costs import paper_cost
from app.services.chat_memory import ChatMemory, MemoryTurn, condensed, render
from app.services.evidence_validator import ValidatedQuotes, is_cut_short, validate_quotes
from app.services.paper_extras import SUMMARY
from app.services.paper_prep import PaperPrep, PrepStatus, WriteStep, load_context
from app.services.passages import question_passages
from app.services.reused_answers import KEY, request_key, reused, saved_answer
from app.services.structured_summary import StructuredSummary, recite

router = APIRouter(tags=["ai"])
logger = logging.getLogger(__name__)
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


@router.get("/ai/status", response_model=AIStatusOut)
async def ai_status(
    request: Request, session: SessionDep, explainer: ExplainerDep, paper_id: str | None = None
) -> AIStatusOut:
    savings = _hosted(request).savings.on
    if explainer.own is not None:
        found = AIStatusOut(provider=explainer.name, model=explainer.own.model, savings=savings)
        if paper_id is not None:
            await load_paper(session, paper_id)
            context = await load_context(session, paper_id)
            read = explainer.own.pages_read(context)
            if read < len(context.pages):
                found.pages_read, found.pages_total = read, len(context.pages)
        return found
    hosted = explainer.default
    if not isinstance(hosted, HostedExplainer):
        return AIStatusOut(provider=explainer.name, model=None, savings=savings)
    return AIStatusOut(
        paid_by=hosted.keys.order()[0].name if hosted.keys.several and runs_this_app() else None,
        provider=hosted.name,
        model=hosted.models.reader,
        effort=hosted.usual_effort,
        strong_model=hosted.hard_model,
        hard_effort=hosted.hard_effort,
        savings=savings,
        can_wait=hosted.can_wait,
    )


def _hosted(request: Request) -> HostedModels:
    hosted: HostedModels = request.app.state.hosted
    return hosted


def _asked(request: Request, explainer: Explainer, question: str, *settings: object) -> str | None:
    """What identifies a request to answer it from memory next time. None: always ask the AI."""
    savings = _hosted(request).savings
    if Saving.REUSE not in savings or not isinstance(explainer, ModelChoice):
        return None
    hosted = explainer.default
    # Another model, or another way of asking it, may well answer differently.
    who: list[object] = [explainer.name, *savings.on]
    if explainer.own is not None:
        who.append(explainer.own.model)
    elif isinstance(hosted, HostedExplainer):
        who += [hosted.models, hosted.effort]
    return request_key(question, *settings, *who)


async def _context(session: SessionDep, prep: PaperPrep, paper_id: str) -> PaperContext:
    await load_paper(session, paper_id)
    prep.start_notes(paper_id)
    return await load_context(session, paper_id, prep.digest(paper_id))


def _prep_out(found: PrepStatus, writing: dict[str, WriteStep], details_pending: bool) -> PrepOut:
    return PrepOut(
        state=found.state.value,
        stages_done=found.stages_done,
        stages_total=found.stages_total,
        stage=found.stage.value if found.stage else None,
        error=found.error,
        writing=writing,
        details_pending=details_pending,
    )


@router.get("/papers/{paper_id}/prep", response_model=PrepOut)
async def prep_status(
    paper_id: str, session: SessionDep, prep: PrepDep, details: DetailsDep
) -> PrepOut:
    """What is being worked out for the paper now. Looking starts nothing."""
    await load_paper(session, paper_id)
    return _prep_out(prep.status(paper_id), prep.writing(paper_id), details.running(paper_id))


@router.post("/papers/{paper_id}/keep-ready", status_code=status.HTTP_204_NO_CONTENT)
async def keep_ready(
    paper_id: str, session: SessionDep, explainer: ExplainerDep, prep: PrepDep
) -> Response:
    """The reader still has the paper open. Claude forgets a paper an hour after its last use, and
    loading it again is slow and costs about forty times what keeping it does."""
    await load_paper(session, paper_id)

    async def load() -> PaperContext:
        context = await load_context(session, paper_id, prep.digest(paper_id))
        await session.commit()  # hold no database connection while waiting for the AI
        return context

    try:
        await explainer.keep_ready(paper_id, load)
    except AIProviderError as error:
        # Nothing the reader needs to hear about: the next question loads the paper again.
        logger.warning("ai.keep_ready_failed", extra={"paper_id": paper_id, "reason": str(error)})
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/papers/{paper_id}/cost", response_model=PaperCostOut)
async def get_cost(request: Request, paper_id: str, session: SessionDep) -> PaperCostOut:
    """What the AI calls on this paper have cost, from the tokens each really used."""
    await load_paper(session, paper_id)
    settings: Settings = request.app.state.settings
    return await paper_cost(session, paper_id, in_dollars=not settings.in_production)


@router.post("/papers/{paper_id}/explain", response_model=ExplainOut)
async def explain(
    request: Request,
    paper_id: str,
    payload: ExplainIn,
    session: SessionDep,
    explainer: ExplainerDep,
    memory: MemoryDep,
    prep: PrepDep,
) -> ExplainOut:
    return await _explain(request, paper_id, payload, session, explainer, memory, prep)


@router.post(
    "/papers/{paper_id}/explain/stream",
    response_class=StreamingResponse,
    responses={200: {"content": {"application/x-ndjson": {}}}},
)
async def stream_explain(
    request: Request,
    paper_id: str,
    payload: ExplainIn,
    explainer: ExplainerDep,
    memory: MemoryDep,
    prep: PrepDep,
    answers: AnswersDep,
) -> StreamingResponse:
    """The same as ``/explain``, sent as it is written (see ``AnswerEvent``). The key terms and
    the quotes, checked against the paper, come with the result at the end."""

    async def work(on_text: AnswerWatcher, _: SearchWatcher, __: StepWatcher) -> ExplainOut:
        async with request.app.state.session_factory() as session:
            return await _explain(
                request, paper_id, payload, session, explainer, memory, prep, on_text
            )

    return answers.respond(work)


async def _explain(
    request: Request,
    paper_id: str,
    payload: ExplainIn,
    session: AsyncSession,
    explainer: Explainer,
    memory: ChatMemory,
    prep: PaperPrep,
    on_text: AnswerWatcher | None = None,
) -> ExplainOut:
    settings: Settings = request.app.state.settings
    context = await _context(session, prep, paper_id)
    image: bytes | None = None
    if payload.target is Target.SNIP:
        if not payload.image_base64:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "a snip needs an image")
        image = _decode_png(payload.image_base64)
    elif (
        payload.target in (Target.SELECTION, Target.PARAGRAPH) and not (payload.text or "").strip()
    ):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "select some text first")
    if not any(text.strip() for _, text in context.pages) and payload.target is not Target.SNIP:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "this PDF has no text layer (it may be a scan); use the snip tool instead",
        )
    remembered = await _prompt_memory(session, memory, context, settings.chat_history_limit)
    await session.commit()  # hold no database connection while the AI answers
    try:
        draft = await explainer.explain(
            context,
            ExplainRequest(
                target=payload.target,
                level=payload.level,
                page_number=payload.page_number,
                text=payload.text,
                image_png=image,
                memory=remembered,
                question=payload.question,
                hard=payload.hard,
                on_text=on_text,
            ),
        )
    except AIRefusedError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    checked = validate_quotes(context.pages, draft.quotes)
    saved = (
        await save_explanation(session, memory, paper_id, payload, draft, checked)
        if payload.save_to_chat
        else []
    )
    return ExplainOut(
        explanation=draft.explanation,
        key_terms=[KeyTermOut(term=t.term, meaning=t.meaning) for t in draft.key_terms],
        citations=[CitationOut.model_validate(c.as_dict()) for c in checked.citations],
        unverified_quotes=len(checked.rejected),
        provider=explainer.name,
        level=payload.level,
        messages=[ChatMessageOut.model_validate(m) for m in saved],
    )


async def save_explanation(
    session: AsyncSession,
    memory: ChatMemory,
    paper_id: str,
    payload: ExplainIn,
    draft: ExplainDraft,
    checked: ValidatedQuotes,
    mark: dict[str, Any] | None = None,
) -> list[ChatMessage]:
    """Add what was explained, and the explanation, to the paper's chat."""
    label = payload.label or _default_label(payload.target)
    where = f" on page {payload.page_number}" if payload.page_number else ""
    source = (payload.text or "").strip()
    if payload.question:
        asked = f"About this {label.lower()}{where} (sent as an image): {payload.question}"
    else:
        asked = f"Explain this {label.lower()}{where}"
        asked += f":\n\n> {source[:2000]}" if source else " (sent as an image)."
    question = ChatMessage(
        paper_id=paper_id,
        role="user",
        kind="explain",
        content=asked,
        citations=[],
        extra={
            "label": label,
            "page_number": payload.page_number,
            "source": source[:2000],
            "image": payload.target is Target.SNIP,
            "question": payload.question,
            "level": payload.level.value,
            **({"hard": True} if payload.hard else {}),
        },
    )
    answer = ChatMessage(
        paper_id=paper_id,
        role="assistant",
        kind="explain",
        content=_with_key_terms(draft.explanation, draft.key_terms),
        citations=[c.as_dict() for c in checked.citations],
        extra={"unverified_quotes": len(checked.rejected), "level": payload.level.value}
        | draft.credit()
        | (mark or {}),
    )
    return await _save_turn(session, memory, paper_id, question, answer)


async def _save_turn(
    session: AsyncSession,
    memory: ChatMemory,
    paper_id: str,
    question: ChatMessage,
    answer: ChatMessage,
) -> list[ChatMessage]:
    session.add(question)
    await session.flush()
    session.add(answer)
    await session.commit()
    await _write_memory(session, memory, paper_id)
    return [question, answer]


@router.get("/papers/{paper_id}/chat", response_model=list[ChatMessageOut])
async def chat_history(paper_id: str, session: SessionDep) -> list[ChatMessageOut]:
    await load_paper(session, paper_id)
    query = (
        select(ChatMessage)
        .where(ChatMessage.paper_id == paper_id)
        .order_by(ChatMessage.created_at, ChatMessage.role.desc())
    )
    messages = [ChatMessageOut.model_validate(m) for m in (await session.scalars(query)).all()]
    if any(is_cut_short(str(c.get("quote", ""))) for m in messages for c in m.citations):
        # Quotes saved before they were completed over page breaks: complete them now.
        pages = (await load_context(session, paper_id)).pages
        for message in messages:
            message.citations = _recheck(pages, message.citations)
    return messages


def _recheck(
    pages: Sequence[tuple[int, str]], citations: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    checked = validate_quotes(pages, [str(c.get("quote", "")) for c in citations])
    if checked.rejected:
        return citations
    return [c.as_dict() for c in checked.citations]


@router.post("/papers/{paper_id}/chat", response_model=list[ChatMessageOut])
async def chat(
    request: Request,
    paper_id: str,
    payload: ChatIn,
    session: SessionDep,
    explainer: ExplainerDep,
    memory: MemoryDep,
    prep: PrepDep,
) -> list[ChatMessage]:
    return await _chat(request, paper_id, payload, session, explainer, memory, prep)


@router.post(
    "/papers/{paper_id}/chat/stream",
    response_class=StreamingResponse,
    responses={200: {"content": {"application/x-ndjson": {}}}},
)
async def stream_chat(
    request: Request,
    paper_id: str,
    payload: ChatIn,
    explainer: ExplainerDep,
    memory: MemoryDep,
    prep: PrepDep,
    answers: AnswersDep,
) -> StreamingResponse:
    """The same as asking with ``/chat``, sent as it is written (see ``AnswerEvent``). The quotes,
    checked against the paper, come with the saved messages at the end."""

    async def work(
        on_text: AnswerWatcher, _: SearchWatcher, __: StepWatcher
    ) -> list[ChatMessageOut]:
        async with request.app.state.session_factory() as session:
            saved = await _chat(
                request,
                paper_id,
                payload,
                session,
                explainer,
                memory,
                prep,
                on_text,
            )
            return [ChatMessageOut.model_validate(m) for m in saved]

    return answers.respond(work)


async def _chat(
    request: Request,
    paper_id: str,
    payload: ChatIn,
    session: AsyncSession,
    explainer: Explainer,
    memory: ChatMemory,
    prep: PaperPrep,
    on_text: AnswerWatcher | None = None,
) -> list[ChatMessage]:
    settings: Settings = request.app.state.settings
    context = await _context(session, prep, paper_id)
    key = None
    if not payload.attachments:
        key = _asked(
            request,
            explainer,
            payload.question,
            payload.level,
            payload.outside,
            payload.hard,
            payload.focus_text,
            memory.notes(paper_id),
        )
    earlier = None if payload.fresh else await saved_answer(session, paper_id, "chat", key)
    if earlier is not None:
        return await _save_turn(
            session, memory, paper_id, _question(paper_id, payload), _again(earlier)
        )
    remembered = await _prompt_memory(session, memory, context, settings.chat_history_limit)
    await session.commit()  # hold no database connection while the AI answers
    try:
        draft = await explainer.chat(
            context,
            ChatRequest(
                question=payload.question,
                level=payload.level,
                focus_text=payload.focus_text,
                memory=remembered,
                outside=payload.outside,
                hard=payload.hard,
                attachments=[(a.name, a.text) for a in payload.attachments],
                on_text=on_text,
            ),
        )
    except AIRefusedError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    checked = validate_quotes(context.pages, draft.quotes)
    extra: dict[str, Any] = {} if key is None else {KEY: key}
    return await save_answer(session, memory, paper_id, payload, draft, checked, extra)


async def save_answer(
    session: AsyncSession,
    memory: ChatMemory,
    paper_id: str,
    payload: ChatIn,
    draft: ChatDraft,
    checked: ValidatedQuotes,
    mark: dict[str, Any] | None = None,
) -> list[ChatMessage]:
    """Add a question and its answer to the paper's chat."""
    answer = ChatMessage(
        paper_id=paper_id,
        role="assistant",
        content=draft.answer,
        citations=[c.as_dict() for c in checked.citations],
        extra=draft.credit() | (mark or {}),
    )
    return await _save_turn(session, memory, paper_id, _question(paper_id, payload), answer)


def _again(answer: ChatMessage) -> ChatMessage:
    """A saved answer, shown once more under the question that was asked again."""
    return ChatMessage(
        paper_id=answer.paper_id,
        role="assistant",
        kind=answer.kind,
        content=answer.content,
        citations=answer.citations,
        extra=reused(answer),
    )


def _question(paper_id: str, payload: ChatIn) -> ChatMessage:
    extra: dict[str, object] = {"outside": True} if payload.outside else {}
    if payload.hard:
        extra["hard"] = True
    if payload.focus_text:
        extra["focus"] = payload.focus_text[:2000]
    if payload.attachments:
        extra["attachments"] = [a.name for a in payload.attachments]
    return ChatMessage(
        paper_id=paper_id, role="user", content=payload.question, citations=[], extra=extra
    )


@router.delete("/papers/{paper_id}/chat", status_code=status.HTTP_204_NO_CONTENT)
async def clear_chat(
    paper_id: str,
    session: SessionDep,
    memory: MemoryDep,
    scope: Literal["chat", "cite", "all"] = "chat",
) -> Response:
    """Clear the chat (questions and explanations), the Cite searches, or both."""
    await load_paper(session, paper_id)
    query = delete(ChatMessage).where(ChatMessage.paper_id == paper_id)
    if scope == "cite":
        query = query.where(ChatMessage.kind == "cite")
    elif scope == "chat":
        query = query.where(ChatMessage.kind != "cite")
    await session.execute(query)
    await session.commit()
    await _write_memory(session, memory, paper_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# How much of a question's rarest words a passage must have to be shown beside it.
WORTH_SHOWING = 0.3


@router.get("/papers/{paper_id}/passages", response_model=list[PaperPassageOut])
async def matching_passages(
    paper_id: str, q: Annotated[str, Query(max_length=1_000)], session: SessionDep
) -> list[PaperPassageOut]:
    """The passages of the paper that share the most with a question. Uses no AI."""
    await load_paper(session, paper_id)
    pages = (await load_context(session, paper_id)).pages
    await session.commit()
    found = await asyncio.to_thread(
        question_passages, pages, q, max_chars=2_500, least=WORTH_SHOWING
    )
    return [PaperPassageOut(page_number=page, text=text) for page, text in found[:3]]


NOTHING_FOUND = "Nothing in this paper answers this."


@router.post("/papers/{paper_id}/cite", response_model=list[ChatMessageOut])
async def cite(
    request: Request,
    paper_id: str,
    payload: CiteIn,
    session: SessionDep,
    explainer: ExplainerDep,
    memory: MemoryDep,
    prep: PrepDep,
) -> list[ChatMessage]:
    """Cite mode: only the paper's own sentences that answer the question, with their pages.

    No explanation and no other papers. Every sentence is checked word for word against the
    paper; when none survive, the answer says nothing in the paper answers it. The search and
    its sentences go into the paper's memory file, so the chat can follow up on them.
    """
    return await _cite(request, paper_id, payload, session, explainer, memory, prep)


@router.post(
    "/papers/{paper_id}/cite/stream",
    response_class=StreamingResponse,
    responses={200: {"content": {"application/x-ndjson": {}}}},
)
async def stream_cite(
    request: Request,
    paper_id: str,
    payload: CiteIn,
    explainer: ExplainerDep,
    memory: MemoryDep,
    prep: PrepDep,
    answers: AnswersDep,
) -> StreamingResponse:
    """The same as ``/cite``, with each sentence sent as soon as it is written and found in the
    paper (see ``AnswerEvent``)."""

    async def work(send: Callable[[AnswerEvent], None]) -> list[ChatMessageOut]:
        def on_found(found: ValidatedQuotes) -> None:
            send(AnswerEvent(quotes=[CitationOut(**c.as_dict()) for c in found.citations]))

        async with request.app.state.session_factory() as session:
            saved = await _cite(
                request, paper_id, payload, session, explainer, memory, prep, on_found
            )
            return [ChatMessageOut.model_validate(m) for m in saved]

    return answers.stream(work)


async def _cite(
    request: Request,
    paper_id: str,
    payload: CiteIn,
    session: AsyncSession,
    explainer: Explainer,
    memory: ChatMemory,
    prep: PaperPrep,
    on_found: Callable[[ValidatedQuotes], None] | None = None,
) -> list[ChatMessage]:
    context = await _context(session, prep, paper_id)
    if not any(text.strip() for _, text in context.pages):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "this PDF has no text layer (it may be a scan), so it can't be searched",
        )
    key = _asked(request, explainer, payload.question)
    earlier = None if payload.fresh else await saved_answer(session, paper_id, "cite", key)
    if earlier is not None:
        asked = ChatMessage(
            paper_id=paper_id, role="user", kind="cite", content=payload.question, citations=[]
        )
        return await _save_turn(session, memory, paper_id, asked, _again(earlier))
    await session.commit()  # hold no database connection while the AI answers

    def on_quotes(quotes: list[str]) -> None:
        if on_found is not None:
            on_found(validate_quotes(context.pages, quotes))

    try:
        draft = await explainer.cite(
            context, CiteRequest(payload.question, on_quotes if on_found is not None else None)
        )
    except AIRefusedError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    checked = validate_quotes(context.pages, draft.quotes)
    mark = draft.credit() | ({KEY: key} if key is not None else {})
    return await save_find(session, memory, paper_id, payload.question, checked, mark)


async def save_find(
    session: AsyncSession,
    memory: ChatMemory,
    paper_id: str,
    asked: str,
    checked: ValidatedQuotes,
    mark: dict[str, Any] | None = None,
) -> list[ChatMessage]:
    """Add a search of the paper, and the sentences it found, to the paper's chat."""
    citations = [c.as_dict() for c in checked.citations]
    # The memory file keeps the sentences themselves, so a follow-up question can use them.
    content = (
        "\n".join(f'- "{c.quote}" ({c.pages})' for c in checked.citations)
        if citations
        else NOTHING_FOUND
    )
    question = ChatMessage(paper_id=paper_id, role="user", kind="cite", content=asked, citations=[])
    answer = ChatMessage(
        paper_id=paper_id,
        role="assistant",
        kind="cite",
        content=content,
        citations=citations,
        extra={"found": bool(citations), "unverified_quotes": len(checked.rejected)} | (mark or {}),
    )
    return await _save_turn(session, memory, paper_id, question, answer)


@router.get("/papers/{paper_id}/structured-summary", response_model=StructuredSummary | None)
async def get_structured_summary(
    paper_id: str,
    session: SessionDep,
    summaries: SummaryDep,
    prep: PrepDep,
    wait: bool = False,
) -> StructuredSummary | None:
    """The saved structured summary, or null before it is first written. With ``wait``, one being
    written now is waited for."""
    await load_paper(session, paper_id)
    if wait and summaries.read(paper_id) is None:
        await session.commit()  # hold no database connection while waiting
        await prep.await_extra(paper_id, SUMMARY)
    found = summaries.read(paper_id)
    if found and any(is_cut_short(c.quote) for p in found.points for c in p.citations):
        # Saved before quotes were completed over page breaks: complete them now.
        return recite(list((await load_context(session, paper_id)).pages), found)
    return found


@router.post("/papers/{paper_id}/structured-summary", response_model=StructuredSummary)
async def write_structured_summary(
    paper_id: str,
    payload: SummaryIn,
    session: SessionDep,
    summaries: SummaryDep,
    prep: PrepDep,
) -> StructuredSummary | None:
    """Write the problem, method, key results and limitations, each point cited (one AI call)."""
    await require_text(session, paper_id, "summarized")
    await write_for_reader(prep, paper_id, SUMMARY, payload.level, payload.deeper)
    return summaries.read(paper_id)


async def require_text(session: AsyncSession, paper_id: str, verb: str) -> None:
    """Refuse a scan, which has no text for the AI to read. Releases the database connection."""
    await load_paper(session, paper_id)
    context = await load_context(session, paper_id)
    await session.commit()
    if not any(text.strip() for _, text in context.pages):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"this PDF has no text layer (it may be a scan), so it can't be {verb}",
        )


async def write_for_reader(
    prep: PaperPrep, paper_id: str, name: str, level: Level, deeper: bool
) -> None:
    """Write the Guide or summary now, or join a write of it that is under way."""
    try:
        await prep.write_extra(paper_id, name, level, deeper)
    except AIRefusedError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error


@router.get("/papers/{paper_id}/memory", response_model=MemoryOut)
async def get_memory(
    paper_id: str, session: SessionDep, memory: MemoryDep, prep: PrepDep
) -> MemoryOut:
    markdown = await _write_memory(session, memory, paper_id)
    return MemoryOut(
        markdown=markdown, notes=memory.notes(paper_id), reading_notes=prep.digest(paper_id)
    )


@router.put("/papers/{paper_id}/memory", response_model=MemoryOut)
async def update_memory(
    paper_id: str, payload: MemoryIn, session: SessionDep, memory: MemoryDep
) -> MemoryOut:
    markdown = await _write_memory(session, memory, paper_id, notes=payload.notes)
    return MemoryOut(markdown=markdown, notes=memory.notes(paper_id))


@router.get("/papers/{paper_id}/memory.md", response_class=PlainTextResponse)
async def download_memory(paper_id: str, session: SessionDep, memory: MemoryDep) -> Response:
    markdown = await _write_memory(session, memory, paper_id)
    return Response(
        markdown,
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="memory-{paper_id}.md"'},
    )


async def _turns(session: AsyncSession, paper_id: str) -> list[MemoryTurn]:
    rows = await session.scalars(
        select(ChatMessage)
        .where(ChatMessage.paper_id == paper_id)
        .order_by(ChatMessage.created_at, ChatMessage.role.desc())
    )
    return [
        MemoryTurn(
            role=m.role,
            kind=m.kind,
            content=m.content,
            label=(m.extra or {}).get("label"),
            page_number=(m.extra or {}).get("page_number"),
        )
        for m in rows
    ]


async def _write_memory(
    session: AsyncSession, memory: ChatMemory, paper_id: str, *, notes: str | None = None
) -> str:
    """Rewrite the paper's memory file from the chat, keeping (or replacing) the notes."""
    paper: Paper = await load_paper(session, paper_id)
    return memory.write(paper_id, paper.title, await _turns(session, paper_id), notes=notes)


async def _prompt_memory(
    session: AsyncSession, memory: ChatMemory, paper: PaperContext, limit: int
) -> str:
    """The memory file as the model reads it: the notes and the latest ``limit`` messages,
    all but the last few of them shortened."""
    turns = await _turns(session, paper.paper_id)
    recent = turns[-limit:]
    notes = memory.notes(paper.paper_id)
    if not recent and not notes:
        return ""
    return render(paper.title, notes, condensed(recent), omitted=len(turns) - len(recent))


def _default_label(target: Target) -> str:
    return {
        Target.SELECTION: "Selection",
        Target.PARAGRAPH: "Paragraph",
        Target.SNIP: "Snipped region",
        Target.PAPER: "Paper",
    }[target]


def _with_key_terms(explanation: str, key_terms: Sequence[KeyTerm]) -> str:
    if not key_terms:
        return explanation
    terms = "\n".join(
        f"- **{t.term}**: {' '.join(filter(None, (t.meaning, t.example)))}" for t in key_terms
    )
    return f"{explanation.rstrip()}\n\n**Key terms**\n\n{terms}"


def _decode_png(value: str) -> bytes:
    if value.startswith("data:"):
        value = value.split(",", 1)[-1]
    try:
        data = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError) as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "image is not base64") from error
    if not data.startswith(PNG_MAGIC):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "image must be a PNG")
    return data
