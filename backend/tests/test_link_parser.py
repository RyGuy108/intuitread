import pytest

from app.services.link_parser import LinkKind, UnsupportedLinkError, parse_link


@pytest.mark.parametrize(
    ("raw", "kind", "value"),
    [
        ("2401.12345", LinkKind.ARXIV, "2401.12345"),
        ("arXiv:2401.12345v3", LinkKind.ARXIV, "2401.12345"),
        ("https://arxiv.org/abs/2401.12345v2", LinkKind.ARXIV, "2401.12345"),
        ("https://arxiv.org/pdf/2401.12345.pdf", LinkKind.ARXIV, "2401.12345"),
        ("https://arxiv.org/abs/hep-th/9901001", LinkKind.ARXIV, "hep-th/9901001"),
        ("10.1038/nature14539", LinkKind.DOI, "10.1038/nature14539"),
        ("doi:10.1145/3065386.", LinkKind.DOI, "10.1145/3065386"),
        ("https://doi.org/10.1038/NATURE14539", LinkKind.DOI, "10.1038/nature14539"),
        ("https://example.edu/papers/x.pdf", LinkKind.PDF_URL, "https://example.edu/papers/x.pdf"),
    ],
)
def test_parse_link(raw: str, kind: LinkKind, value: str) -> None:
    parsed = parse_link(raw)
    assert (parsed.kind, parsed.value) == (kind, value)


@pytest.mark.parametrize(
    "raw", ["", "attention is all you need", "ftp://x.org/a.pdf", "http://[::1"]
)
def test_rejects_unknown(raw: str) -> None:
    with pytest.raises(UnsupportedLinkError):
        parse_link(raw)
