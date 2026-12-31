"""Read a web page the reader saved: its title, what it is about and the papers it links to."""

import codecs
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from html.parser import HTMLParser
from typing import Any
from urllib.parse import unquote, urljoin, urlparse, urlsplit

from app.services.link_parser import LinkKind, ParsedLink, UnsupportedLinkError, parse_link

MAX_PAPERS = 200
MAX_LABEL = 200

# A link's text that does not say which paper it is.
_VAGUE = re.compile(
    r"(?i)^[\[(]?(?:pdf|arxiv(?:\s+(?:link|preprint|version))?|paper|doi|links?|here|this|html|"
    r"abs|abstract|preprint|full[ -]?text|download(?:\s+pdf)?|publication|publisher|"
    r"read(?:\s+\w+){0,2}|"
    r"the\s+paper|this\s+paper|original(?:\s+paper)?|crossref|source|view|\d+|"
    r"(?:doi:\s*)?10\.\d{4,9}/\S+|(?:arxiv:?\s*)?\d{4}\.\d{4,5}(?:v\d+)?|https?://\S+)?[\])]?$"
)
# "^ Jump up", "[12]" and "12." before an entry in a list of references.
_ENTRY_NUMBER = re.compile(r"^(?:\^|\[\w{1,4}\]|\d{1,3}[.)])\s+")
# arXiv gives every preprint a DOI of its own.
_ARXIV_DOI = "10.48550/arxiv."
_ITEMS = {"li", "tr", "dd", "dt"}
_LISTS = {"ul", "ol", "table", "dl"}
_BLOCKS = _ITEMS | _LISTS | {"p", "div", "section", "article", "blockquote", "figure", "hr"}
_BLOCKS |= {f"h{n}" for n in range(1, 7)}
_HIDDEN = {"script", "style", "noscript", "template", "svg"}
_META_CHARSET = re.compile(rb"(?i)<meta[^>]+charset\s*=\s*[\"']?\s*([\w-]+)")


class InvalidWebAddressError(ValueError):
    pass


@dataclass(frozen=True)
class LinkedPaper:
    label: str
    # What the library's import takes: an arXiv page, a DOI link or a PDF's address.
    link: str
    arxiv_id: str | None = None
    doi: str | None = None


@dataclass(frozen=True)
class WebPage:
    title: str | None = None
    site: str | None = None
    description: str = ""
    papers: list[LinkedPaper] = field(default_factory=list)
    authors: list[str] = field(default_factory=list)
    year: int | None = None


class WebPageReader:
    """Reads pages with a function that downloads one and says where it ended up."""

    def __init__(self, download: Callable[[str], Awaitable[tuple[str, bytes]]]) -> None:
        self._download = download

    async def read(self, url: str) -> WebPage:
        final_url, data = await self._download(url)
        return read_page(url, final_url, data)


def web_address(raw: str) -> str:
    """The address as typed, with https:// when it was left out."""
    value = raw.strip()
    if not re.match(r"(?i)^[a-z][a-z0-9+.-]*:(?!\d)", value):
        value = f"https://{value}"
    try:
        parsed = urlsplit(value)
        host = parsed.hostname or ""
        _ = parsed.port
    except ValueError as error:
        raise InvalidWebAddressError("That is not a web address.") from error
    if parsed.scheme.lower() not in {"http", "https"}:
        raise InvalidWebAddressError("Only http and https addresses can be saved.")
    if re.search(r"\s", value) or not (
        "." in host.strip(".") or ":" in host or host == "localhost"
    ):
        raise InvalidWebAddressError(
            "That is not a web address. Copy it from your browser's address bar"
        )
    return value


def same_page_key(url: str) -> str:
    """Equal for two addresses of one page: with or without www, a last slash or tracking tags."""
    parsed = urlsplit(url)
    query = "&".join(
        part
        for part in parsed.query.split("&")
        if part and not re.match(r"(?i)(?:utm_\w+|fbclid|gclid)=", part)
    )
    host = parsed.netloc.lower().removeprefix("www.")
    return f"{host}{parsed.path.rstrip('/')}?{query}#{parsed.fragment}"


