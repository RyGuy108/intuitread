"""The code and datasets a paper links to: repositories on GitHub and GitLab, and datasets and
models on Hugging Face, Zenodo and Kaggle. Read from the PDF, with no AI and no web request.

Each comes with the sentence it stands in, so the reader can tell the authors' own code from a
tool they used.
"""

import ctypes
import re
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from enum import StrEnum
from urllib.parse import unquote, urlsplit

import pypdfium2 as pdfium
import pypdfium2.raw as pdfium_c

from app.services.pdf_text import (
    MAX_SECONDS,
    PDFIUM,
    InvalidPdfError,
    clean_pages,
    time_limit,
)

MAX_LINKS = 60
MAX_QUOTE = 300


class Kind(StrEnum):
    CODE = "code"
    DATASET = "dataset"
    MODEL = "model"
    OTHER = "other"


class Role(StrEnum):
    """What the paper seems to say of the link, from the words around it."""

    OWN = "own"  # "our code is available at"
    MENTIONED = "mentioned"
    CITED = "cited"  # in the list of references


@dataclass(frozen=True)
class Resource:
    url: str
    name: str
    kind: Kind
    site: str


@dataclass(frozen=True)
class PaperLink:
    resource: Resource
    page_number: int
    quote: str
    role: Role


_GITHUB_PAGES = {
    "about", "apps", "collections", "contact", "customer-stories", "enterprise", "events",
    "explore", "features", "issues", "login", "marketplace", "notifications", "orgs", "pricing",
    "pulls", "search", "security", "settings", "site", "sponsors", "topics", "trending", "users",
}  # fmt: skip
_FACE_PAGES = {
    "api", "blog", "chat", "collections", "datasets", "docs", "enterprise", "join", "learn",
    "login", "models", "organizations", "papers", "posts", "pricing", "settings", "spaces",
    "tasks",
}  # fmt: skip
# An address printed in the text. One that runs over a line's end goes on after "/", "-" or "_".
_PRINTED = re.compile(
    r"(?i)(?:https?://)?(?:www\.)?"
    r"(?:github\.com|gitlab\.com|huggingface\.co|zenodo\.org|kaggle\.com|doi\.org/10\.5281)"
    r"(?=/)(?:[/\-_]\s*[\r\n]+\s*(?=\w)|[\x02\ufffe]\s*(?=\w)|[\w.\-/%~])+"
)
_REFERENCES = re.compile(r"(?im)^\s*(?:\d+\.?\s+)?(?:references|bibliography|literature cited)\s*$")
_AFTER_REFERENCES = re.compile(
    r"(?m)^\s*(?:(?i:appendix|appendices|supplementary|supplemental)\b|[A-H]\.?\s+[A-Z][a-z]+)"
)
_SENTENCE_END = re.compile(r"[.?!][\"'\u201d\u2019)\]]*\s+(?=[\"'\u201c\u2018(\[]?[A-Z0-9])")
# A footnote: its number or mark starts a line, after text that may not have ended.
_FOOTNOTE = re.compile(
    r"(?m)^(?:\d{1,2}\s{0,3}(?=[A-Z(]|https?:)|[*\u2020\u2021\u00a7\u00b6]\s?(?=\w))"
)
# An address that ends its line ends the footnote, when a new sentence follows.
_ADDRESS_END = re.compile(r"https?://\S*\w\s*\n(?=[A-Z\d])")
_THING = (
    r"(?:code(?:base)?|implementation|software|package|toolkit|library|data(?:set)?s?|corpus|"
    r"benchmark|models?|checkpoints?|weights|scripts?|repository|materials?|project)"
)
_OWN = re.compile(
    rf"(?i)\b(?:our|the)\s+(?:[\w\-]+[\s,]+){{0,5}}?{_THING}\b[^.?!]{{0,120}}?"
    r"\b(?:available|released?|accessible|found|open[- ]?sourced?|hosted|provided|published|at)\b"
    rf"|\b{_THING}\b[^.?!]{{0,60}}?\b(?:is|are|will\s+be|can\s+be)\b[^.?!]{{0,40}}?"
    r"\b(?:available|released|accessible|found|open[- ]?sourced|hosted|provided)\b"
    rf"|\bwe\s+(?:[\w\-]+\s+){{0,4}}?(?:release|open[- ]?source|publish|provide|share|make)\b"
    rf"[^.?!]{{0,120}}?\b{_THING}\b"
    rf"|^\W*(?:(?:source|project)\s+)?{_THING}(?:\s+(?:and|&)\s+{_THING})?\s*:"
)
# "Our implementation is based on the code at" is someone else's.
_OTHERS = re.compile(
    r"(?i)\b(?:based\s+on|buil(?:t|d|ds)\s+(?:up)?on|adapted\s+from|modified\s+from|borrowed|we\s+used?\s+the|"
    r"using\s+the|provided\s+by|their)\b"
)


