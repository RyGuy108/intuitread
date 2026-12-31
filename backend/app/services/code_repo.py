"""Reads the code of a public repository on GitHub or GitLab into one searchable copy.

The whole repository comes as one archive, which is read in memory: nothing in it is run or written
to disk by the names it carries. What is kept is the text of its source files and the start of its
README, with the commit it was read at, so that every line shown can be opened where it came from.
Uses no AI.
"""

import ast
import io
import json
import re
import tarfile
import warnings
import zlib
from collections import Counter
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime
from functools import cached_property
from pathlib import PurePosixPath
from urllib.parse import quote

# What the archive may unpack to: a small file can hold far more than it seems to.
MAX_UNPACKED_BYTES = 600_000_000
MAX_ENTRIES = 60_000
MAX_FILE_BYTES = 400_000
MAX_NOTEBOOK_BYTES = 3_000_000
# Of all the code in it, and of what is kept.
MAX_GATHERED = 60_000_000
MAX_CODE = 12_000_000
MAX_ABOUT = 400
# What a repository says about itself stands near the top of its README.
MAX_README = 60_000
# A longer line is data or was written by a tool.
MAX_LINE = 1_000

LANGUAGES = {
    ".py": "Python", ".ipynb": "Jupyter", ".pyx": "Cython", ".r": "R", ".jl": "Julia",
    ".m": "MATLAB", ".c": "C", ".h": "C", ".cc": "C++", ".cpp": "C++", ".cxx": "C++",
    ".hpp": "C++", ".hh": "C++", ".cu": "CUDA", ".cuh": "CUDA", ".java": "Java",
    ".scala": "Scala", ".kt": "Kotlin", ".js": "JavaScript", ".jsx": "JavaScript",
    ".mjs": "JavaScript", ".ts": "TypeScript", ".tsx": "TypeScript", ".go": "Go", ".rs": "Rust",
    ".swift": "Swift", ".cs": "C#", ".f90": "Fortran", ".f": "Fortran", ".f95": "Fortran",
    ".lua": "Lua", ".hs": "Haskell", ".ml": "OCaml", ".pl": "Perl", ".rb": "Ruby",
    ".sh": "Shell", ".stan": "Stan", ".sql": "SQL",
}  # fmt: skip
# Other people's code that a repository carries along, and what a tool wrote.
_CARRIED = re.compile(
    r"(?i)(?:^|/)(?:node_modules|vendor|vendored|third[_-]?party|external|extern|\.git|dist|"
    r"site-packages|\.venv|venv|_static)/|\.min\.js$|_pb2(?:_grpc)?\.py$"
)
_ASIDE = re.compile(
    r"(?i)(?:^|/)(?:tests?|testing|examples?|docs?|demos?|benchmarks?|tutorials?|scripts?)/|"
    r"(?:^|/)(?:test_[^/]*|[^/]*_tests?|conftest|setup)\.\w+$"
)
_README = re.compile(r"(?i)^readme(?:\.(?:md|rst|txt|markdown))?$")
_LICENSE = re.compile(r"(?i)^(?:licen[cs]e|copying)(?:\.\w+)?$")
_LICENSES = (
    ("Apache 2.0", r"apache license\s+version 2"),
    ("AGPL-3.0", r"gnu affero general public license\s+version 3"),
    ("LGPL", r"gnu lesser general public license"),
    ("GPL-3.0", r"gnu general public license\s+version 3"),
    ("GPL-2.0", r"gnu general public license\s+version 2"),
    ("MPL-2.0", r"mozilla public license,? version 2"),
    ("CC BY-NC", r"(?:attribution-noncommercial|cc[ -]by-nc)"),
    ("MIT", r"permission is hereby granted, free of charge"),
    ("BSD", r"redistribution and use in source and binary forms"),
)
# Where a function or class starts, in languages other than Python. The name is the last group.
_STARTS = re.compile(
    r"^[ \t]*(?:(?:export|default|public|private|protected|static|final|abstract|async|inline|"
    r"pub(?:\([^)]*\))?|unsafe|virtual|override|template\s*<[^>]*>)\s+)*"
    r"(?:(?:function|func|fn|class|struct|interface|trait|impl|enum|def|subroutine|module|object)"
    r"\*?\s+(?:\([^)]*\)\s*)?(?:[\w\[\], ]+=\s*)?([A-Za-z_][\w.:]*)"
    r"|([A-Za-z_][\w.]*)\s*(?:<-|=)\s*(?:async\s+)?function\b"
    r"|(?:const|let|var)\s+([A-Za-z_]\w*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>"
    # "static inline int *next(": every word before the name starts with a letter.
    r"|(?=[A-Za-z_])(?![\w:<>,*&\s]*\s[*&]*[^A-Za-z_\s*&(])[\w:<>,*&\s]*[\s*&]"
    r"([A-Za-z_][\w:~]*)\s*\([^;]*$)"
)
# One that is never closed goes on to the end.
_NOT_TEXT = re.compile(
    r"(?s)```.*?(?:```|\Z)|<!--.*?(?:-->|\Z)|<(style|script|table)\b.*?(?:</\1>|\Z)"
)
_NOT_NAMES = {"if", "for", "while", "switch", "return", "else", "catch", "do", "new", "end"}


