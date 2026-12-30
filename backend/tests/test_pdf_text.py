import asyncio
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest

from app.providers.arxiv import ArxivProvider
from app.services.evidence_validator import validate_quotes
from app.services.importer import LinkImporter
from app.services.pdf_fetcher import PdfFetcher
from app.services.pdf_text import InvalidPdfError, clean_pages, extract_pdf, guess_title
from tests.pdf_factory import make_pdf

STAMP = "arXiv:2608.00001v2 [cs.CL] 3 Aug 2026"
FEED = """<feed xmlns="http://www.w3.org/2005/Atom"><entry>
<id>http://arxiv.org/abs/2608.00001v2</id><title>{title}</title>
<published>2026-08-01T00:00:00Z</published><summary>About.</summary>
<author><name>Ada Researcher</name></author></entry></feed>"""


def test_mends_words_split_over_two_lines() -> None:
    pages = clean_pages(
        [
            "A representa\x02tion model. We pre\x02train it. "
            "English\x02to-German. 1\x02dimensional.",
            "We pre-train again and again.",
        ]
    )
    assert pages[0] == (
        "A representation model. We pre-train it. English-to-German. 1-dimensional."
    )
    assert clean_pages(pages) == pages


def test_quote_of_a_split_word_is_found() -> None:
    pages = [(1, clean_pages(["We introduce a language representa\x02tion model called BERT."])[0])]
    quote = "We introduce a language representation model called BERT."
    assert validate_quotes(pages, [quote]).citations[0].quote == quote


def test_drops_the_arxiv_stamp_but_keeps_references() -> None:
    reference = "arXiv:1607.06450, 2016."
    pages = clean_pages([f"Masks some of the\n{STAMP}", f"tokens.\n{reference}\n{STAMP}"])
    assert pages[0] == "Masks some of the"
    assert reference in pages[1]


def test_title_skips_the_stamp() -> None:
    extracted = extract_pdf(make_pdf([[STAMP, "Sparse Attention for Long Documents", "Text."]]))
    assert extracted.arxiv_id == "2608.00001"
    assert guess_title(extracted, "x") == "Sparse Attention for Long Documents"


def _identify(data: bytes, handler: httpx.MockTransport) -> object:
    async def run() -> object:
        async with httpx.AsyncClient(transport=handler, base_url="https://arxiv.test") as http:
            return await LinkImporter(
                arxiv=ArxivProvider(http, max_attempts=1),
                openalex=None,
                fetcher=PdfFetcher(http, max_bytes=1000),
                arxiv_pdf_base_url="https://arxiv.test",
            ).identify(data)

    return asyncio.run(run())


def test_identify_uses_arxiv_record_only_when_the_title_matches() -> None:
    stamped = make_pdf([["Sparse Attention for Long Documents", "By Ada.", STAMP]])
    plain = make_pdf([["Sparse Attention for Long Documents", "By Ada."]])

    def answer(title: str) -> httpx.MockTransport:
        return httpx.MockTransport(lambda _: httpx.Response(200, text=FEED.format(title=title)))

    found = _identify(stamped, answer("Sparse Attention for Long Documents"))
    assert found is not None and found.authors == ("Ada Researcher",)  # type: ignore[attr-defined]
    assert _identify(stamped, answer("Another Paper")) is None
    # Without the stamp the title is searched for, and only the same title counts.
    assert _identify(plain, answer("Sparse Attention for Long Documents")) is not None
    assert _identify(plain, answer("Sparse Attention for Short Documents")) is None
    down = httpx.MockTransport(lambda _: httpx.Response(503))
    assert _identify(stamped, down) is None


def test_a_power_is_told_from_the_number_it_stands_on() -> None:
    page = " ".join(
        extract_pdf(
            make_pdf(
                [
                    [
                        "The strain is 1.0 x 10{^-21} and the sky area is 600 deg{^2} wide.",
                        "Sorting takes O(n{^2}) steps, for a rate of 12 Gpc{^-3} yr{^-1} in all.",
                    ]
                ]
            )
        )
        .pages[0]
        .split()
    )

    assert "1.0 x 10^-21 and the sky area is 600 deg^2 wide" in page
    assert "O(n^2) steps, for a rate of 12 Gpc^-3 yr^-1 in all" in page


def test_a_power_with_letters_in_it_is_told_from_what_follows_it() -> None:
    lines = [
        "The threshold went from 2{^k/48} by way of 2{^k} to 2{^k-1} or (1-e){^n} in all.",
        "Of the 2{^n}strings, e{^4m} are left, and x{^t+1} is next.",
    ]

    page = " ".join(extract_pdf(make_pdf([lines])).pages[0].split())

    assert "from 2^{k/48} by way of 2^k to 2^{k-1} or (1-e)^n in all" in page
    assert "Of the 2^{n}strings, e^4m are left, and x^{t+1} is next" in page


def test_raised_letters_that_are_no_power_are_left_alone() -> None:
    lines = [
        "Jane Good{^a} and others{^b,c} came 1{^st} and 2{^nd} of 10{^th} in 0.91{^d} hours.",
        "Column (3){^h} and a list 5{^a,b} stay the same.",
    ]

    page = " ".join(extract_pdf(make_pdf([lines])).pages[0].split())

    assert "^" not in page


def test_raised_numbers_that_point_elsewhere_are_left_alone() -> None:
    lines = [
        "Jane Good{^1} and others{^2,3} found this in 1999{^4} and again.{^5}",
        "The charge of Ca{^2+} and plain numbers such as 1021 stay the same.",
    ]

    page = " ".join(extract_pdf(make_pdf([lines])).pages[0].split())

    assert "^" not in page
    assert "Jane Good1 and others2,3 found this in 19994 and again.5" in page


def test_the_same_words_with_and_without_a_power_mark_the_right_place() -> None:
    page = " ".join(
        extract_pdf(make_pdf([["A code of 105 is not 10{^5} and a code of 105."]])).pages[0].split()
    )

    assert "A code of 105 is not 10^5 and a code of 105." in page


def test_a_pdf_with_stray_bytes_before_it_is_read() -> None:
    assert extract_pdf(b"\r\n" + make_pdf([["A paper about reading"]])).pages


def test_a_damaged_pdf_is_named_as_such() -> None:
    with pytest.raises(InvalidPdfError, match="damaged"):
        extract_pdf(b"%PDF-1.4\n")


def test_pdfs_can_be_read_at_the_same_time() -> None:
    data = make_pdf([[f"Line {n} of a page about reading"] * 20 for n in range(20)])
    with ThreadPoolExecutor(4) as pool:
        read = list(pool.map(extract_pdf, [data] * 12))
    assert all(each == read[0] for each in read)
