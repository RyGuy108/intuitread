"""The reader's Obsidian vault: a folder of Markdown files on their computer.

New notes go in the folder "IntuitRead" there. The reader may move and rename them, as Obsidian
does not mind: a note is found again by the id in its front matter. Nothing else in the vault is
written to.
"""

import json
import os
import re
import shutil
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path, PurePath, PurePosixPath
from uuid import uuid4

from app.services.markdown_export import NoteItem
from app.services.note_patch import new_note, patch_note, stands_in

FOLDER = "IntuitRead"
_ID = re.compile(r"^intuitread_id:[ \t]*[\"']?([0-9a-f]{32})\b", re.MULTILINE)
# The front matter of a paper with thousands of authors is long.
_HEAD_BYTES = 200_000


class VaultError(Exception):
    """In words for the reader."""


class NoteBusyError(Exception):
    """The reader is writing in the note right now."""


@dataclass(frozen=True)
class FoundVault:
    name: str
    path: str


def is_vault(path: Path) -> bool:
    try:
        return (path / ".obsidian").is_dir()
    except OSError:
        return False


def vaults_here(home: Path | None = None) -> list[FoundVault]:
    """The vaults that Obsidian on this computer knows, the last opened first."""
    found: dict[str, float] = {}
    for settings in _obsidian_settings(home or Path.home()):
        try:
            vaults = json.loads(settings.read_text(encoding="utf-8"))["vaults"]
            for vault in vaults.values():
                path = str(vault["path"])
                found[path] = max(found.get(path, 0.0), float(vault.get("ts") or 0))
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            continue
    paths = sorted(found, key=lambda path: -found[path])
    return [FoundVault(PurePath(path).name, path) for path in paths if is_vault(Path(path))]


def _obsidian_settings(home: Path) -> list[Path]:
    if sys.platform == "darwin":
        folders = [home / "Library/Application Support/obsidian"]
    elif sys.platform == "win32":
        folders = [Path(os.environ.get("APPDATA", home / "AppData/Roaming")) / "obsidian"]
    else:
        folders = [
            home / ".config/obsidian",
            home / ".var/app/md.obsidian.Obsidian/config/obsidian",
            home / "snap/obsidian/current/.config/obsidian",
        ]
    return [folder / "obsidian.json" for folder in folders]


@dataclass(frozen=True)
class Written:
    place: str
    items: dict[str, str]
    left: int
    gone: bool = False


class Vault:
    def __init__(self, root: Path) -> None:
        self._root = root
        self._by_id: dict[str, str] | None = None

    def check(self) -> None:
        """A drive that is not connected must not look like a vault whose notes were deleted."""
        if not is_vault(self._root):
            raise VaultError(
                f"The vault “{self._root.name}” isn’t where it was. If you moved it, connect it "
                "again. If it is on a drive, connect the drive."
            )

    def choose_place(self, folder: PurePosixPath, name: str, paper_id: str, used: set[str]) -> str:
        """Where the note of a paper goes, or already is. ``used`` has the names of the others, as
        links in Obsidian go by name."""
        if there := self._find(paper_id):
            return there
        for stem in (name, f"{name} ({paper_id[:6]})", f"{name} ({paper_id})"):
            place = FOLDER / folder / f"{stem}.md"
            if stem.casefold() not in used and not (self._root / place).exists():
                break
        return str(place)

    def write(
        self,
        place: str,
        paper_id: str,
        known: dict[str, str],
        items: Sequence[NoteItem],
        *,
        new: bool,
    ) -> Written:
        path = self._root / place
        if not path.is_file():
            if moved := self._find(paper_id):
                place, path = moved, self._root / moved
            elif new:
                note = new_note(items)
                self._create(path, note.text)
                return Written(place, note.known, 0)
            else:
                return Written(place, known, 0, gone=True)
        before = path.stat()
        try:
            text = path.read_bytes().decode("utf-8")
        except UnicodeDecodeError as error:
            raise VaultError(f"“{path.name}” in your vault can’t be read as text.") from error
        # One from an exported .zip, or from before the library was brought over.
        patched = patch_note(text, known or stands_in(text, items), items)
        if patched.text != text:
            self._replace(path, patched.text, before)
        return Written(place, patched.known, patched.left)

    def _create(self, path: Path, text: str) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("x", encoding="utf-8", newline="") as file:
            file.write(text)

    def _replace(self, path: Path, text: str, before: os.stat_result) -> None:
        """In one step, so that the note is never half written, and not if it was saved since it
        was read."""
        partial = path.with_name(f".intuitread-{uuid4().hex}.tmp")
        try:
            partial.write_text(text, encoding="utf-8", newline="")
            shutil.copymode(path, partial)
            now = path.stat()
            if (now.st_mtime_ns, now.st_size) != (before.st_mtime_ns, before.st_size):
                raise NoteBusyError
            partial.replace(path)
        finally:
            partial.unlink(missing_ok=True)

    def _find(self, paper_id: str) -> str | None:
        """Looks through the vault once, and only when it has to."""
        if self._by_id is None:
            self._by_id = {}
            for folder, inside, files in os.walk(self._root):
                # Obsidian's own folders, its trash among them.
                inside[:] = [name for name in inside if not name.startswith(".")]
                for name in files:
                    path = Path(folder, name)
                    if name.endswith(".md") and (found := _paper_in(path)):
                        self._by_id.setdefault(found, path.relative_to(self._root).as_posix())
        return self._by_id.get(paper_id)


def _paper_in(path: Path) -> str | None:
    try:
        with path.open("rb") as file:
            if file.read(3) != b"---":
                return None
            head = file.read(_HEAD_BYTES).decode("utf-8", errors="ignore").replace("\r\n", "\n")
    except OSError:
        return None
    found = _ID.search(head.partition("\n---")[0])
    return found.group(1) if found else None
