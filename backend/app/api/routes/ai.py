import base64
import binascii
from collections.abc import Sequence
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request, Response, status
from fastapi.responses import PlainTextResponse
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.base import (
    AIProviderError,
    AIRefusedError,
    ChatRequest,
    CiteRequest,
    ExplainRequest,
    PaperContext,
    SummaryRequest,
    Target,
)
from app.api.deps import (
    ExplainerDep,
    MemoryDep,
    PrepDep,
    SessionDep,
    SummaryDep,
    load_paper,
)
from app.api.schemas import (
    AIStatusOut,
    ChatIn,
    ChatMessageOut,
    CitationOut,
    CiteIn,
    ExplainIn,
    ExplainOut,
    KeyTermOut,
    MemoryIn,
    MemoryOut,
    PrepOut,
    SummaryIn,
)
from app.core.config import Settings
from app.db.models import ChatMessage, Paper
from app.services.chat_memory import ChatMemory, MemoryTurn, render
from app.services.evidence_validator import is_cut_short, validate_quotes
from app.services.paper_prep import PaperPrep, PrepStatus, load_context
from app.services.structured_summary import StructuredSummary, cite_points, recite

router = APIRouter(tags=["ai"])
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


@router.get("/ai/status", response_model=AIStatusOut)
async def ai_status(request: Request, explainer: ExplainerDep) -> AIStatusOut:
    settings: Settings = request.app.state.settings
    return AIStatusOut(
        provider=explainer.name,
        model=settings.anthropic_model if explainer.name == "anthropic" else None,
    )


async def _context(session: SessionDep, prep: PaperPrep, paper_id: str) -> PaperContext:
    await load_paper(session, paper_id)
    # Start the background read if it never ran (a paper added before it existed, or a restart).
    prep.start(paper_id)
    return await load_context(session, paper_id, prep.digest(paper_id))


def _prep_out(found: PrepStatus) -> PrepOut:
    return PrepOut(
        state=found.state.value,
        stages_done=found.stages_done,
        stages_total=found.stages_total,
        stage=found.stage.value if found.stage else None,
        error=found.error,
    )


@router.get("/papers/{paper_id}/prep", response_model=PrepOut)
async def prep_status(paper_id: str, session: SessionDep, prep: PrepDep) -> PrepOut:
    """How far IntuitRead has read the paper ahead of questions. Starts reading if needed."""
    await load_paper(session, paper_id)
    return _prep_out(prep.start(paper_id))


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
    try:
        draft = await explainer.explain(
            context,
            ExplainRequest(
                target=payload.target,
                level=payload.level,
                page_number=payload.page_number,
                text=payload.text,
                image_png=image,
                memory=await _prompt_memory(session, memory, context, settings.chat_history_limit),
                question=payload.question,
            ),
        )
    except AIRefusedError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    checked = validate_quotes(context.pages, draft.quotes)
    key_terms = [KeyTermOut(term=t.term, meaning=t.meaning) for t in draft.key_terms]
    citations = [CitationOut.model_validate(c.as_dict()) for c in checked.citations]
    saved: list[ChatMessage] = []
    if payload.save_to_chat:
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
                "image": image is not None,
                "question": payload.question,
                "level": payload.level.value,
            },
        )
        answer = ChatMessage(
            paper_id=paper_id,
            role="assistant",
            kind="explain",
            content=_with_key_terms(draft.explanation, key_terms),
            citations=[c.as_dict() for c in checked.citations],
            extra={"unverified_quotes": len(checked.rejected), "level": payload.level.value},
        )
        session.add(question)
        await session.flush()
        session.add(answer)
        await session.commit()
        saved = [question, answer]
        await _write_memory(session, memory, paper_id)
    return ExplainOut(
        explanation=draft.explanation,
        key_terms=key_terms,
        citations=citations,
        unverified_quotes=len(checked.rejected),
        provider=explainer.name,
        level=payload.level,
        messages=[ChatMessageOut.model_validate(m) for m in saved],
    )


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
    settings: Settings = request.app.state.settings
    context = await _context(session, prep, paper_id)
    remembered = await _prompt_memory(session, memory, context, settings.chat_history_limit)
    try:
        draft = await explainer.chat(
            context,
            ChatRequest(
                question=payload.question,
                level=payload.level,
                focus_text=payload.focus_text,
                memory=remembered,
                outside=payload.outside,
                attachments=[(a.name, a.text) for a in payload.attachments],
            ),
        )
    except AIRefusedError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    checked = validate_quotes(context.pages, draft.quotes)
    extra: dict[str, object] = {"outside": True} if payload.outside else {}
    if payload.focus_text:
        extra["focus"] = payload.focus_text[:2000]
    if payload.attachments:
        extra["attachments"] = [a.name for a in payload.attachments]
    question = ChatMessage(
        paper_id=paper_id, role="user", content=payload.question, citations=[], extra=extra
    )
    answer = ChatMessage(
        paper_id=paper_id,
        role="assistant",
        content=draft.answer,
        citations=[c.as_dict() for c in checked.citations],
    )
    session.add(question)
    await session.flush()
    session.add(answer)
    await session.commit()
    await _write_memory(session, memory, paper_id)
    return [question, answer]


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


