import asyncio
import io
import json
import tarfile
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.api.routes.paper_code import _find
from app.core.config import Settings
from app.main import create_app
from app.services.code_match import (
    CodeIndex,
    Section,
    cut_sections,
    name_words,
    passage_wanted,
    sections_wanted,
)
from app.services.code_repo import (
    CodeFile,
    CodeUnavailableError,
    about_text,
    archive_address,
    definitions,
    read_archive,
)
from app.services.pdf_fetcher import PdfDownloadError
from tests.pdf_factory import make_pdf

COMMIT = "0123456789abcdef0123456789abcdef01234567"
URL = "https://github.com/ada/sparse-attention"
ATTENTION = '''import torch


class SparseAttention:
    """Attends to local windows and global tokens."""

    def __init__(self, window):
        self.window = window

    def local_window_mask(self, length):
        return torch.ones(length, self.window)


def positional_encoding(length):
    return length
'''
FILES = {
    "README.md": "# Sparse attention\n\n[![ci](x.svg)](y)\n\nThis repository has the official code "
    "of [our paper](https://a.b) on long documents.\n",
    "LICENSE": "Permission is hereby granted, free of charge, to any person",
    "model/attention.py": ATTENTION,
    "tests/test_attention.py": "def test_sparse_attention():\n    assert True\n",
    "vendor/other.py": "def sparse_attention():\n    pass\n",
    "data.bin": "sparse attention",
}
PAGES = [
    [
        "Long Documents",
        "Our code is available at https://github.com/ada/sparse-attention. We thank all.",
        "1 Introduction",
        "Sparse attention is good. Sparse attention is quick.",
    ],
    [
        "2 Sparse Attention",
        "The sparse attention has a local window. Each window of the sparse attention is local.",
        "3 Positional Encoding",
        "A positional encoding tells the length. The positional encoding is added.",
        "References",
        "[1] B. Author. A tool. https://github.com/bo/tool, 2020.",
    ],
]
OUTLINE = [
    {"title": "1 Introduction", "page": 1},
    {"title": "2 Sparse Attention", "page": 2},
    {"title": "3 Positional Encoding", "page": 2},
    {"title": "References", "page": 2},
]


def archive(files: dict[str, str], commit: str = COMMIT) -> bytes:
    """As GitHub packs a repository: one folder, with the commit in the archive's own comment."""
    buffer = io.BytesIO()
    with tarfile.open(
        fileobj=buffer, mode="w:gz", format=tarfile.PAX_FORMAT, pax_headers={"comment": commit}
    ) as packed:
        for name, text in files.items():
            entry = tarfile.TarInfo(f"sparse-attention-{commit}/{name}")
            entry.size = len(text.encode())
            packed.addfile(entry, io.BytesIO(text.encode()))
    return buffer.getvalue()


def index_of(files: dict[str, str]) -> CodeIndex:
    return CodeIndex(read_archive(URL, archive(files)))


@pytest.mark.parametrize(
    ("url", "address"),
    [
        (URL, "https://codeload.github.com/ada/sparse-attention/tar.gz/HEAD"),
        ("https://gitlab.com/a/b", "https://gitlab.com/a/b/-/archive/HEAD/b-HEAD.tar.gz"),
        ("https://huggingface.co/a/b", None),
        ("https://github.com/a/b/../../c", None),
        ("https://github.com.evil.org/a/b", None),
    ],
)
def test_where_a_repository_is_downloaded(url: str, address: str | None) -> None:
    assert archive_address(url) == address


def test_reads_a_repository() -> None:
    codebase = read_archive(URL, archive(FILES))
    assert [file.path for file in codebase.files] == [
        "model/attention.py",
        "tests/test_attention.py",
    ]
    assert codebase.commit == COMMIT
    assert codebase.license == "MIT"
    assert codebase.about == (
        "This repository has the official code of our paper on long documents."
    )
    assert [(d.name, d.line, d.end_line) for d in codebase.definitions][:3] == [
        ("SparseAttention", 4, 11),
        ("SparseAttention.__init__", 7, 8),
        ("SparseAttention.local_window_mask", 10, 11),
    ]
    assert codebase.address("model/a b.py", 4, 11) == (f"{URL}/blob/{COMMIT}/model/a%20b.py#L4-L11")


def test_a_download_that_is_no_archive() -> None:
    with pytest.raises(CodeUnavailableError):
        read_archive(URL, b"<html>not found</html>")