def read_page(url: str, final_url: str, data: bytes) -> WebPage:
    if data.startswith(b"%PDF"):
        name = _file_name(final_url)
        return WebPage(title=name, papers=[_paper_at(url) or LinkedPaper(name, final_url)])
    parser = _PageParser(final_url)
    parser.feed(_decode(data))
    parser.close()
    parser.end_block()
    meta = parser.meta
    title = _short(meta.get("og:title") or parser.title or meta.get("citation_title") or "", 300)
    papers = _distinct(parser.papers)
    own = _paper_at(url) or _paper_at(final_url)
    if own is None and (pdf := meta.get("citation_pdf_url")):
        address = urljoin(final_url, pdf)
        own = _paper_at(address) or LinkedPaper("", address)
    if own is not None:
        # The page is about this one paper.
        named = _short(meta.get("citation_title") or title, MAX_LABEL) or own.label or own.link
        others = [paper for paper in papers if paper.link.lower() != own.link.lower()]
        papers = [LinkedPaper(named, own.link, own.arxiv_id, own.doi), *others]
    return WebPage(
        title=title or None,
        site=_short(meta.get("og:site_name", ""), 120) or None,
        description=_short(meta.get("og:description") or meta.get("description") or "", 500),
        papers=papers[:MAX_PAPERS],
        authors=_authors(meta),
        year=_year(meta),
    )


def _authors(meta: dict[str, str]) -> list[str]:
    """Who the page says wrote it. Some sites give the address of a profile, which is no name."""
    for name in ("citation_author", "author", "article:author", "dc.creator"):
        value = _short(meta.get(name, ""), 200)
        if value and "://" not in value and not value.startswith("@"):
            names = re.split(r"\s*;\s*|\s+(?:and|&)\s+", re.sub(r"(?i)^by\s+", "", value))
            return [name for name in names if name]
    return []


def _year(meta: dict[str, str]) -> int | None:
    for name in ("article:published_time", "citation_publication_date", "date", "dc.date"):
        if match := re.search(r"\b(?:1[5-9]|20)\d{2}\b", meta.get(name, "")):
            return int(match.group())
    return None


def _decode(data: bytes) -> str:
    try:
        # A page that was cut off may end within a letter, which is no reason to doubt UTF-8.
        return codecs.getincrementaldecoder("utf-8")().decode(data)
    except UnicodeDecodeError:
        named = _META_CHARSET.search(data[:4096])
        try:
            return data.decode(named.group(1).decode() if named else "cp1252", errors="replace")
        except LookupError:
            return data.decode("cp1252", errors="replace")


def _short(text: str, limit: int) -> str:
    text = re.sub(r"\s+", " ", text.replace("\x00", "")).strip()
    if len(text) <= limit:
        return text
    return text[: limit - 1].rsplit(" ", 1)[0].rstrip(" ,;:") + "…"


def _file_name(url: str) -> str:
    parsed = urlparse(url)
    return _short(unquote(parsed.path.rstrip("/").rsplit("/", 1)[-1]), MAX_LABEL) or parsed.netloc


def _paper_at(url: str) -> LinkedPaper | None:
    """The paper an address leads to, when the address alone says that it does."""
    try:
        parsed = parse_link(url)
    except (UnsupportedLinkError, ValueError):
        return None
    if parsed.value.startswith(_ARXIV_DOI):
        parsed = ParsedLink(LinkKind.ARXIV, parsed.value.removeprefix(_ARXIV_DOI))
    if parsed.kind is LinkKind.ARXIV:
        return LinkedPaper(
            f"arXiv:{parsed.value}", f"https://arxiv.org/abs/{parsed.value}", arxiv_id=parsed.value
        )
    if parsed.kind is LinkKind.DOI:
        return LinkedPaper(parsed.value, f"https://doi.org/{parsed.value}", doi=parsed.value)
    if urlparse(url).path.lower().endswith(".pdf"):
        return LinkedPaper(_file_name(url), url.split("#")[0])
    return None


