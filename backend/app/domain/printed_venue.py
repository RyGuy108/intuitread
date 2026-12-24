"""Where a paper on arXiv was published, when the paper itself says so.

arXiv lists a journal reference or DOI only if an author adds one, and conferences such as NeurIPS
and ICLR register no DOIs at all, so a well-known conference paper looks like an unpublished
preprint. Its first page usually says otherwise ("31st Conference on Neural Information Processing
Systems (NIPS 2017)"), and so may the authors' comment on arXiv ("Accepted at NeurIPS 2020").
Statements that the paper is only submitted or under review do not count.
"""

import re

from app.domain.paper import PaperMetadata
from app.domain.venue import ACL, EMNLP, NAACL, NEURIPS, proceedings_volume

# Conferences by the short name printed on papers, as their proceedings are cited.
CONFERENCES = {
    "NIPS": NEURIPS,
    "NEURIPS": NEURIPS,
    "ICLR": "International Conference on Learning Representations",
    "ICML": "International Conference on Machine Learning",
    "CVPR": "IEEE/CVF Conference on Computer Vision and Pattern Recognition",
    "ICCV": "IEEE/CVF International Conference on Computer Vision",
    "ECCV": "European Conference on Computer Vision",
    "ACL": ACL,
    "EMNLP": EMNLP,
    "NAACL": NAACL,
    "AAAI": "AAAI Conference on Artificial Intelligence",
    "IJCAI": "International Joint Conference on Artificial Intelligence",
    "AISTATS": "International Conference on Artificial Intelligence and Statistics",
    "UAI": "Conference on Uncertainty in Artificial Intelligence",
    "KDD": "ACM SIGKDD Conference on Knowledge Discovery and Data Mining",
    "SIGIR": "International ACM SIGIR Conference on Research and Development in "
    "Information Retrieval",
    "COLM": "Conference on Language Modeling",
    "COLT": "Conference on Learning Theory",
    "CORL": "Conference on Robot Learning",
}
_NAMES = "|".join(CONFERENCES)
_YEAR = r"(?P<year>(?:19|20)\d\d)"

_PRINTED = (
    # NeurIPS: "34th Conference on Neural Information Processing Systems (NeurIPS 2020), Vancouver"
    re.compile(
        rf"\b\d+(?:st|nd|rd|th) (?P<name>Conference on [^().]{{5,120}}) \((?P<short>\w+) {_YEAR}\)"
    ),
    # ICLR and COLM
    re.compile(rf"\bPublished as a conference paper at (?P<short>[A-Za-z]+) {_YEAR}\b"),
    # ICML: "Proceedings of the 37th International Conference on Machine Learning, Online, PMLR
    # 119, 2020."
    re.compile(
        r"\bProceedings of the \d+\s?(?:st|nd|rd|th) (?P<name>[^,.;]{10,150}),"
        rf"(?P<rest>[^;]{{0,100}}?)\b{_YEAR}\b"
    ),
)
# The volume of the Proceedings of Machine Learning Research an ICML paper is in.
_SERIES = re.compile(r"\b(?:PMLR|JMLR: W&CP)(?: volume)? (\d+)\b")
_COMMENT = re.compile(
    r"\b(?:accepted|published|to appear|appeared|appears|presented)\b[^.;,]{0,40}?\b"
    rf"(?P<short>{_NAMES})(?:[ ']| '?)?{_YEAR}\b",
    re.IGNORECASE,
)
_NOT_YET = re.compile(r"(?i)\b(?:submitted|under review|workshop|withdrawn|not accepted)\b")


def with_printed_venue(record: PaperMetadata, first_page: str) -> PaperMetadata:
    """``record`` with the conference its first page names, when it has no venue of its own."""
    if record.venue or record.doi or not record.arxiv_id:
        return record
    text = " ".join(first_page.split())
    for pattern in _PRINTED:
        for match in pattern.finditer(text):
            if _NOT_YET.search(text[max(0, match.start() - 60) : match.end() + 30]):
                continue
            found = _published_in(record, match.groupdict())
            if found is not None:
                return found
    return record


def with_comment_venue(record: PaperMetadata, comment: str) -> PaperMetadata:
    """``record`` with the conference the authors' arXiv comment says accepted it."""
    if record.venue or record.doi or _NOT_YET.search(comment):
        return record
    match = _COMMENT.search(" ".join(comment.split()))
    return (_published_in(record, match.groupdict()) if match else None) or record


def _published_in(record: PaperMetadata, found: dict[str, str | None]) -> PaperMetadata | None:
    year = int(found["year"] or 0)
    # A year far from the preprint's belongs to some other paper that page one mentions.
    if record.year is not None and not record.year - 1 <= year <= record.year + 2:
        return None
    short, name = found.get("short") or "", found.get("name") or ""
    venue = CONFERENCES.get(short.upper()) or name or short
    series = _SERIES.search(found.get("rest") or "")
    return record.model_copy(
        update={
            "venue": venue[:300],
            "year": year,
            "entry_type": "paper-conference",
            "volume": series.group(1) if series else proceedings_volume(venue, year),
        }
    )