# Python warns of odd text in the code it reads, which is not ours.
warnings.filterwarnings("ignore", category=SyntaxWarning, module=r"<unknown>")


class CodeUnavailableError(RuntimeError):
    """The repository could not be read. The message is for the reader."""


@dataclass(frozen=True)
class Definition:
    """A function, method or class, or a whole script that defines none."""

    path: str
    name: str
    line: int
    end_line: int


@dataclass(frozen=True)
class CodeFile:
    path: str
    language: str
    text: str


@dataclass(frozen=True)
class Codebase:
    url: str
    commit: str
    read_at: str
    about: str = ""
    license: str = ""
    # Some of the code was left out, as the repository is very large.
    partial: bool = False
    files: list[CodeFile] = field(default_factory=list)

    @cached_property
    def languages(self) -> list[tuple[str, int]]:
        """Lines of code by language, most first."""
        lines: Counter[str] = Counter()
        for file in self.files:
            lines[file.language] += file.text.count("\n") + 1
        return lines.most_common()

    @cached_property
    def size(self) -> int:
        return sum(len(file.text) for file in self.files)

    @cached_property
    def definitions(self) -> list[Definition]:
        return [found for file in self.files for found in definitions(file)]

    @cached_property
    def by_path(self) -> dict[str, list[str]]:
        return {file.path: file.text.split("\n") for file in self.files}

    def address(self, path: str, line: int, end_line: int) -> str:
        """These lines on the repository's own site, at the commit that was read."""
        gitlab = "gitlab.com/" in self.url
        # A notebook's lines there are those of its JSON, not of the code in it.
        lines = "" if path.endswith(".ipynb") else f"#L{line}-{'' if gitlab else 'L'}{end_line}"
        return f"{self.url}{'/-' if gitlab else ''}/blob/{self.commit}/{quote(path)}{lines}"


def archive_address(url: str) -> str | None:
    """Where a repository can be downloaded whole, or None for one that can't be read."""
    if match := re.fullmatch(r"https://github\.com/([\w.\-]+)/([\w.\-]+)", url):
        return f"https://codeload.github.com/{match[1]}/{match[2]}/tar.gz/HEAD"
    if match := re.fullmatch(r"https://gitlab\.com/([\w.\-]+)/([\w.\-]+)", url):
        return f"{url}/-/archive/HEAD/{match[2]}-HEAD.tar.gz"
    return None