def resource_at(url: str) -> Resource | None:
    """The repository, dataset or model an address is of. Any page inside it leads to it."""
    try:
        parsed = urlsplit(url if re.match(r"(?i)https?://", url) else f"https://{url}")
        host = (parsed.hostname or "").removeprefix("www.")
    except ValueError:
        return None
    parts = [unquote(part) for part in parsed.path.split("/") if part]
    parts = [part for part in (re.sub(r"[^\w.\-~]", "", part) for part in parts) if part]
    if host in {"github.com", "gitlab.com"} and len(parts) >= 2:
        owner, name = parts[0], re.sub(r"(?:\.git)?[.\-]*$", "", parts[1])
        if owner.lower() in _GITHUB_PAGES or not name:
            return None
        site = "GitHub" if host == "github.com" else "GitLab"
        return Resource(f"https://{host}/{owner}/{name}", f"{owner}/{name}", Kind.CODE, site)
    if host in {"huggingface.co", "hf.co"} and parts:
        kind, path = Kind.MODEL, parts
        if parts[0] == "datasets":
            kind, path = Kind.DATASET, parts[1:]
        elif parts[0] in _FACE_PAGES or len(parts) < 2:
            return None
        # "datasets/squad" has no owner; a second part may be a page of it.
        path = path[:1] if path[1:2] and path[1] in {"viewer", "tree", "blob"} else path[:2]
        name = "/".join(path).rstrip(".-")
        if not name:
            return None
        prefix = "datasets/" if kind is Kind.DATASET else ""
        return Resource(f"https://huggingface.co/{prefix}{name}", name, kind, "Hugging Face")
    if host == "kaggle.com" and len(parts) >= 3 and parts[0] == "datasets":
        name = f"{parts[1]}/{parts[2]}".rstrip(".-")
        return Resource(f"https://www.kaggle.com/datasets/{name}", name, Kind.DATASET, "Kaggle")
    record = re.search(r"zenodo\.org/records?/(\d+)|10\.5281/zenodo\.(\d+)", url)
    if record:
        number = record.group(1) or record.group(2)
        # A DOI may stand for every version of a record, which only the DOI's own page knows.
        address = (
            f"https://zenodo.org/records/{number}"
            if record.group(1)
            else f"https://doi.org/10.5281/zenodo.{number}"
        )
        return Resource(address, f"Zenodo {number}", Kind.DATASET, "Zenodo")
    return None


def find_links(data: bytes) -> list[PaperLink]:
    """What a PDF links to: the authors' own first, then in page order, the references last."""
    with PDFIUM:
        return _links(data)


def _links(data: bytes) -> list[PaperLink]:
    in_time = time_limit(MAX_SECONDS)
    try:
        document = pdfium.PdfDocument(data)
    except pdfium.PdfiumError as error:
        raise InvalidPdfError("PDF could not be opened") from error
    found: list[tuple[PaperLink, bool]] = []
    in_references = False
    try:
        for index in range(len(document)):
            in_time()
            page = document[index]
            textpage = page.get_textpage()
            try:
                text = textpage.get_text_range()
                starts, ends = _references(text, in_references)
                in_references = starts is not None and ends is None
                clicks = [(url, at, True) for url, at in _annotations(page, textpage)]
                printed = [(m.group(), m.start(), False) for m in _PRINTED.finditer(text)]
                for url, at, clickable in clicks + printed:
                    # A split word's marker stands for a hyphen, which an address does have.
                    resource = resource_at(re.sub(r"\s+", "", re.sub(r"[\x02\ufffe]", "-", url)))
                    if resource is None:
                        continue
                    quote = _sentence(text, at)
                    cited = starts is not None and at >= starts and (ends is None or at < ends)
                    theirs = _OTHERS.search(quote) or not _OWN.search(quote)
                    own = Role.MENTIONED if theirs else Role.OWN
                    role = Role.CITED if cited else own
                    found.append((PaperLink(resource, index + 1, quote, role), clickable))
            finally:
                textpage.close()
                page.close()
    finally:
        document.close()
    return _best(found)[:MAX_LINKS]


