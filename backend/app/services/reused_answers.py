"""Finds the saved answer to a question that was asked before, word for word (Saving.REUSE).

Only an answer to the very same request counts: the same words, reader level, scope, notes and AI
settings. A question that leans on what was said before it ("why is that?") means something else
each time, so it is never answered from memory.
"""

import hashlib
import json
import re
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import ChatMessage

# Under this name an answer's ``extra`` keeps what it was the answer to.
KEY = "asked"
FEWEST_WORDS = 4
# "This paper" points at the paper and "did they" at its authors, who stay the same. The rest point
# at the conversation.
_THE_PAPER = re.compile(r"\b(?:(?:this|that) (?:paper|study|article|work|preprint)|did they)\b")
_LEANS_ON_CONTEXT = re.compile(
    r"\b(?:it|its|that|this|these|those|they|them|their|he|she|again|previous|previously|above|"
    r"earlier|before|last|former|latter|you|your|said|instead|else|also|more|another|other|same|"
    r"continue|shorter|longer|simpler|rephrase|rewrite|summari[sz]e that)\b"
)


def _plain(question: str) -> str:
    return " ".join(re.sub(r"[^\w\s+*/=<>^.$\\-]", " ", question.lower()).split()).rstrip(" .")


def request_key(question: str, *settings: object) -> str | None:
    """What identifies a request. None when its answer must not be used again."""
    plain = _plain(question)
    if len(plain.split()) < FEWEST_WORDS:
        return None
    if _LEANS_ON_CONTEXT.search(_THE_PAPER.sub("the paper", plain)):
        return None
    return hashlib.sha256(json.dumps([plain, *map(str, settings)]).encode()).hexdigest()[:32]


async def saved_answer(
    session: AsyncSession, paper_id: str, kind: str, key: str | None
) -> ChatMessage | None:
    """The latest answer to that request, while it is still in the chat."""
    if key is None:
        return None
    answers = await session.scalars(
        select(ChatMessage)
        .where(
            ChatMessage.paper_id == paper_id,
            ChatMessage.role == "assistant",
            ChatMessage.kind == kind,
        )
        .order_by(ChatMessage.created_at.desc())
    )
    return next((m for m in answers if (m.extra or {}).get(KEY) == key), None)


def reused(answer: ChatMessage) -> dict[str, Any]:
    """The ``extra`` of an answer that is shown again."""
    extra = dict(answer.extra or {})
    return extra | {"reused_from": extra.get("reused_from") or answer.created_at.isoformat()}
