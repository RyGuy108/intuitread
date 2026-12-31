"""Keeps what each AI call cost, so the reader can see what a paper really costs."""

import logging
from datetime import UTC, datetime

from sqlalchemy import Table, func, select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.ai.base import AIUse
from app.ai.pricing import cost_usd
from app.api.schemas import LibraryCostOut, PaperCostOut, TaskCostOut
from app.core.config import Settings
from app.db.models import AICall
from app.services.free_limits import add_free_use
from app.services.plans import CREDIT_USD, TEAM_KEY, by_plan, in_credits, settle

logger = logging.getLogger(__name__)


class CostLog:
    def __init__(
        self, sessions: async_sessionmaker[AsyncSession], settings: Settings | None = None
    ) -> None:
        self._sessions = sessions
        # Only a hosted copy has plans, and so credits to take from.
        self._limited = settings is not None and settings.in_production

    def _counts(self, use: AIUse) -> bool:
        """Whether it is taken from a plan."""
        return self._limited and not (use.key_id or "").startswith(TEAM_KEY)

    async def record(self, use: AIUse) -> None:
        """Save one call. Never fails the answer it belongs to."""
        try:
            try:
                await self._save(use, use.paper_id)
            except IntegrityError:  # the paper was deleted while the call ran
                try:
                    await self._save(use, None)
                except IntegrityError:  # and so was the account
                    await self._count_only(use)
        except SQLAlchemyError:
            logger.warning("ai_costs.not_saved", extra={"task": use.task.value}, exc_info=True)

    async def _count_only(self, use: AIUse) -> None:
        cost = 0.0 if use.on_plan else cost_usd(use.model, use.tokens, batch=use.batch)
        if self._counts(use) and cost:
            async with self._sessions() as session:
                await add_free_use(session, cost)
                await session.commit()

    async def _save(self, use: AIUse, paper_id: str | None) -> None:
        tokens = use.tokens
        cost = 0.0 if use.on_plan else cost_usd(use.model, tokens, batch=use.batch)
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
                    cost_usd=cost,
                    on_plan=use.on_plan,
                    key_id=use.key_id,
                )
            )
            if self._counts(use) and cost:
                await session.flush()
                await settle(session, cost)
            await session.commit()


async def spent_by_key(session: AsyncSession) -> dict[str, float]:
    """What each key paid this month (in UTC), in dollars, whoever asked."""
    # The table itself, as a key's use is more than the viewer's own (app.db.access).
    calls: Table = AICall.__table__  # type: ignore[assignment]
    start = datetime.now(UTC).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    rows = await session.execute(
        select(calls.c.key_id, func.sum(calls.c.cost_usd))
        .where(calls.c.key_id.is_not(None), calls.c.created_at >= start)
        .group_by(calls.c.key_id)
    )
    return {key_id: spent or 0.0 for key_id, spent in rows}


async def paper_cost(
    session: AsyncSession, paper_id: str, *, in_dollars: bool = True
) -> PaperCostOut:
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
        .where(AICall.paper_id == paper_id, by_plan())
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
                credits=in_credits(cost) if priced else None,
                on_plan=on_plan,
            )
        )
    papers, spent = (
        await session.execute(
            select(func.count(AICall.paper_id.distinct()), total).where(
                # A paper read on a plan would pull the average down.
                AICall.paper_id.is_not(None),
                AICall.on_plan.is_(False),
                by_plan(),
            )
        )
    ).one()
    return PaperCostOut(
        credits=round(sum(task.credits or 0.0 for task in tasks), 2),
        calls=sum(task.calls for task in tasks),
        unpriced_calls=unpriced,
        tasks=tasks,
        library=LibraryCostOut(papers=papers, credits=in_credits(spent)),
        usd_per_credit=CREDIT_USD if in_dollars else None,
    )