def _best(found: Iterable[tuple[PaperLink, bool]]) -> list[PaperLink]:
    order = list(Role)
    links: dict[str, PaperLink] = {}
    clickable = [link.resource.url.lower() for link, clicks in found if clicks]
    for link, clicks in found:
        key = link.resource.url.lower()
        # Printed over two lines, an address may be read only up to the line's end.
        if not clicks and any(url != key and url.startswith(key) for url in clickable):
            continue
        known = links.get(key)
        if known is None or order.index(link.role) < order.index(known.role):
            links[key] = link
    return sorted(links.values(), key=lambda link: (order.index(link.role), link.page_number))


def _annotations(page: pdfium.PdfPage, textpage: pdfium.PdfTextPage) -> Iterator[tuple[str, int]]:
    """The web addresses the page's own links open, and where in its text each one stands."""
    position = ctypes.c_int(0)
    link = pdfium_c.FPDF_LINK()
    while pdfium_c.FPDFLink_Enumerate(page, position, link):
        action = pdfium_c.FPDFLink_GetAction(link)
        if not action:
            continue
        size = pdfium_c.FPDFAction_GetURIPath(page.pdf, action, None, 0)
        if size <= 1:
            continue
        buffer = ctypes.create_string_buffer(size)
        pdfium_c.FPDFAction_GetURIPath(page.pdf, action, buffer, size)
        rect = pdfium_c.FS_RECTF()
        if not pdfium_c.FPDFLink_GetAnnotRect(link, rect):
            continue
        height = abs(rect.top - rect.bottom)
        at = textpage.get_index(rect.left + 2, (rect.top + rect.bottom) / 2, 8, max(4, height / 2))
        yield buffer.value.decode("utf-8", errors="replace"), at or 0


def _references(text: str, continued: bool) -> tuple[int | None, int | None]:
    """Where the list of references starts and ends on a page, if it is on it at all."""
    start = 0 if continued else None
    for match in _REFERENCES.finditer(text):
        start = match.end()
    if start is None:
        return None, None
    after = _AFTER_REFERENCES.search(text, start)
    return start, after.start() if after else None


def _sentence(text: str, at: int) -> str:
    """The sentence or footnote around a link, or "" when it is only the address."""
    breaks = [match.end() for match in _SENTENCE_END.finditer(text)]
    for pattern in (_FOOTNOTE, _ADDRESS_END):
        breaks += [match.end() for match in pattern.finditer(text)]
    start = max((b for b in breaks if b <= at), default=0)
    end = min((b for b in breaks if b > at), default=len(text))
    if end - start > MAX_QUOTE:
        # A table, or a list of references without full stops: only the words around it.
        start, end = max(start, at - MAX_QUOTE // 2), min(end, at + MAX_QUOTE // 2)
        start = next((m.end() for m in re.finditer(r"\s", text[:at]) if m.end() >= start), at)
        end = max((m.start() for m in re.finditer(r"\s", text[:end])), default=end)
        end = end if end > at else min(len(text), at + MAX_QUOTE // 2)
    quote = re.sub(r"\s+", " ", clean_pages([text[start:end]])[0]).strip()
    quote = re.sub(
        r"^\d{1,2}(?=[A-Z])|\s\d{1,2}$", "", re.sub(r"(https?://\S*[/\-_]) (?=\w)", r"\1", quote)
    )
    return quote if len(re.findall(r"[^\W\d]{2,}", re.sub(r"\S*\w/\S*", "", quote))) > 1 else ""
