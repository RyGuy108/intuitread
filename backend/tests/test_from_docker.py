"""Copying a library out of the Docker version. A small stand-in answers for the docker program;
the "Desktop" check on GitHub does the same with the real one."""

import json
import os
import sqlite3
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

BACKEND = Path(__file__).parent.parent
STAND_IN = """#!{python}
import io, json, sys, tarfile
from pathlib import Path

here = Path(__file__).parent
state = json.loads((here / "state.json").read_text())
args = sys.argv[1:]
with (here / "calls.txt").open("a") as calls:
    calls.write(" ".join(args[:2]) + "\\n")

def container(service, env, running):
    labels = {{"com.docker.compose.project": "intuitread", "com.docker.compose.service": service}}
    return {{
        "Id": service,
        "Config": {{"Labels": labels, "Env": env}},
        "State": {{"Running": running, "StartedAt": "2026-12-24T00:00:00Z"}},
    }}

if state.get("down"):
    sys.exit("failed to connect to the docker API at unix:///var/run/docker.sock")
if args[0] == "ps":
    print("database\\nbackend" if state["tables"] is not None else "")
elif args[0] == "inspect":
    found = [
        container("database", ["POSTGRES_USER=me", "POSTGRES_DB=intuitread"], state["awake"]),
        container("backend", state["env"], False),
    ]
    print(json.dumps([c for c in found if c["Id"] in args]))
elif args[0] == "exec" and "psql" in args:
    sql = sys.stdin.read()
    if "alembic_version" in sql:
        print(state["revision"])
    for line in sql.splitlines():
        if "row_to_json" in line:
            for row in state["tables"].get(line.split('"')[1], []):
                print(line.split('"')[1], json.dumps(row))
        elif "count(*)" in line and '"' in line:
            name = line.split('"')[1]
            print(name, len(state["tables"].get(name, [])) + state.get("lost", 0))
        elif "count(*)" in line:
            print(len(state["tables"]["papers"]))
elif args[0] == "cp":
    with tarfile.open(fileobj=sys.stdout.buffer, mode="w|") as archive:
        for name, text in state["files"].items():
            info = tarfile.TarInfo("./" + name)
            info.size = len(text.encode())
            archive.addfile(info, io.BytesIO(text.encode()))
"""
NOW = "2026-12-24T10:00:00.5+00:00"
ID = "a" * 32


def paper(**changes: Any) -> dict[str, Any]:
    return {
        "id": ID,
        "user_id": "local",
        "title": "Élan vital",
        "authors": ["Ada Researcher"],
        "pdf_key": "one.pdf",
        "page_count": 1,
        "summary": "First line\nsecond “line”",
        "reading_status": "read",
        "created_at": NOW,
        "updated_at": NOW,
        **changes,
    }


@pytest.fixture
def state() -> dict[str, Any]:
    return {
        "awake": True,
        "revision": "20261224_11",
        "env": [
            "AI_PROVIDER=auto",
            "STORAGE_DIR=/data/pdfs",
            "ANTHROPIC_API_KEY=sk-ant-1",
            "ANTHROPIC_MODEL=claude-opus-5-5",
            "OPENAI_API_KEY=",
        ],
        "tables": {
            "users": [{"id": "local", "name": "", "plan": "free", "created_at": NOW}],
            "papers": [paper()],
            "paper_pages": [
                {"paper_id": ID, "page_number": 1, "text": "Text", "search_text": " text "}
            ],
        },
        "files": {"one.pdf": "%PDF", "summaries/x.json": "{}"},
    }


def run(tmp_path: Path, state: dict[str, Any], *args: str) -> tuple[int, list[dict[str, Any]]]:
    docker = tmp_path / "docker"
    docker.write_text(STAND_IN.format(python=sys.executable), encoding="utf-8")
    docker.chmod(0o755)
    (tmp_path / "state.json").write_text(json.dumps(state))
    library = tmp_path / "library"
    library.mkdir(exist_ok=True)
    done = subprocess.run(
        [sys.executable, "-P", "-X", "utf8", "-m", "app.from_docker", "--docker", docker, *args],
        cwd=library,
        env={**os.environ, "PYTHONPATH": str(BACKEND)},
        stdout=subprocess.PIPE,
        timeout=60,
    )
    return done.returncode, [json.loads(line) for line in done.stdout.splitlines()]


def test_everything_comes_over(tmp_path: Path, state: dict[str, Any]) -> None:
    code, said = run(tmp_path, state)
    assert (code, said[-1]) == (0, {"event": "done", "papers": 1, "missing": []})
    library = tmp_path / "library"
    assert (library / "files/one.pdf").read_text() == "%PDF"
    assert (library / "files/summaries/x.json").exists()
    # The key, but not the models: those are the defaults of that day.
    assert (library / "settings.txt").read_text() == "ANTHROPIC_API_KEY='sk-ant-1'\n"
    connection = sqlite3.connect(library / "library.sqlite")
    row = connection.execute("SELECT title, authors, summary, created_at, saved_note FROM papers")
    assert row.fetchone() == (
        "Élan vital",
        '["Ada Researcher"]',
        "First line\nsecond “line”",
        "2026-12-24 10:00:00.500000",
        "",  # a column added since
    )
    connection.close()


def test_a_sleeping_database_is_woken_and_put_back(tmp_path: Path, state: dict[str, Any]) -> None:
    state["awake"] = False
    assert run(tmp_path, state, "--look") == (0, [{"event": "found", "papers": 1}])
    calls = (tmp_path / "calls.txt").read_text().splitlines()
    assert calls.index("start database") < calls.index("stop database") == len(calls) - 1


def test_a_missing_pdf_is_reported(tmp_path: Path, state: dict[str, Any]) -> None:
    del state["files"]["one.pdf"]
    assert run(tmp_path, state)[1][-1]["missing"] == ["Élan vital"]


@pytest.mark.parametrize(
    ("change", "why"),
    [
        ({"down": True}, "Docker is not running"),
        ({"tables": None}, "no IntuitRead in Docker"),
        ({"revision": "20991231_01"}, "newer than this app"),
        ({"lost": 1}, "were copied"),
    ],
)
def test_problems_are_said_in_words(
    tmp_path: Path, state: dict[str, Any], change: dict[str, Any], why: str
) -> None:
    code, said = run(tmp_path, state | change)
    assert code == 1
    assert said[-1]["event"] == "failed"
    assert why in said[-1]["message"]


def test_notes_without_their_paper_stop_the_copy(tmp_path: Path, state: dict[str, Any]) -> None:
    state["tables"]["papers"] = [paper(id="b" * 32)]
    assert "not there" in run(tmp_path, state)[1][-1]["message"]
