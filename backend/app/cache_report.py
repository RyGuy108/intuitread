"""Says how much of what the AI reads comes from its cache, by feature, and what that saved. Free:
it only adds up the calls already recorded.

docker compose exec backend python -m app.cache_report
"""

import asyncio
from collections.abc import Iterable
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.pricing import Tokens, cost_usd
from app.core.config import get_settings
from app.db.models import AICall
from app.db.session import create_engine, create_session_factory

DAYS = 30


@dataclass(frozen=True)
class Row:
    task: str
    model: str
    calls: int
    tokens: Tokens


def report(rows: Iterable[Row]) -> str:
    """Prompts only: what the AI writes is never cached."""
    lines = [
        f"{'Feature':<14}{'Model':<20}{'Calls':>7}{'Read from cache':>17}"
        f"{'Prompts cost':>14}{'Without cache':>15}"
    ]
    spent = plain = 0.0
    for row in rows:
        sent = replace(row.tokens, output=0)
        total = sent.input + sent.cache_write_5m + sent.cache_write_1h + sent.cache_read
        # A price for long prompts goes by one prompt's size, and this is a sum of many. So the
        # price of an average call is taken, as often as there were calls.
        each = max(row.calls, 1)
        average = Tokens(
            input=round(sent.input / each),
            cache_write_5m=round(sent.cache_write_5m / each),
            cache_write_1h=round(sent.cache_write_1h / each),
            cache_read=round(sent.cache_read / each),
        )
        paid = cost_usd(row.model, average)
        uncached = cost_usd(row.model, Tokens(input=round(total / each)))
        if paid is None or uncached is None or not total:
            continue
        spent += paid * each
        plain += uncached * each
        lines.append(
            f"{row.task:<14}{row.model:<20}{row.calls:>7}{sent.cache_read / total:>17.0%}"
            f"{f'${paid * each:.2f}':>14}{f'${uncached * each:.2f}':>15}"
        )
    if len(lines) == 1:
        return "No AI calls in this time."
    lines.append(
        f"\nPrompts cost ${spent:.2f}. Without the cache they would have cost ${plain:.2f}."
    )
    return "\n".join(lines)


async def recorded(session: AsyncSession, since: datetime) -> list[Row]:
    # On the table and not the model, whose queries find only what the person signed in may see:
    # these are totals for whoever runs the app, and nobody is signed in here.
    calls = AICall.__table__.c
    kinds = (
        calls.input_tokens,
        calls.cache_write_5m_tokens,
        calls.cache_write_1h_tokens,
        calls.cache_read_tokens,
    )
    query = (
        select(calls.task, calls.model, func.count(), *(func.sum(kind) for kind in kinds))
        .where(calls.on_plan.is_(False), calls.created_at >= since)
        .group_by(calls.task, calls.model)
        .order_by(func.sum(calls.cost_usd).desc())
    )
    return [
        Row(task, model, count, Tokens(*map(int, tokens)))
        for task, model, count, *tokens in await session.execute(query)
    ]


async def main() -> None:
    engine = create_engine(get_settings().database_url)
    async with create_session_factory(engine)() as session:
        found = await recorded(session, datetime.now(UTC) - timedelta(days=DAYS))
    await engine.dispose()
    print(f"The last {DAYS} days\n\n{report(found)}")


if __name__ == "__main__":
    asyncio.run(main())
