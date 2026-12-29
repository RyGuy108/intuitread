from collections.abc import AsyncIterator, Callable
from datetime import UTC, datetime
from typing import Any

from fastapi import Request
from sqlalchemy import DateTime, Dialect, event
from sqlalchemy.dialects.sqlite import DATETIME
from sqlalchemy.engine.interfaces import DBAPIConnection
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.db import access  # noqa: F401 - every query goes through it


class _Moment(DATETIME):
    """SQLite keeps no time zone. Times are written in UTC, and say so when they are read, as they
    do in PostgreSQL. Without it a browser takes them for its own time."""

    def bind_processor(self, dialect: Dialect) -> Callable[[Any], Any]:
        write = super().bind_processor(dialect)

        def process(value: datetime | None) -> Any:
            if value is not None and value.tzinfo is not None:
                value = value.astimezone(UTC)
            return write(value) if write else value

        return process

    def result_processor(self, dialect: Dialect, coltype: object) -> Callable[[Any], Any]:
        read = super().result_processor(dialect, coltype)

        def process(value: Any) -> datetime | None:
            moment: datetime | None = read(value) if read else value
            return moment and moment.replace(tzinfo=UTC)

        return process


def create_engine(database_url: str) -> AsyncEngine:
    engine = create_async_engine(database_url, pool_pre_ping=True)
    if engine.dialect.name == "sqlite":  # the desktop app and the tests
        # Set on this engine only.
        engine.dialect.colspecs = {**engine.dialect.colspecs, DateTime: _Moment}

        @event.listens_for(engine.sync_engine, "connect")
        def set_up(connection: DBAPIConnection, _: object) -> None:
            cursor = connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            # Reading goes on while something is saved, and one who saves waits for another.
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.execute("PRAGMA busy_timeout=30000")
            cursor.close()
            # SQLite's own only knows the letters a to z, so a search would miss "Élan" for "élan".
            connection.create_function("lower", 1, _lower, deterministic=True)

    return engine


def _lower(text: object) -> object:
    return text.lower() if isinstance(text, str) else text


def create_session_factory(engine: AsyncEngine) -> async_sessionmaker[AsyncSession]:
    return async_sessionmaker(engine, expire_on_commit=False)


async def get_session(request: Request) -> AsyncIterator[AsyncSession]:
    factory: async_sessionmaker[AsyncSession] = request.app.state.session_factory
    async with factory() as session:
        yield session
