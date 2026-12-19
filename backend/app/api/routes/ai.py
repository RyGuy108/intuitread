import base64
import binascii

from fastapi import APIRouter, HTTPException, Request, Response, status
from sqlalchemy import delete, select

from app.ai.base import (
    AIProviderError,
    AIRefusedError,
    ChatRequest,
    ChatTurn,
    ExplainRequest,
    PaperContext,
    Target,
)
from app.api.deps import ExplainerDep, SessionDep, load_paper
from app.api.schemas import (
    AIStatusOut,
    ChatIn,
    ChatMessageOut,
    CitationOut,
    ExplainIn,
    ExplainOut,
    KeyTermOut,
)
from app.core.config import Settings
from app.db.models import ChatMessage, PaperPage
from app.services.evidence_validator import validate_quotes

router = APIRouter(tags=["ai"])
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


@router.get("/ai/status", response_model=AIStatusOut)
async def ai_status(request: Request, explainer: ExplainerDep) -> AIStatusOut:
    settings: Settings = request.app.state.settings
    return AIStatusOut(
        provider=explainer.name,
        model=settings.anthropic_model if explainer.name == "anthropic" else None,
    )


async def _context(session: SessionDep, paper_id: str) -> PaperContext:
    paper = await load_paper(session, paper_id)
    rows = await session.execute(
        select(PaperPage.page_number, PaperPage.text)
        .where(PaperPage.paper_id == paper_id)
        .order_by(PaperPage.page_number)
    )
    pages = [(row.page_number, row.text) for row in rows]
    return PaperContext(paper.id, paper.title, list(paper.authors), pages)


@router.post("/papers/{paper_id}/explain", response_model=ExplainOut)
async def explain(
    paper_id: str, payload: ExplainIn, session: SessionDep, explainer: ExplainerDep
) -> ExplainOut:
    context = await _context(session, paper_id)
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
            ),
        )
    except AIRefusedError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    checked = validate_quotes(context.pages, draft.quotes)
    return ExplainOut(
        explanation=draft.explanation,
        key_terms=[KeyTermOut(term=t.term, meaning=t.meaning) for t in draft.key_terms],
        citations=[
            CitationOut(quote=c.quote, page_number=c.page_number) for c in checked.citations
        ],
        unverified_quotes=len(checked.rejected),
        provider=explainer.name,
        level=payload.level,
    )


@router.get("/papers/{paper_id}/chat", response_model=list[ChatMessageOut])
async def chat_history(paper_id: str, session: SessionDep) -> list[ChatMessage]:
    await load_paper(session, paper_id)
    query = (
        select(ChatMessage)
        .where(ChatMessage.paper_id == paper_id)
        .order_by(ChatMessage.created_at, ChatMessage.role.desc())
    )
    return list((await session.scalars(query)).all())


@router.post("/papers/{paper_id}/chat", response_model=list[ChatMessageOut])
async def chat(
    request: Request,
    paper_id: str,
    payload: ChatIn,
    session: SessionDep,
    explainer: ExplainerDep,
) -> list[ChatMessage]:
    settings: Settings = request.app.state.settings
    context = await _context(session, paper_id)
    previous = list(
        (
            await session.scalars(
                select(ChatMessage)
                .where(ChatMessage.paper_id == paper_id)
                .order_by(ChatMessage.created_at.desc(), ChatMessage.role)
                .limit(settings.chat_history_limit)
            )
        ).all()
    )
    history = [ChatTurn(m.role, m.content) for m in reversed(previous)]
    # The API needs the history to start with the reader and alternate turns.
    while history and history[0].role != "user":
        history.pop(0)
    try:
        draft = await explainer.chat(
            context,
            ChatRequest(
                question=payload.question,
                level=payload.level,
                history=history,
                focus_text=payload.focus_text,
            ),
        )
    except AIRefusedError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    checked = validate_quotes(context.pages, draft.quotes)
    question = ChatMessage(paper_id=paper_id, role="user", content=payload.question, citations=[])
    answer = ChatMessage(
        paper_id=paper_id,
        role="assistant",
        content=draft.answer,
        citations=[{"quote": c.quote, "page_number": c.page_number} for c in checked.citations],
    )
    session.add(question)
    await session.flush()
    session.add(answer)
    await session.commit()
    return [question, answer]


@router.delete("/papers/{paper_id}/chat", status_code=status.HTTP_204_NO_CONTENT)
async def clear_chat(paper_id: str, session: SessionDep) -> Response:
    await load_paper(session, paper_id)
    await session.execute(delete(ChatMessage).where(ChatMessage.paper_id == paper_id))
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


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
