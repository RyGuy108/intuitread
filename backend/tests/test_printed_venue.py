import pytest

from app.domain.paper import PaperMetadata
from app.domain.printed_venue import with_comment_venue, with_printed_venue


def paper(year: int = 2017, **details: str) -> PaperMetadata:
    return PaperMetadata(
        title="T", year=year, arxiv_id="1706.03762", entry_type="article", **details
    )


@pytest.mark.parametrize(
    ("year", "line", "venue", "published"),
    [
        (
            2017,
            "31st Conference on Neural Information Processing Systems (NIPS 2017), Long\nBeach.",
            "Advances in Neural Information Processing Systems",
            2017,
        ),
        (
            2020,
            "Published as a conference paper at ICLR 2021",
            "International Conference on Learning Representations",
            2021,
        ),
        (
            2020,
            "Proceedings of the 37 th International Conference on Machine\nLearning, Online, "
            "PMLR 119, 2020. Copyright 2020 by the author(s).",
            "International Conference on Machine Learning",
            2020,
        ),
    ],
)
def test_reads_the_conference_from_page_one(
    year: int, line: str, venue: str, published: int
) -> None:
    found = with_printed_venue(paper(year), f"A Title\nAbstract text.\n{line}")
    assert (found.venue, found.year, found.entry_type) == (venue, published, "paper-conference")


@pytest.mark.parametrize(
    "line",
    [
        "Submitted to 31st Conference on Neural Information Processing Systems (NIPS 2017).",
        "Under review as a conference paper at ICLR 2018",
        "Workshop on Things, 31st Conference on Neural Information Processing Systems (NIPS 2017)",
        "as in the 20th Conference on Neural Information Processing Systems (NIPS 2006)",
        "Preprint. Under review.",
    ],
)
def test_ignores_what_is_not_a_statement_of_publication(line: str) -> None:
    assert with_printed_venue(paper(), line).venue is None


def test_a_known_venue_or_doi_stands() -> None:
    line = "Published as a conference paper at ICLR 2017"
    assert with_printed_venue(paper(venue="Nature"), line).venue == "Nature"
    assert with_printed_venue(paper(doi="10.1/x"), line).venue is None


def test_reads_the_authors_comment() -> None:
    accepted = with_comment_venue(paper(2020), "Accepted at NeurIPS 2020")
    assert accepted.venue == "Advances in Neural Information Processing Systems"
    for comment in ("Submitted to NeurIPS 2020", "Accepted at a NeurIPS 2020 workshop", "9 pages"):
        assert with_comment_venue(paper(2020), comment).venue is None