def read_archive(url: str, data: bytes) -> Codebase:
    files: list[CodeFile] = []
    readme = license_text = ""
    unpacked = gathered = 0
    partial = False
    commit = "HEAD"
    try:
        with tarfile.open(fileobj=io.BytesIO(data), mode="r|gz") as archive:
            for number, entry in enumerate(archive):
                unpacked += entry.size
                if number >= MAX_ENTRIES or unpacked > MAX_UNPACKED_BYTES:
                    partial = True
                    break
                if not entry.isfile():
                    continue
                # The first folder is the repository's own name.
                path = entry.name.partition("/")[2]
                top = "/" not in path
                suffix = PurePosixPath(path).suffix.lower()
                language = LANGUAGES.get(suffix)
                about = top and (_README.match(path) or _LICENSE.match(path))
                limit = MAX_NOTEBOOK_BYTES if suffix == ".ipynb" else MAX_FILE_BYTES
                if not (language or about) or entry.size > limit or _CARRIED.search(path):
                    continue
                opened = archive.extractfile(entry)
                text = opened.read().decode("utf-8", errors="replace") if opened else ""
                text = text.replace("\r\n", "\n").replace("\x00", "")
                if about:
                    if _README.match(path):
                        readme = readme or text
                    else:
                        license_text = license_text or text
                    continue
                if suffix == ".ipynb":
                    text = _notebook(text)
                if not language or not text.strip() or _is_data(text):
                    continue
                gathered += len(text)
                if gathered > MAX_GATHERED:
                    partial = True
                    break
                files.append(CodeFile(path, language, text))
            commit = _commit(archive.pax_headers.get("comment", ""))
    except (tarfile.TarError, EOFError, OSError, zlib.error) as error:
        raise CodeUnavailableError("The repository's download could not be read.") from error
    kept = _most_telling(files)
    return Codebase(
        url=url,
        commit=commit,
        read_at=datetime.now(UTC).isoformat(),
        about=about_text(readme),
        license=_license(license_text),
        partial=partial or len(kept) < len(files),
        files=sorted(kept, key=lambda file: file.path),
    )


def is_aside(path: str) -> bool:
    """Tests, examples and the like, which use what the repository is about."""
    return bool(_ASIDE.search(path))


def _most_telling(files: list[CodeFile]) -> list[CodeFile]:
    """As many files as there is room for: tests and examples are left out first, then those
    deepest in the folders."""
    kept: list[CodeFile] = []
    left = MAX_CODE
    for file in sorted(files, key=lambda f: (is_aside(f.path), f.path.count("/"), f.path)):
        left -= len(file.text)
        if left < 0:
            break
        kept.append(file)
    return kept


def _commit(comment: str) -> str:
    return comment if re.fullmatch(r"[0-9a-f]{40,64}", comment) else "HEAD"


def _is_data(text: str) -> bool:
    lines = text.split("\n")
    return sum(len(line) for line in lines if len(line) > MAX_LINE) > len(text) / 2


def _notebook(text: str) -> str:
    """The code of a notebook's cells, one after another."""
    try:
        cells = json.loads(text).get("cells", [])
        sources = [
            "".join(cell.get("source", ""))
            for cell in cells
            if isinstance(cell, dict) and cell.get("cell_type") == "code"
        ]
    except (ValueError, AttributeError, TypeError, RecursionError):
        return ""
    # Commands of the notebook itself are not Python.
    return "\n\n".join(re.sub(r"(?m)^([^\S\n]*)[%!]", r"\1# \g<0>", source) for source in sources)


def _license(text: str) -> str:
    start = " ".join(text[:6000].lower().split())
    return next((name for name, pattern in _LICENSES if re.search(pattern, start)), "")