def _distinct(papers: list[LinkedPaper]) -> list[LinkedPaper]:
    """Each paper once, where it comes first, by the fullest name the page has for it: a list of
    references often spells out what the text calls "Vaswani et al."."""
    found: dict[str, LinkedPaper] = {}
    for paper in papers:
        known = found.get(paper.link.lower())
        if known is None or len(paper.label) > len(known.label):
            found[paper.link.lower()] = paper
    return list(found.values())


class _PageParser(HTMLParser):
    def __init__(self, base: str) -> None:
        super().__init__()
        self._base = base
        self.title = ""
        self.meta: dict[str, str] = {}
        self.papers: list[LinkedPaper] = []
        self._in_title = False
        self._hidden = 0
        self._items = 0
        self._block: list[str] = []
        # Papers linked in this block, with the link's own text.
        self._found: list[tuple[LinkedPaper, str]] = []
        self._link: LinkedPaper | None = None
        self._link_text: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, Any]]) -> None:
        values = {name: value or "" for name, value in attrs}
        if tag in _HIDDEN:
            self._hidden += 1
        elif tag == "title" and not self._hidden and not self.title:
            self._in_title = True
        elif tag == "meta":
            name = (values.get("property") or values.get("name") or "").lower()
            if name and values.get("content", "").strip():
                self.meta.setdefault(name, values["content"])
        elif tag == "a":
            self._end_link()
            try:
                self._link = _paper_at(urljoin(self._base, values.get("href", "").strip()))
            except ValueError:
                self._link = None
        elif tag == "br":
            self._block.append(" ")
        elif tag in _BLOCKS:
            self.end_block()
            self._items += tag in _ITEMS

    def handle_endtag(self, tag: str) -> None:
        if tag in _HIDDEN:
            self._hidden = max(0, self._hidden - 1)
        elif tag == "title":
            self._in_title = False
        elif tag == "a":
            self._end_link()
        elif tag in _BLOCKS:
            self.end_block()
            if tag in _ITEMS:
                self._items = max(0, self._items - 1)
            elif tag in _LISTS:
                self._items = 0

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, Any]]) -> None:
        self.handle_starttag(tag, attrs)
        if tag in _HIDDEN:
            self.handle_endtag(tag)

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self.title += data
        elif not self._hidden:
            self._block.append(data)
            if self._link:
                self._link_text.append(data)

    def _end_link(self) -> None:
        if self._link:
            text = _short("".join(self._link_text), MAX_LABEL)
            self._found.append((self._link, text))
            if self._link_text and _VAGUE.match(text):
                del self._block[-len(self._link_text) :]  # "[pdf]" is no part of a paper's name
        self._link = None
        self._link_text = []

    def end_block(self) -> None:
        self._end_link()
        found, self._found = self._found, []
        around = re.sub(r"\[\s*\]|\(\s*\)", "", "".join(self._block))
        around = _ENTRY_NUMBER.sub("", _short(around, MAX_LABEL + 10))
        self._block = []
        if not found:
            return
        named = [(paper, text) for paper, text in found if not _VAGUE.match(text)]
        if named:
            # "Attention Is All You Need [pdf] [doi]" in a list is one paper, not three.
            rest = [] if self._items else [(p, p.label) for p, t in found if _VAGUE.match(t)]
        elif self._items or len({paper.link for paper, _ in found}) == 1:
            best = min((p for p, _ in found), key=lambda p: (not p.arxiv_id, not p.doi))
            says_more = len(around) > 12 and not _VAGUE.match(around)
            rest = [(best, around if says_more else best.label)]
        else:
            rest = [(paper, paper.label) for paper, _ in found]
        for paper, label in [*named, *rest]:
            self.papers.append(
                LinkedPaper(_short(label, MAX_LABEL), paper.link, paper.arxiv_id, paper.doi)
            )
