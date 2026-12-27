"""Keeps what each AI call cost, so the reader can see what a paper really costs."""

import logging

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.ai.base import AIUse
from app.ai.pricing import cost_usd
from app.api.schemas import LibraryCostOut, PaperCostOut, TaskCostOut
from app.db.models import AICall

logger = logging.getLogger(__name__)


class CostLog:
    def __init__(self, sessions: async_sessionmaker[AsyncSession]) -> None:
        self._sessions = sessions

    async def record(self, use: AIUse) -> None:
        """Save one call. Never fails the answer it belongs to."""
        try:
            try:
                await self._save(use, use.paper_id)
            except IntegrityError:  # the paper was deleted while the call ran
                await self._save(use, None)
        except SQLAlchemyError:
            logger.warning("ai_costs.not_saved", extra={"task": use.task.value}, exc_info=True)

    async def _save(self, use: AIUse, paper_id: str | None) -> None:
        tokens = use.tokens
        async with self._sessions() as session:
            session.add(
                AICall(
                    paper_id=paper_id,
                    task=use.task.value,
                    model=use.model,
                    input_tokens=tokens.input,
                    cache_write_5m_tokens=tokens.cache_write_5m,
                    cache_write_1h_tokens=tokens.cache_write_1h,
                    cache_read_tokens=tokens.cache_read,
                    output_tokens=tokens.output,
                    cost_usd=0.0 if use.on_plan else cost_usd(use.model, tokens, batch=use.batch),
                    on_plan=use.on_plan,
                )
            )
            await session.commit()


async def paper_cost(session: AsyncSession, paper_id: str) -> PaperCostOut:
    """What the AI calls on a paper cost, by task, beside the average over all papers."""
    total = func.coalesce(func.sum(AICall.cost_usd), 0.0)
    rows = await session.execute(
        select(
            AICall.task,
            AICall.model,
            AICall.on_plan,
            func.count(),
            func.count(AICall.cost_usd),
            total,
        )
        .where(AICall.paper_id == paper_id)
        .group_by(AICall.task, AICall.model, AICall.on_plan)
        .order_by(total.desc(), AICall.task, AICall.model)
    )
    tasks: list[TaskCostOut] = []
    unpriced = 0
    for task, model, on_plan, calls, priced, cost in rows:
        unpriced += calls - priced
        tasks.append(
            TaskCostOut(
                task=task,
                model=model,
                calls=calls,
                cost_usd=cost if priced else None,
                on_plan=on_plan,
            )
        )
    papers, spent = (
        await session.execute(
            select(func.count(AICall.paper_id.distinct()), total).where(
                # A paper read on a plan would pull the average down.
                AICall.paper_id.is_not(None),
                AICall.on_plan.is_(False),
            )
        )
    ).one()
    return PaperCostOut(
        cost_usd=sum(task.cost_usd or 0.0 for task in tasks),
        calls=sum(task.calls for task in tasks),
        unpriced_calls=unpriced,
        tasks=tasks,
        library=LibraryCostOut(papers=papers, cost_usd=spent),
    )