def about_text(readme: str) -> str:
    """The README's first real sentences: no headings, badges, pictures, lists or code."""
    readme = readme[:MAX_README]
    readme = re.sub(r"(?s)\A---\n.*?\n---\n", "", readme)
    text = re.sub(_NOT_TEXT, "\n\n", readme)
    for block in re.split(r"\n\s*\n", text):
        lines = [line.strip() for line in block.strip().split("\n")]
        while lines and re.match(r"#|[=\-~*_]{3,}$|\.\. ", lines[0]):
            lines = lines[1:]
        if len(lines) > 1 and re.fullmatch(r"[=\-~*]{3,}", lines[1]):
            lines = lines[2:]
        if not lines or re.match(r"(?:[-*+>|]|\d+[.)])\s|\|", lines[0]):
            continue
        plain = re.sub(
            r"!\[[^\]]{0,500}\](?:\([^)]{0,500}\)|\[[^\]]{0,500}\])", "", " ".join(lines)
        )
        plain = re.sub(r"\[([^\]]{0,500})\](?:\([^)]{0,500}\)|\[[^\]]{0,500}\])", r"\1", plain)
        plain = re.sub(r"`{1,2}([^`<]{0,500}?)\s{0,9}(?:<[^>]{0,500}>)?`{1,2}_{0,2}", r"\1", plain)
        plain = re.sub(r"<[^>]{1,500}>|\*{1,3}|(?<!\w)_{1,2}(?=\w)|(?<=\w)_{1,2}(?!\w)", "", plain)
        plain = " ".join(re.sub(r"https?://\S+", "", plain).split())
        # A line of names, a caption or an announcement does not say what the code is.
        if (
            len(re.findall(r"[^\W\d]{2,}", plain)) < 6
            or not re.search(r"[.!:]$|[.!] ", plain)
            or re.match(r"(?i)[^\w]*(?:figure\s+\d|new\b|news\b|update|\[)|[\\*]{2}", plain)
        ):
            continue
        if len(plain) <= MAX_ABOUT:
            return plain
        cut = plain[:MAX_ABOUT]
        end = max(cut.rfind(". "), cut.rfind("? "))
        return cut[: end + 1] if end > 80 else cut.rsplit(" ", 1)[0] + "\u2026"
    return ""


def definitions(file: CodeFile) -> list[Definition]:
    lines = file.text.split("\n")
    found: list[Definition] | None = None
    if file.language in {"Python", "Jupyter"}:
        found = _python(file)
    if found is None:
        found = _others(file, lines)
    return found or [Definition(file.path, PurePosixPath(file.path).stem, 1, len(lines))]


def _python(file: CodeFile) -> list[Definition] | None:
    try:
        tree = ast.parse(file.text)
    except (SyntaxError, ValueError, RecursionError, MemoryError):
        return None  # Python 2, or a notebook's half-written cell

    def walk(node: ast.AST, inside: str, depth: int) -> Iterator[Definition]:
        for child in ast.iter_child_nodes(node):
            if isinstance(child, ast.ClassDef | ast.FunctionDef | ast.AsyncFunctionDef):
                name = f"{inside}{child.name}"
                yield Definition(file.path, name, child.lineno, child.end_lineno or child.lineno)
                if isinstance(child, ast.ClassDef) and depth < 3:
                    yield from walk(child, f"{name}.", depth + 1)
            elif isinstance(child, ast.If | ast.Try | ast.With):
                yield from walk(child, inside, depth)

    return list(walk(tree, "", 0))


def _others(file: CodeFile, lines: list[str]) -> list[Definition]:
    starts: list[tuple[int, str]] = []
    pattern = re.compile(r"^\s*(?:async\s+)?(?:def|class)\s+(\w+)")
    python = file.language in {"Python", "Jupyter", "Cython"}
    for number, line in enumerate(lines, 1):
        if len(line) > 300:
            continue
        match = (pattern if python else _STARTS).match(line)
        name = next((group for group in match.groups() if group), "") if match else ""
        if name and name not in _NOT_NAMES:
            starts.append((number, name))
    found: list[Definition] = []
    for at, (number, name) in enumerate(starts):
        end = starts[at + 1][0] - 1 if at + 1 < len(starts) else len(lines)
        while end > number and not lines[end - 1].strip():
            end -= 1
        found.append(Definition(file.path, name, number, end))
    return found