NOTHING_FOUND = "Nothing in this paper answers this."


@router.post("/papers/{paper_id}/cite", response_model=list[ChatMessageOut])
async def cite(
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
    context = await _context(session, prep, paper_id)
    if not any(text.strip() for _, text in context.pages):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "this PDF has no text layer (it may be a scan), so it can't be searched",
        )
    try:
        draft = await explainer.cite(context, CiteRequest(question=payload.question))
    except AIRefusedError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    checked = validate_quotes(context.pages, draft.quotes)
    citations = [c.as_dict() for c in checked.citations]
    # The memory file keeps the sentences themselves, so a follow-up question can use them.
    content = (
        "\n".join(f'- "{c.quote}" ({c.pages})' for c in checked.citations)
        if citations
        else NOTHING_FOUND
    )
    question = ChatMessage(
        paper_id=paper_id, role="user", kind="cite", content=payload.question, citations=[]
    )
    answer = ChatMessage(
        paper_id=paper_id,
        role="assistant",
        kind="cite",
        content=content,
        citations=citations,
        extra={"found": bool(citations), "unverified_quotes": len(checked.rejected)},
    )
    session.add(question)
    await session.flush()
    session.add(answer)
    await session.commit()
    await _write_memory(session, memory, paper_id)
    return [question, answer]


@router.get("/papers/{paper_id}/structured-summary", response_model=StructuredSummary | None)
async def get_structured_summary(
    paper_id: str, session: SessionDep, summaries: SummaryDep
) -> StructuredSummary | None:
    """The saved structured summary, or null before it is first written."""
    await load_paper(session, paper_id)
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
    explainer: ExplainerDep,
    summaries: SummaryDep,
    prep: PrepDep,
) -> StructuredSummary:
    """Write the problem, method, key results and limitations, each point cited (one AI call)."""
    context = await _context(session, prep, paper_id)
    if not any(text.strip() for _, text in context.pages):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "this PDF has no text layer (it may be a scan), so it can't be summarized",
        )
    try:
        draft = await explainer.structured_summary(context, SummaryRequest(level=payload.level))
    except AIRefusedError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    summary = cite_points(list(context.pages), draft.points, payload.level)
    summaries.write(paper_id, summary)
    return summary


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
    """The memory file as the model reads it: the notes and the latest ``limit`` messages."""
    turns = await _turns(session, paper.paper_id)
    recent = turns[-limit:]
    notes = memory.notes(paper.paper_id)
    if not recent and not notes:
        return ""
    return render(paper.title, notes, recent, omitted=len(turns) - len(recent))


def _default_label(target: Target) -> str:
    return {
        Target.SELECTION: "Selection",
        Target.PARAGRAPH: "Paragraph",
        Target.SNIP: "Snipped region",
        Target.PAPER: "Paper",
    }[target]


def _with_key_terms(explanation: str, key_terms: list[KeyTermOut]) -> str:
    if not key_terms:
        return explanation
    terms = "\n".join(f"- **{t.term}**: {t.meaning}" for t in key_terms)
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