def test_an_archive_that_unpacks_to_far_more_than_it_seems(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("app.services.code_repo.MAX_UNPACKED_BYTES", 1_000)
    codebase = read_archive(URL, archive({"a.py": "a = 1\n", "b.py": "b = 1\n" * 1_000}))
    assert codebase.partial
    assert [file.path for file in codebase.files] == ["a.py"]


def test_tests_and_examples_make_room_first(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("app.services.code_repo.MAX_CODE", 20)
    codebase = read_archive(URL, archive({"examples/a.py": "a = 1\n" * 3, "z/core.py": "b = 1\n"}))
    assert codebase.partial
    assert [file.path for file in codebase.files] == ["z/core.py"]


def test_a_notebook_is_read_as_its_code() -> None:
    cells = [
        {"cell_type": "markdown", "source": ["# Train"]},
        {"cell_type": "code", "source": ["%pip install torch\n", "def train():\n", "    pass"]},
    ]
    codebase = read_archive(URL, archive({"a.ipynb": json.dumps({"cells": cells})}))
    assert [d.name for d in codebase.definitions] == ["train"]
    assert "Train" not in codebase.files[0].text
    assert codebase.address("a.ipynb", 2, 3).endswith("/a.ipynb")


@pytest.mark.parametrize(
    ("path", "language", "text", "names"),
    [
        ("a.py", "Python", "print 'old'\ndef old_loss(x):\n    return x\n", ["old_loss"]),
        ("a.cpp", "C++", "float dot(float* a) {\n  if (a) {\n  }\n}\n", ["dot"]),
        ("a.js", "JavaScript", "export const mask = (x) => {\n}\n", ["mask"]),
        ("a.r", "R", "fit_model <- function(x) {\n}\n", ["fit_model"]),
        ("a.jl", "Julia", "function solve(x)\nend\n", ["solve"]),
        ("a.m", "MATLAB", "function y = solve(x)\nend\n", ["solve"]),
        ("a.go", "Go", "func (s *Server) Run(x int) {\n}\n", ["Run"]),
        ("run.sh", "Shell", "python train.py\n", ["run"]),
    ],
)
def test_finds_definitions(path: str, language: str, text: str, names: list[str]) -> None:
    assert [d.name for d in definitions(CodeFile(path, language, text))] == names


def test_about_skips_what_says_nothing() -> None:
    readme = (
        "Title\n=====\n\n- a list of things to do now\n\n```\nsome code to run here now.\n```\n"
    )
    assert about_text(readme) == ""


def test_names_are_taken_apart() -> None:
    assert name_words("MultiHeadAttention") == name_words("multi_head_attention")
    assert len(name_words("MLPBlock2d")) == 4


def test_a_passage_finds_the_code_named_like_it() -> None:
    index = index_of(FILES)
    found = index.find(passage_wanted("we add a positional encoding to the input"), 3)
    assert found[0].definition.name == "positional_encoding"
    assert found[0].shared == ("positional", "encoding")
    # The name itself, as someone who knows the code types it.
    found = index.find(passage_wanted("local_window_mask"), 3)
    assert found[0].definition.name == "SparseAttention.local_window_mask"
    assert index.find(passage_wanted("protein folding"), 3) == []


def test_the_repository_with_most_of_the_words_comes_first() -> None:
    little = index_of({"m.py": "def softmax(x):\n    return x\n"})
    much = index_of({"n.py": "def softmax_attention(keys):\n    return keys\n"})
    passage = "attention with a softmax over the keys"
    found = asyncio.run(_find([("a/little", little), ("b/much", much)], passage))
    assert [m.repository for m in found] == ["b/much", "a/little"]


def test_carried_code_is_left_out_and_tests_come_last() -> None:
    found = index_of(FILES).find(passage_wanted("sparse attention"), 5)
    assert [m.definition.path for m in found][:1] == ["model/attention.py"]


def test_sections_of_a_paper() -> None:
    pages = [(1, "Title\n1 Introduction\nWe begin.\n"), (2, "It goes on.\n2 The Method\nWe do.\n")]
    outline = [("1 Introduction", 1), ("2 The Method", 2), ("9 Not There", 7)]
    sections = cut_sections(pages, outline)
    assert [section.title for section in sections] == ["1 Introduction", "2 The Method"]
    assert "It goes on." in sections[0].text
    assert "We do." not in sections[0].text
    assert "We do." in sections[1].text


def test_a_section_that_shares_a_common_word_finds_nothing() -> None:
    section = Section("Data", 1, "Data. The data is large and we compare the data with a model.")
    index = index_of(FILES)
    assert index.find(sections_wanted("A Title", [section])[0], 3, sure=True) == []


class Download:
    def __init__(self) -> None:
        self.asked: list[str] = []
        self.fails: str | None = None
        self.files = FILES

    async def __call__(self, url: str, max_bytes: int) -> bytes:
        self.asked.append(url)
        if self.fails:
            raise PdfDownloadError(self.fails)
        return archive(self.files)


@pytest.fixture
def download() -> Download:
    return Download()


@pytest.fixture
def code_client(settings: Settings, client: TestClient, download: Download) -> Iterator[TestClient]:
    # `client` makes the tables this one uses.
    with TestClient(create_app(settings, download_code=download)) as other:
        yield other


def add_paper(client: TestClient, pages: list[list[str]] = PAGES) -> str:
    response = client.post(
        "/api/v1/papers/upload", files={"file": ("a.pdf", make_pdf(pages), "application/pdf")}
    )
    assert response.status_code == 201, response.text
    paper_id: str = response.json()["id"]
    return paper_id


def test_from_paper_to_code(code_client: TestClient, download: Download) -> None:
    paper = f"/api/v1/papers/{add_paper(code_client)}"
    listed = code_client.get(f"{paper}/code").json()
    assert [(r["name"], r["role"], r["code"]) for r in listed] == [
        ("ada/sparse-attention", "own", None),
        ("bo/tool", "cited", None),
    ]
    # Nothing is downloaded until the reader asks.
    assert download.asked == []
    assert code_client.post(f"{paper}/code/places", json={"outline": OUTLINE}).json() == []

    read = code_client.post(f"{paper}/code/read", json={"url": URL})
    assert read.status_code == 200, read.text
    code = read.json()["code"]
    assert (code["commit"], code["license"], code["files"]) == (COMMIT, "MIT", 2)
    code_client.post(f"{paper}/code/read", json={"url": URL})
    code_client.post(f"{paper}/code/read", json={"url": URL, "again": True})
    assert len(download.asked) == 1  # it was only just read

    places = code_client.post(f"{paper}/code/places", json={"outline": OUTLINE}).json()
    first: dict[str, list[dict[str, Any]]] = {p["title"]: p["matches"] for p in places}
    assert list(first) == ["2 Sparse Attention", "3 Positional Encoding"]
    assert first["2 Sparse Attention"][0]["name"].startswith("SparseAttention")
    encoding = first["3 Positional Encoding"][0]
    assert encoding["name"] == "positional_encoding"
    assert set(encoding["shared"][:2]) == {"positional", "encoding"}
    assert encoding["snippet"].startswith("def positional_encoding(length):")
    assert encoding["address"] == f"{URL}/blob/{COMMIT}/model/attention.py#L14-L15"

    found = code_client.post(f"{paper}/code/find", json={"text": "a local window mask"}).json()
    assert found[0]["name"] == "SparseAttention.local_window_mask"


def test_only_a_papers_own_links_are_read(code_client: TestClient, download: Download) -> None:
    paper = f"/api/v1/papers/{add_paper(code_client)}"
    other = code_client.post(f"{paper}/code/read", json={"url": "https://github.com/x/y"})
    assert other.status_code == 404
    assert download.asked == []


@pytest.mark.parametrize(
    ("fails", "says"),
    [
        ("download failed with HTTP 404", "private, was moved or no longer exists"),
        ("PDF is larger than the upload limit", "too large"),
        ("could not download from codeload.github.com", "Try again"),
    ],
)
def test_a_repository_that_cannot_be_read(
    code_client: TestClient, download: Download, fails: str, says: str
) -> None:
    paper = f"/api/v1/papers/{add_paper(code_client)}"
    download.fails = fails
    response = code_client.post(f"{paper}/code/read", json={"url": URL})
    assert response.status_code == 502
    assert says in response.json()["detail"]
    # The next try starts over.
    download.fails = None
    assert code_client.post(f"{paper}/code/read", json={"url": URL}).status_code == 200


def test_the_code_of_a_folders_papers(code_client: TestClient) -> None:
    folder = code_client.post("/api/v1/folders", json={"name": "Attention"}).json()["id"]
    paper_id = add_paper(code_client)
    add_paper(code_client, [["Another Paper", "It has no code at all to look at."]])
    assert code_client.get("/api/v1/code/papers").json() == 1
    here = f"/api/v1/code?folder_id={folder}"
    assert code_client.get(here).json() == []
    moved = code_client.patch(f"/api/v1/papers/{paper_id}", json={"folder_id": folder})
    assert moved.status_code == 200, moved.text
    assert code_client.get(f"/api/v1/code/papers?folder_id={folder}").json() == 1
    [paper] = code_client.get(here).json()
    # The tool in the references is someone else's.
    assert [r["name"] for r in paper["repositories"]] == ["ada/sparse-attention"]

    search = f"/api/v1/code/find?folder_id={folder}"
    assert code_client.post(search, json={"text": "positional encoding"}).json() == []
    code_client.post(f"/api/v1/papers/{paper_id}/code/read", json={"url": URL})
    found = code_client.post(search, json={"text": "positional encoding"}).json()
    assert (found[0]["repository"], found[0]["name"]) == (
        "ada/sparse-attention",
        "positional_encoding",
    )


def test_a_damaged_copy_is_read_again(
    code_client: TestClient, download: Download, settings: Settings
) -> None:
    paper = f"/api/v1/papers/{add_paper(code_client)}"
    code_client.post(f"{paper}/code/read", json={"url": URL})
    [kept] = (settings.storage_dir / "code").iterdir()
    kept.write_bytes(b"nonsense")
    assert code_client.get(f"{paper}/code").json()[0]["code"] is None
    assert code_client.post(f"{paper}/code/read", json={"url": URL}).status_code == 200
    assert len(download.asked) == 2
