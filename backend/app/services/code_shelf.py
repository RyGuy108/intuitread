"""Keeps the repositories that were read, and downloads those that were not yet."""

import asyncio
import gzip
import hashlib
import json
import re
import zlib
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from dataclasses import asdict
from pathlib import Path
from uuid import uuid4

from app.services.code_match import CodeIndex
from app.services.code_repo import (
    Codebase,
    CodeFile,
    CodeUnavailableError,
    archive_address,
    read_archive,
)
from app.services.pdf_fetcher import PdfDownloadError

MAX_ARCHIVE_BYTES = 80_000_000
AT_ONCE = 2
# Repositories kept on disk. Past this, those read longest ago go; they can be read again.
MAX_KEPT = 400
# Letters of code kept in memory, for one search after another in the same repositories.
MAX_AT_HAND = 30_000_000


class CodeShelf:
    """The repositories that were read, one file each. They are public, so one copy does for
    everyone; who may see which is decided by the papers that link to them."""

    def __init__(self, root: Path, download: Callable[[str, int], Awaitable[bytes]]) -> None:
        self._root = root
        self._download = download
        self._turn = asyncio.Semaphore(AT_ONCE)
        self._reading: dict[str, asyncio.Task[CodeIndex]] = {}
        # Those used last, with when their file was written.
        self._at_hand: OrderedDict[Path, tuple[int, CodeIndex]] = OrderedDict()

    def _path(self, url: str) -> Path:
        return self._root / f"{hashlib.sha256(url.lower().encode()).hexdigest()}.json.gz"

    async def get(self, url: str) -> CodeIndex | None:
        """The copy on the shelf, or None for a repository that was not read yet."""
        path = self._path(url)
        try:
            changed = path.stat().st_mtime_ns
        except FileNotFoundError:
            return None
        held = self._at_hand.get(path)
        if held and held[0] == changed:
            self._at_hand.move_to_end(path)
            return held[1]
        codebase = await asyncio.to_thread(_load, path)
        return self._hold(path, changed, codebase) if codebase else None

    def _hold(self, path: Path, changed: int, codebase: Codebase) -> CodeIndex:
        index = CodeIndex(codebase)
        self._at_hand[path] = (changed, index)
        self._at_hand.move_to_end(path)
        while len(self._at_hand) > 1 and self._size() > MAX_AT_HAND:
            self._at_hand.popitem(last=False)
        return index

    def _size(self) -> int:
        return sum(index.codebase.size for _, index in self._at_hand.values())

    async def read(self, url: str) -> CodeIndex:
        """Download the repository as it is now. Two who ask at once share one download."""
        key = url.lower()
        task = self._reading.get(key)
        if task is None:
            task = asyncio.create_task(self._read(url))
            self._reading[key] = task
            task.add_done_callback(lambda _: self._reading.pop(key, None))
        return await asyncio.shield(task)

    async def _read(self, url: str) -> CodeIndex:
        address = archive_address(url)
        if address is None:
            raise CodeUnavailableError("Only repositories on GitHub and GitLab can be read.")
        async with self._turn:
            try:
                data = await self._download(address, MAX_ARCHIVE_BYTES)
            except PdfDownloadError as error:
                raise CodeUnavailableError(_why(str(error))) from error
            codebase = await asyncio.to_thread(read_archive, url, data)
            if not codebase.files:
                raise CodeUnavailableError("There is no code in this repository.")
            await asyncio.to_thread(_save, self._path(url), codebase)
            await asyncio.to_thread(self._make_room)
        return self._hold(self._path(url), self._path(url).stat().st_mtime_ns, codebase)

    def _make_room(self) -> None:
        kept = sorted(self._root.glob("*.json.gz"), key=lambda path: path.stat().st_mtime_ns)
        for path in kept[:-MAX_KEPT]:
            path.unlink(missing_ok=True)


def _why(reason: str) -> str:
    if re.search(r"HTTP 40[134]|HTTP 451", reason):
        return "This repository is private, was moved or no longer exists."
    if "larger" in reason:
        return "This repository is too large to read here."
    if "HTTP 429" in reason:
        return "The site is asking for a pause. Try again in a few minutes."
    return "The repository could not be downloaded. Try again in a moment."


def _save(path: Path, codebase: Codebase) -> None:
    # Written beside it and then moved, so that nobody ever reads half a file.
    part = path.with_name(f"{uuid4().hex}.part")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)  # it may have been cleared
        part.write_bytes(gzip.compress(json.dumps(asdict(codebase)).encode(), 5))
        part.replace(path)
    finally:
        part.unlink(missing_ok=True)


def _load(path: Path) -> Codebase | None:
    try:
        saved = json.loads(gzip.decompress(path.read_bytes()))
        files = [CodeFile(**file) for file in saved.pop("files")]
        return Codebase(**saved, files=files)
    except (OSError, EOFError, ValueError, TypeError, KeyError, zlib.error):
        return None  # damaged, or saved by another version: it is read again
