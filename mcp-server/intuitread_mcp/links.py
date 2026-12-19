"""Recognise arXiv IDs and DOIs, so the same paper is not added twice."""

import re
from urllib.parse import unquote

_ARXIV_NEW = r"\d{4}\.\d{4,5}"
_ARXIV_OLD = r"[a-z\-]+(?:\.[A-Z]{2})?/\d{7}"
_ARXIV = re.compile(
    rf"(?:^(?:arxiv:)?|arxiv\.org/(?:abs|pdf|html)/)({_ARXIV_NEW}|{_ARXIV_OLD})(?:v\d+)?",
    re.IGNORECASE,
)
_DOI = re.compile(r"(10\.\d{4,9}/\S+)", re.IGNORECASE)


def arxiv_id(link: str) -> str | None:
    match = _ARXIV.search(link.strip())
    return match.group(1).lower() if match else None


def doi(link: str) -> str | None:
    value = unquote(link.strip())
    if "arxiv.org" in value.lower():
        return None
    match = _DOI.search(value)
    return match.group(1).rstrip(".").lower() if match else None


def same_paper(link: str, paper: dict[str, object]) -> bool:
    wanted_arxiv, wanted_doi = arxiv_id(link), doi(link)
    have_arxiv, have_doi = paper.get("arxiv_id"), paper.get("doi")
    if wanted_arxiv and isinstance(have_arxiv, str):
        return re.sub(r"v\d+$", "", have_arxiv.lower()) == wanted_arxiv
    if wanted_doi and isinstance(have_doi, str):
        return have_doi.lower() == wanted_doi
    source = paper.get("source_url")
    return isinstance(source, str) and source.strip() == link.strip()
