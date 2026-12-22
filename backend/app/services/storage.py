from pathlib import Path
from uuid import uuid4


class PdfStorage:
    """Stores PDFs on local disk. Swap for S3/R2 when the app is hosted."""

    def __init__(self, root: Path) -> None:
        self._root = root
        self._root.mkdir(parents=True, exist_ok=True)

    def save(self, data: bytes) -> str:
        key = f"{uuid4().hex}.pdf"
        (self._root / key).write_bytes(data)
        return key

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
