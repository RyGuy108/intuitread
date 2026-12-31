"""Keeps what the assistant deletes for a while, so that Undo can bring back all of it: the paper
with its PDF, highlights, notes, chat and everything the AI wrote about it."""

import asyncio
import json
import logging
import shutil
import time
from collections.abc import Iterator, Sequence
from datetime import datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from sqlalchemy import Column, Table, delete, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.viewer import LOCAL_USER_ID
from app.db.base import Base
from app.db.models import Folder, Paper, ReadingMap, WebLink

logger = logging.getLogger(__name__)

KEPT_DAYS = 30
ROWS = "rows.json"
OWNER = "owner"

Item = Paper | WebLink | ReadingMap | Folder


def _pointing_at(table: Table) -> list[tuple[Table, Column[Any], bool]]:
    """The columns of other tables that name a row of this one, and whether their rows go with it
    when it is deleted. Read from the schema, so a table added later is not forgotten."""
    return [
        (other, key.parent, key.ondelete == "CASCADE")
        for other in Base.metadata.sorted_tables
        for key in other.foreign_keys
        if key.column.table is table and other is not table
    ]


def _plain(value: Any) -> Any:
    return value.isoformat() if isinstance(value, datetime) else value


def _values(table: Table, row: dict[str, Any]) -> dict[str, Any]:
    """A saved row as the database takes it. Columns removed since are left out."""
    return {
        name: datetime.fromisoformat(value)
        if value is not None and table.c[name].type.python_type is datetime
        else value
        for name, value in row.items()
        if name in table.c
    }


def pdfs_kept(storage_dir: Path, user_id: str) -> Iterator[Path]:
    """The PDFs still kept of papers this person had the assistant delete."""
    for owner in (storage_dir / "deleted").glob(f"*/{OWNER}"):
        try:
            theirs = owner.read_text(encoding="utf-8") == user_id
        except FileNotFoundError:  # its 30 days ended just now
            continue
        if theirs:
            yield from (owner.parent / "files").glob("*.pdf")


class DeletedItems:
    def __init__(self, storage_dir: Path) -> None:
        self._files = storage_dir
        self._root = storage_dir / "deleted"

    async def keep(self, session: AsyncSession, item: Item) -> str:
        """Copy an item that is about to be deleted. Returns what ``restore`` finds it by."""
        table = Base.metadata.tables[item.__tablename__]

        async def read(source: Table, column: Column[Any]) -> list[dict[str, Any]]:
            found = await session.execute(select(source).where(column == item.id))
            return [{k: _plain(v) for k, v in row.items()} for row in found.mappings()]

        saved: dict[str, Any] = {
            "table": table.name,
            "row": (await read(table, table.c.id))[0],
            "with_it": {},
            "linked": {},
        }
        for other, column, goes in _pointing_at(table):
            if goes:
                saved["with_it"][other.name] = [column.name, await read(other, column)]
            else:
                ids = await session.scalars(select(other.c.id).where(column == item.id))
                saved["linked"][other.name] = [column.name, list(ids)]
        key = uuid4().hex
        pdf = item.pdf_key if isinstance(item, Paper) else None
        await asyncio.to_thread(self._copy_in, key, saved, item.id, pdf)
        return key

    def _copy_in(self, key: str, saved: dict[str, Any], item_id: str, pdf: str | None) -> None:
        self._clear_out()
        place = self._root / key
        place.mkdir(parents=True)
        # Everything written about a paper is in a file named after it, one folder down.
        files = [p for p in self._files.glob(f"*/{item_id}.*") if p.is_file()]
        if pdf and (self._files / pdf).is_file():
            files.append(self._files / pdf)
        for file in files:
            copy = place / "files" / file.relative_to(self._files)
            copy.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(file, copy)
        (place / ROWS).write_text(json.dumps(saved), encoding="utf-8")
        (place / OWNER).write_text(saved["row"].get("user_id") or "", encoding="utf-8")

    async def clear_out_daily(self) -> None:
        """Runs as long as the app does, so that the 30 days end even when nothing is deleted."""
        while True:
            try:
                await asyncio.to_thread(self._clear_out)
            except OSError:
                logger.warning("deleted_items.not_cleared_out", exc_info=True)
            await asyncio.sleep(24 * 3600)

    def _clear_out(self) -> None:
        oldest = time.time() - KEPT_DAYS * 24 * 3600
        for place in self._root.glob("*"):
            if place.stat().st_mtime < oldest:
                shutil.rmtree(place, ignore_errors=True)

    async def forget(self, user_id: str) -> None:
        """Really delete what someone deleted: their account is gone."""

        def clear() -> None:
            for rows in self._root.glob(f"*/{ROWS}"):
                if json.loads(rows.read_text(encoding="utf-8"))["row"].get("user_id") == user_id:
                    shutil.rmtree(rows.parent, ignore_errors=True)

        await asyncio.to_thread(clear)

    async def restore(self, session: AsyncSession, key: str) -> bool:
        """Put an item back as it was. False when it is no longer kept."""
        place = self._root / key
        try:
            saved = json.loads(await asyncio.to_thread((place / ROWS).read_text, encoding="utf-8"))
        except FileNotFoundError:
            return False
        table = Base.metadata.tables[saved["table"]]
        row = _values(table, saved["row"])
        # Kept from before there were accounts, when everything was one person's.
        row.setdefault("user_id", LOCAL_USER_ID)
        if await session.scalar(select(table.c.id).where(table.c.id == row["id"])):
            return True
        for foreign in table.foreign_keys:
            # The folder it was in may be gone.
            name, target = foreign.parent.name, foreign.column
            if row.get(name) and not await session.scalar(
                select(target).where(target == row[name])
            ):
                row[name] = None
        await asyncio.to_thread(self._copy_back, place / "files")
        await session.execute(insert(table).values(row))
        for name, (column, rows) in saved["with_it"].items():
            other = Base.metadata.tables[name]
            await session.execute(delete(other).where(other.c[column] == row["id"]))
            await _insert_all(session, other, rows)
        for name, (column, ids) in saved["linked"].items():
            other = Base.metadata.tables[name]
            await session.execute(
                update(other).where(other.c.id.in_(ids)).values({column: row["id"]})
            )
        return True

    def _copy_back(self, files: Path) -> None:
        if files.is_dir():
            shutil.copytree(files, self._files, dirs_exist_ok=True)


async def _insert_all(session: AsyncSession, table: Table, rows: Sequence[dict[str, Any]]) -> None:
    if rows:
        before = {"user_id": LOCAL_USER_ID} if "user_id" in table.c else {}
        await session.execute(insert(table), [before | _values(table, row) for row in rows])
