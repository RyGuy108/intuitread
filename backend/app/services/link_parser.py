import re
from dataclasses import dataclass
from enum import StrEnum
from urllib.parse import unquote, urlparse


class LinkKind(StrEnum):
    ARXIV = "arxiv"
    DOI = "doi"
    PDF_URL = "pdf_url"


@dataclass(frozen=True)
class ParsedLink:
    kind: LinkKind
    value: str


class UnsupportedLinkError(ValueError):
    pass


_ARXIV_NEW = r"\d{4}\.\d{4,5}(?:v\d+)?"
_ARXIV_OLD = r"[a-z\-]+(?:\.[A-Z]{2})?/\d{7}(?:v\d+)?"
_ARXIV_ID = re.compile(rf"^(?:arxiv:)?({_ARXIV_NEW}|{_ARXIV_OLD})$", re.IGNORECASE)
_ARXIV_URL = re.compile(
    rf"arxiv\.org/(?:abs|pdf|html)/({_ARXIV_NEW}|{_ARXIV_OLD})(?:\.pdf)?", re.IGNORECASE
)
_DOI = re.compile(r"(10\.\d{4,9}/\S+)", re.IGNORECASE)


def parse_link(raw: str) -> ParsedLink:
    """Work out what a pasted reference is: an arXiv ID or URL, a DOI, or a direct PDF link."""
    value = raw.strip()
    if not value:
        raise UnsupportedLinkError("paste an arXiv link, a DOI, or a link to a PDF")
    if match := _ARXIV_ID.match(value):
        return ParsedLink(LinkKind.ARXIV, _strip_version(match.group(1)))
    if match := _ARXIV_URL.search(value):
        return ParsedLink(LinkKind.ARXIV, _strip_version(match.group(1)))
    try:
        parsed = urlparse(value)
    except ValueError as error:  # such as half an IPv6 address
        raise UnsupportedLinkError("paste an arXiv link, a DOI, or a link to a PDF") from error
    is_doi_host = parsed.netloc.lower() in {"doi.org", "dx.doi.org", "www.doi.org"}
    if value.lower().startswith("doi:") or is_doi_host or (not parsed.scheme and _DOI.match(value)):
        match = _DOI.search(unquote(value))
        if match:
            return ParsedLink(LinkKind.DOI, match.group(1).rstrip(".").lower())
    if parsed.scheme in {"http", "https"} and parsed.netloc:
        return ParsedLink(LinkKind.PDF_URL, value)
    raise UnsupportedLinkError("paste an arXiv link, a DOI, or a link to a PDF")


def arxiv_id_of(raw: str | None) -> str | None:
    """The arXiv ID that ``raw`` is, without its version, or None when it is anything else."""
    match = _ARXIV_ID.match((raw or "").strip())
    return _strip_version(match.group(1)) if match else None


def _strip_version(arxiv_id: str) -> str:
    return re.sub(r"v\d+$", "", arxiv_id)
