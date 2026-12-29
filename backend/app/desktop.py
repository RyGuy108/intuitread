"""The server inside the desktop app.

The app starts it in the folder of the library, which holds everything there is:

    library.sqlite   the papers, notes and chats
    files/           the PDFs, and what the AI wrote about them
    backups/         copies of library.sqlite
    settings.txt     optional settings, as in .env.example

It tells the app how it is doing with a line of JSON on stdout, and stops when stdin is closed, so
that it never outlives the app.
"""

import json
import os
import shutil
import socket
import sqlite3
import sys
import threading
from datetime import datetime, timedelta
from hmac import compare_digest
from pathlib import Path

import uvicorn
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

DATABASE = Path("library.sqlite")
FILES = Path("files")
BACKUPS = Path("backups")
SETTINGS_FILE = Path("settings.txt")
SETTINGS = {
    "INTUITREAD_SETTINGS_FILE": str(SETTINGS_FILE),
    "DATABASE_URL": f"sqlite+aiosqlite:///{DATABASE}",
    "STORAGE_DIR": str(FILES),
    # One person uses it, on their own computer.
    "ACCOUNTS": "off",
    # The Docker version reaches a model on this computer by another name, which a library brought
    # over from there may still have.
    "LOCALHOST_ALIAS": "127.0.0.1",
}
KEPT_BACKUPS = 5
BACKUP_EVERY = timedelta(days=1)

TOKEN = "INTUITREAD_APP_TOKEN"
TOKEN_HEADER = b"x-intuitread-app"
# OpenAI's sign-in page sends the reader's browser here. It has a secret of its own.
OPEN_TO_ALL = {"/auth/callback"}


class LibraryError(Exception):
    """Why the library can't be opened, in words for the reader."""


def tell(event: str, **details: object) -> None:
    print(json.dumps({"event": event, **details}), flush=True)


def alembic_config() -> Config:
    config = Config()
    place = Path(__file__).resolve().parent.parent / "migrations"
    config.set_main_option("script_location", str(place).replace("%", "%%"))
    config.set_main_option("path_separator", "os")
    return config


def revision_of(database: Path) -> str | None:
    connection = sqlite3.connect(database)
    try:
        row = connection.execute("SELECT version_num FROM alembic_version").fetchone()
    except sqlite3.OperationalError:  # nothing in it yet
        return None
    finally:
        connection.close()
    return row[0] if row else None


def knows(revision: str) -> bool:
    known = ScriptDirectory.from_config(alembic_config()).walk_revisions()
    return any(script.revision == revision for script in known)


def _check(database: Path) -> None:
    connection = sqlite3.connect(database)
    try:
        sound = connection.execute("PRAGMA quick_check(1)").fetchone()[0] == "ok"
    except sqlite3.DatabaseError:
        sound = False
    finally:
        connection.close()
    if not sound:
        raise LibraryError(
            "The library file is damaged. Copies of it are in the folder “backups”, inside the "
            "library folder."
        )


def back_up(database: Path, label: str) -> Path:
    """A complete copy, also of what SQLite still keeps beside the file."""
    BACKUPS.mkdir(exist_ok=True)
    copy = BACKUPS / f"{datetime.now():%Y-%m-%d %H%M%S} {label}.sqlite"
    partial = copy.with_suffix(".tmp")
    source, target = sqlite3.connect(database), sqlite3.connect(partial)
    try:
        source.backup(target)
    finally:
        target.close()
        source.close()
    partial.replace(copy)
    for old in sorted(BACKUPS.glob("*.sqlite"))[:-KEPT_BACKUPS]:
        old.unlink(missing_ok=True)
    return copy


def _backup_is_due() -> bool:
    newest = max((f.stat().st_mtime for f in BACKUPS.glob("*.sqlite")), default=0.0)
    return datetime.now() - datetime.fromtimestamp(newest) > BACKUP_EVERY


def prepare_library() -> None:
    """Bring the library up to this version of the app, keeping a copy of how it was."""
    FILES.mkdir(exist_ok=True)
    if not DATABASE.exists():
        command.upgrade(alembic_config(), "head")
        return
    _check(DATABASE)
    revision = revision_of(DATABASE)
    if revision is not None and not knows(revision):
        raise LibraryError(
            "This library was last opened with a newer version of IntuitRead. Install the newest "
            "version to open it."
        )
    if revision == ScriptDirectory.from_config(alembic_config()).get_current_head():
        if _backup_is_due():
            back_up(DATABASE, "daily")
        return
    tell("updating")
    copy = back_up(DATABASE, "before update")
    try:
        command.upgrade(alembic_config(), "head")
    except Exception:
        for leftover in ("-wal", "-shm"):
            DATABASE.with_name(DATABASE.name + leftover).unlink(missing_ok=True)
        shutil.copyfile(copy, DATABASE)
        raise


class OnlyThisApp:
    """Turns away every request without the secret that the app made when it started, so that
    neither a website open in a browser nor another person on this computer reaches the library."""

    def __init__(self, app: ASGIApp, token: str) -> None:
        self._app = app
        self._token = token.encode()

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope["path"] not in OPEN_TO_ALL:
            given = dict(scope["headers"]).get(TOKEN_HEADER, b"")
            if not compare_digest(given, self._token):
                refusal = JSONResponse({"detail": "Open this in the IntuitRead app."}, 403)
                await refusal(scope, receive, send)
                return
        await self._app(scope, receive, send)


def serve(token: str) -> None:
    from app.main import app  # reads the settings, so not before they are there

    listener = socket.create_server(("127.0.0.1", 0))
    server = uvicorn.Server(
        uvicorn.Config(
            OnlyThisApp(app, token),
            log_config=None,
            access_log=False,
            timeout_graceful_shutdown=5,
        )
    )

    def stop_with_the_app() -> None:
        sys.stdin.buffer.read()
        server.should_exit = True

    threading.Thread(target=stop_with_the_app, daemon=True).start()
    # Connections wait in the queue of the socket until the server takes them.
    tell("ready", port=listener.getsockname()[1])
    server.run(sockets=[listener])


def main() -> int:
    os.environ.update(SETTINGS)
    try:
        prepare_library()
        serve(os.environ[TOKEN])
    except LibraryError as error:
        tell("failed", message=str(error))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
