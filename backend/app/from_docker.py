"""Copies a library out of the Docker version of IntuitRead, for the desktop app.

Run in an empty folder, it makes a library there (see app.desktop) with everything the Docker
version has. The Docker version is only read from, and keeps its own library.

    python -m app.from_docker --docker /usr/local/bin/docker [--look]

Like app.desktop it reports on stdout, in lines of JSON. With --look it only says what is there.
"""

import argparse
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tarfile
import time
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any

from alembic import command
from sqlalchemy import DateTime, MetaData, Table, create_engine, func, insert, select, text

from app.ai.private_file import write_private
from app.desktop import (
    DATABASE,
    FILES,
    SETTINGS,
    SETTINGS_FILE,
    LibraryError,
    alembic_config,
    knows,
    tell,
)

# What is kept of its .env. Models and savings are left out: Docker Compose fills in the defaults of
# its day, and those would then hold here for good. What was chosen in the app is among the files.
KEPT_SETTINGS = (
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "OPENALEX_API_KEY",
    "SEMANTIC_SCHOLAR_API_KEY",
)
SERVICE = "com.docker.compose.service"
PROJECT = "com.docker.compose.project"
BATCH = 200
START_SECONDS = 60


class Docker:
    def __init__(self, program: str) -> None:
        self._program = program

    def start(self, *args: str, **options: Any) -> subprocess.Popen[bytes]:
        hidden = getattr(subprocess, "CREATE_NO_WINDOW", 0)  # no black window on Windows
        return subprocess.Popen(
            [self._program, *args], stdout=subprocess.PIPE, creationflags=hidden, **options
        )

    def run(self, *args: str) -> str:
        process = self.start(*args, stderr=subprocess.PIPE)
        out, err = process.communicate()
        if process.returncode:
            said = err.decode(errors="replace").strip()
            if "daemon" in said or "docker API" in said:
                raise LibraryError("Docker is not running. Open Docker Desktop, then try again.")
            raise LibraryError(f"Docker could not do this: {said[-300:]}")
        return out.decode("utf-8")


class DockerLibrary:
    """The containers of the Docker version: the one with the database, and the one with the files
    and settings. Neither has to be running."""

    def __init__(self, docker: Docker, database: dict[str, Any], backend: dict[str, Any]) -> None:
        self._docker = docker
        self._database = database["Id"]
        self._backend = backend["Id"]
        env = _env(database)
        self._login = ["-U", env.get("POSTGRES_USER", "postgres")]
        self._login += ["-d", env.get("POSTGRES_DB", self._login[1])]
        self._env = _env(backend)

    @classmethod
    def find(cls, docker: Docker) -> "DockerLibrary | None":
        ids = docker.run("ps", "--all", "--quiet", "--no-trunc", "--filter", f"label={PROJECT}")
        if not ids.split():
            return None
        projects: dict[str, dict[str, Any]] = {}
        for container in json.loads(docker.run("inspect", *ids.split())):
            labels = container["Config"]["Labels"]
            projects.setdefault(labels[PROJECT], {})[labels.get(SERVICE, "")] = container
        ours = [
            services
            for services in projects.values()
            if {"database", "backend"} <= services.keys()
            and {"AI_PROVIDER", "STORAGE_DIR"} <= _env(services["backend"]).keys()
        ]
        if not ours:
            return None
        # The one used last, should there be more.
        used = max(ours, key=lambda services: services["backend"]["State"]["StartedAt"])
        return cls(docker, used["database"], used["backend"])

    @contextmanager
    def awake(self) -> Iterator[None]:
        """With the database running, and afterwards as it was before."""
        running = json.loads(self._docker.run("inspect", self._database))[0]["State"]["Running"]
        if running:
            yield
            return
        self._docker.run("start", self._database)
        try:
            deadline = time.monotonic() + START_SECONDS
            while True:
                try:
                    self._docker.run("exec", self._database, "pg_isready", *self._login)
                    break
                except LibraryError:
                    if time.monotonic() > deadline:
                        raise LibraryError(
                            "The database of the Docker version did not start. Start IntuitRead "
                            "with docker compose up, then try again."
                        ) from None
                    time.sleep(0.5)
            yield
        finally:
            self._docker.run("stop", self._database)

    def query(self, sql: str) -> Iterator[str]:
        """The lines psql prints. A problem halfway is an error, never a shorter answer."""
        process = self._docker.start(
            "exec",
            "-i",
            "-e",
            "PGTZ=UTC",
            "-e",
            "PGCLIENTENCODING=UTF8",
            self._database,
            "psql",
            *self._login,
            *("--no-psqlrc", "--quiet", "--tuples-only", "--no-align"),
            *("--set", "ON_ERROR_STOP=1"),
            stdin=subprocess.PIPE,
        )
        assert process.stdin and process.stdout
        process.stdin.write(sql.encode())
        process.stdin.close()
        for line in process.stdout:
            yield line.decode("utf-8").rstrip("\n")
        if process.wait():
            raise LibraryError("The library of the Docker version could not be read to the end.")

    def revision(self) -> str:
        return "".join(self.query("SELECT version_num FROM alembic_version;")).strip()

    def paper_count(self) -> int:
        return int("".join(self.query("SELECT count(*) FROM papers;")))

    def rows(self, tables: list[str]) -> Iterator[tuple[str, dict[str, Any] | int]]:
        """Every row of these tables as they were at one moment, and after each table its count."""
        read = ["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;"]
        for table in tables:
            read.append(f"SELECT '{table} ' || row_to_json(t) FROM \"{table}\" t;")
            read.append(f"SELECT '{table} ' || count(*) FROM \"{table}\";")
        for line in self.query("\n".join([*read, "COMMIT;"])):
            table, _, value = line.partition(" ")
            yield table, json.loads(value)

    def copy_files(self, into: Path) -> None:
        folder = self._env["STORAGE_DIR"].rstrip("/")
        process = self._docker.start("cp", f"{self._backend}:{folder}/.", "-")
        assert process.stdout
        with tarfile.open(fileobj=process.stdout, mode="r|") as archive:
            archive.extractall(into, filter="data")
        process.stdout.read()
        if process.wait():
            raise LibraryError("The files of the Docker version could not be copied.")

    def settings(self) -> str:
        """Its .env, as far as it means something here."""
        kept = {name: self._env.get(name, "").strip() for name in KEPT_SETTINGS}
        return "".join(f"{name}='{value}'\n" for name, value in kept.items() if value)


