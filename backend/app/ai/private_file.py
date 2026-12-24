"""Saves settings that can hold an API key."""

from pathlib import Path


def write_private(path: Path, text: str) -> None:
    """Replace the file in one step. Only its owner can read it."""
    path.parent.mkdir(parents=True, exist_ok=True)
    partial = path.with_suffix(".tmp")
    partial.unlink(missing_ok=True)
    partial.touch(mode=0o600)
    partial.write_text(text, encoding="utf-8")
    partial.replace(path)
