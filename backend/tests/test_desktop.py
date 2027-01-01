"""The server inside the desktop app: its library on disk, and who may talk to it."""

import json
import os
import sqlite3
import subprocess
import sys
import urllib.error
import urllib.request
from collections.abc import Iterator
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest
from alembic import command

from app import desktop
from app.core.config import get_settings
from app.desktop import BACKUPS, DATABASE, LibraryError, alembic_config, prepare_library

BACKEND = Path(__file__).parent.parent


@pytest.fixture
def library(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    monkeypatch.chdir(tmp_path)
    for name, value in desktop.SETTINGS.items():
        monkeypatch.setenv(name, value)
    get_settings.cache_clear()
    yield tmp_path
    get_settings.cache_clear()


def tables(database: Path) -> set[str]:
    connection = sqlite3.connect(database)
    found = {row[0] for row in connection.execute("SELECT name FROM sqlite_master")}
    connection.close()
    return found


def test_the_migrations_make_what_the_models_say(library: Path) -> None:
    """They have to work on SQLite too: use op.batch_alter_table to change a table."""
    prepare_library()
    command.check(alembic_config())


def test_an_older_library_is_updated_and_a_copy_kept(
    library: Path, capfd: pytest.CaptureFixture[str]
) -> None:
    command.upgrade(alembic_config(), "20261224_05")
    prepare_library()
    assert "users" in tables(DATABASE)
    (copy,) = BACKUPS.iterdir()
    assert "before update" in copy.name
    assert "users" not in tables(copy)
    assert '{"event": "updating"}' in capfd.readouterr().out


def test_members_of_a_team_get_a_workspace_for_it(library: Path) -> None:
    command.upgrade(alembic_config(), "20270101_01")
    with closing(sqlite3.connect(DATABASE)) as database, database:
        database.execute(
            "INSERT INTO teams (id, name, created_at) VALUES ('t', 'Lab', '2027-01-01')"
        )
        (person,) = database.execute("SELECT id FROM users").fetchone()
        database.execute(
            "INSERT INTO team_members (team_id, user_id, role, joined_at)"
            " VALUES ('t', ?, 'owner', '2027-01-01')",
            (person,),
        )
    prepare_library()
    with closing(sqlite3.connect(DATABASE)) as database:
        rows = database.execute("SELECT user_id, name, team_id FROM folders").fetchall()
    assert rows == [(person, "Lab", "t")]


def test_a_failed_update_leaves_the_library_as_it_was(
    library: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    command.upgrade(alembic_config(), "20261224_05")
    upgrade = command.upgrade

    def halfway(config: Any, _: str) -> None:
        upgrade(config, "20261224_10")
        raise RuntimeError("the power went out")

    monkeypatch.setattr(command, "upgrade", halfway)
    with pytest.raises(LibraryError, match="left as it was"):
        prepare_library()
    assert not list(BACKUPS.iterdir())
    assert "users" not in tables(DATABASE)
    assert desktop.revision_of(DATABASE) == "20261224_05"


def test_an_update_that_is_cut_off_can_be_done_again(library: Path) -> None:
    command.upgrade(alembic_config(), "20261224_05")
    # What a program leaves that is stopped in the middle of it.
    command.upgrade(alembic_config(desktop.UPDATED), "20261224_10")
    BACKUPS.mkdir()
    (BACKUPS / "2026-01-01 000000 daily.tmp").touch()
    prepare_library()
    assert "users" in tables(DATABASE)
    assert not desktop.UPDATED.exists()
    assert len(list(BACKUPS.iterdir())) == 1


def test_a_failed_daily_backup_does_not_keep_the_library_closed(
    library: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    prepare_library()

    def full(*_: Any) -> None:
        raise sqlite3.OperationalError("database or disk is full")

    monkeypatch.setattr(desktop, "_copy", full)
    prepare_library()
    assert not list(BACKUPS.iterdir())


def test_one_server_at_a_time(library: Path) -> None:
    first = desktop.only_one()
    second = sqlite3.connect(desktop.IN_USE, timeout=0)
    with pytest.raises(sqlite3.OperationalError):
        second.execute("BEGIN EXCLUSIVE")
    first.close()
    second.execute("BEGIN EXCLUSIVE")
    second.close()


def test_a_library_from_a_newer_version_is_left_alone(library: Path) -> None:
    prepare_library()
    connection = sqlite3.connect(DATABASE)
    connection.execute("UPDATE alembic_version SET version_num = '20991231_01'")
    connection.commit()
    connection.close()
    with pytest.raises(LibraryError, match="newer version"):
        prepare_library()


def test_a_damaged_library_is_not_opened_or_backed_up(library: Path) -> None:
    prepare_library()
    data = bytearray(DATABASE.read_bytes())
    data[4096:20480] = b"\x55" * 16384
    DATABASE.write_bytes(data)
    with pytest.raises(LibraryError, match="damaged"):
        prepare_library()
    assert not BACKUPS.exists()


def test_one_backup_a_day_and_only_the_newest_kept(library: Path) -> None:
    prepare_library()
    prepare_library()
    prepare_library()
    (first,) = BACKUPS.iterdir()
    first.unlink()
    for day in range(1, 9):
        (BACKUPS / f"2020-01-0{day} 120000 daily.sqlite").touch()
    desktop.back_up(DATABASE, "before update")
    desktop._remove_old_backups()
    kept = sorted(f.name[:10] for f in BACKUPS.iterdir())
    assert len(kept) == desktop.KEPT_BACKUPS
    assert kept[0] == "2020-01-05"


def test_it_serves_only_the_app_and_stops_with_it(tmp_path: Path) -> None:
    env = {**os.environ, "PYTHONPATH": str(BACKEND), desktop.TOKEN: "secret"}
    server = subprocess.Popen(
        [sys.executable, "-P", "-X", "utf8", "-m", "app.desktop"],
        cwd=tmp_path,
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )
    assert server.stdin and server.stdout
    try:
        port = json.loads(server.stdout.readline())["port"]

        def ask(path: str, token: str | None) -> tuple[int, Any]:
            headers = {"X-IntuitRead-App": token} if token else {}
            request = urllib.request.Request(f"http://127.0.0.1:{port}{path}", headers=headers)
            try:
                with urllib.request.urlopen(request, timeout=20) as answer:
                    return answer.status, answer.read()
            except urllib.error.HTTPError as error:
                return error.code, error.read()

        assert ask("/api/v1/papers", "secret") == (200, b"[]")
        assert ask("/api/v1/papers", None)[0] == 403
        assert ask("/api/v1/papers", "guess")[0] == 403
        assert json.loads(ask("/api/v1/account", "secret")[1])["available"] is False
        # OpenAI sends the reader's browser here. Without the secret of a sign-in it does nothing.
        assert ask("/auth/callback?code=x&state=y", None)[0] == 400
        server.stdin.close()
        assert server.wait(timeout=15) == 0
    finally:
        server.kill()
