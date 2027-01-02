import os
import shutil
from pathlib import Path
from typing import BinaryIO
from uuid import uuid4


class PdfStorage:
    """Stores PDFs, and the reader's own pictures and files, on local disk. Swap for S3/R2 when
    the app is hosted."""

    def __init__(self, root: Path, per_person: int | None = None) -> None:
        """``per_person``: the bytes one person can store (app.services.storage_room)."""
        self._root = root
        self.per_person = per_person
        self._root.mkdir(parents=True, exist_ok=True)

    @property
    def root(self) -> Path:
        return self._root

    def save(self, data: bytes, kind: str = "pdf") -> str:
        key = f"{uuid4().hex}.{kind}"
        (self._root / key).write_bytes(data)
        return key

    def save_from(self, file: BinaryIO, kind: str) -> str:
        """Like ``save``, a part at a time, for files that may be large."""
        key = f"{uuid4().hex}.{kind}"
        file.seek(0)
        try:
            with (self._root / key).open("wb") as kept:
                shutil.copyfileobj(file, kept, 1024 * 1024)
        except OSError:
            self.delete(key)
            raise
        return key

    def copy(self, key: str) -> str:
        """The same file under a key of its own, so that either can be deleted. PDFs are never
        changed, so where the disk allows it they take up their space once."""
        other = f"{uuid4().hex}.pdf"
        try:
            os.link(self.path(key), self._root / other)
        except FileNotFoundError:
            raise
        except OSError:
            shutil.copyfile(self.path(key), self._root / other)
        return other

    def path(self, key: str) -> Path:
        resolved = (self._root / key).resolve()
        if resolved.parent != self._root.resolve():
            raise ValueError("invalid storage key")
        return resolved

    def holds(self, key: str, data: bytes) -> bool:
        """Whether the file stored under ``key`` is exactly ``data``."""
        path = self.path(key)
        return path.exists() and path.stat().st_size == len(data) and path.read_bytes() == data

    def delete(self, key: str) -> None:
        self.path(key).unlink(missing_ok=True)