def _env(container: dict[str, Any]) -> dict[str, str]:
    return dict(entry.partition("=")[::2] for entry in container["Config"]["Env"] or [])


def _value(table: Table, name: str, value: Any) -> Any:
    if isinstance(value, str) and isinstance(table.c[name].type, DateTime):
        # Without the zone, which is UTC: that is how the app writes it (app.db.session).
        return datetime.fromisoformat(value).replace(tzinfo=None)
    return value


def copy_rows(library: DockerLibrary, database: Path) -> None:
    """Fill an empty database that has the same tables, and check that nothing was left out."""
    engine = create_engine(f"sqlite:///{database}")  # does not mind the order of the tables
    metadata = MetaData()
    metadata.reflect(engine)
    tables = {name: table for name, table in metadata.tables.items() if name != "alembic_version"}
    with engine.begin() as connection:
        for table in tables.values():
            connection.execute(table.delete())
        waiting: list[dict[str, Any]] = []
        for name, row in library.rows(list(tables)):
            table = tables[name]
            if isinstance(row, dict):
                waiting.append({key: _value(table, key, value) for key, value in row.items()})
            if waiting and (len(waiting) == BATCH or isinstance(row, int)):
                connection.execute(insert(table), waiting)
                waiting = []
            if isinstance(row, int):
                copied = connection.scalar(select(func.count()).select_from(table))
                if copied != row:
                    raise LibraryError(f"Only {copied} of {row} rows of “{name}” were copied.")
        if connection.execute(text("PRAGMA foreign_key_check")).first():
            raise LibraryError("Some of the copied notes belong to papers that are not there.")
    engine.dispose()


def missing_pdfs(database: Path) -> list[str]:
    connection = sqlite3.connect(database)
    try:
        papers = connection.execute("SELECT title, pdf_key FROM papers").fetchall()
    finally:
        connection.close()
    return [title for title, key in papers if not (FILES / key).is_file()]


def bring_over(library: DockerLibrary) -> None:
    with library.awake():
        revision = library.revision()
        if not knows(revision):
            raise LibraryError(
                "The Docker version is newer than this app. Install the newest version of the "
                "app, then try again."
            )
        # Copied into the tables as they were in that version, and then updated like any library.
        command.upgrade(alembic_config(), revision)
        tell("copying", what="notes")
        copy_rows(library, DATABASE)
    tell("copying", what="files")
    FILES.mkdir(exist_ok=True)
    library.copy_files(FILES)
    tell("copying", what="finishing")
    command.upgrade(alembic_config(), "head")
    if settings := library.settings():
        write_private(SETTINGS_FILE, settings)
    missing = missing_pdfs(DATABASE)
    connection = sqlite3.connect(DATABASE)
    papers = connection.execute("SELECT count(*) FROM papers").fetchone()[0]
    connection.close()
    tell("done", papers=papers, missing=missing)


def main() -> int:
    options = argparse.ArgumentParser()
    options.add_argument("--docker", default=shutil.which("docker") or "docker")
    options.add_argument("--look", action="store_true")
    chosen = options.parse_args()
    os.environ.update(SETTINGS)
    try:
        library = DockerLibrary.find(Docker(chosen.docker))
        if library is None:
            raise LibraryError(
                "There is no IntuitRead in Docker on this computer. If you removed it with docker "
                "compose down, start it once more with docker compose up, then try again."
            )
        if chosen.look:
            with library.awake():
                tell("found", papers=library.paper_count())
        else:
            bring_over(library)
    except LibraryError as error:
        tell("failed", message=str(error))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
