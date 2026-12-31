"""Files and addresses made to cause trouble: they are read quickly or refused."""

import io
import time
import zipfile

import pytest
from fastapi.testclient import TestClient

from app.domain.search_text import search_text
from app.services.accounts import AccountError, tidy_email
from app.services.code_repo import CodeFile, about_text, definitions
from app.services.library_search import definition, reference_list
from app.services.mailboxes import is_throwaway, mailbox_of
from app.services.manuscript import UnreadableDraftError, read_draft, take_apart
from app.services.paper_links import _sentence
from app.services.passages import opening, question_passages
from app.services.pdf_text import clean_pages
from app.services.references import read_references, without_citations

SIZE = 100_000
WORD = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


@pytest.mark.parametrize(
    "unit",
    [" ", "\n", "\n ", "a", "A", "1", "[", "<", "(", "$", "<!--", "![", "[a](", "Aa, ", "https://a"]
    + ["\\cite{", "a* ", "int ", "Aa 2017 ", "a-", "`a"],
)
def test_text_that_repeats_without_end_is_read_quickly(unit: str) -> None:
    """Patterns that try every start against every end would take minutes on these, and nobody
    else would be answered meanwhile."""
    text = (unit * SIZE)[:SIZE]
    line = text[:290]
    started = time.process_time()
    page = clean_pages([text])[0]
    search_text(text)
    reference_list(page, False)
    read_references([page])
    without_citations(page)
    opening(text)
    question_passages([(1, page)], "attention model", max_chars=2000)
    definition("attention").search(page)
    _sentence(text, SIZE // 2)
    take_apart(text, [])
    about_text(text)
    definitions(CodeFile("a.c", "C", f"{line}!\n" * 5))
    # A second or two here; without the limits, minutes for one of them.
    assert time.process_time() - started < 20


def test_real_text_is_left_as_it_is() -> None:
    page = "We pre-train the model.\n\n  1. Introduction\n" + "\u6ce8\u610f" * 400
    assert clean_pages([page]) == [page]


@pytest.mark.parametrize(
    ("line", "name"),
    [
        ("static inline int *next(struct node *n) {", "next"),
        ("template <class T> std::vector<T> sorted(std::vector<T> v)", "sorted"),
        ("int main(void)", "main"),
        ("  unsigned long long  count(int a,", "count"),
        ("void Net::forward(const Tensor& x) {", "Net::forward"),
        ("call(x) {", None),
        ("x 3 foo(", None),
        ("int next(int a);", None),
    ],
)
def test_where_a_c_function_starts(line: str, name: str | None) -> None:
    found = definitions(CodeFile("a.cpp", "C++", line))
    assert found[0].name == (name or "a")


def _docx(xml: str | bytes) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        archive.writestr("word/document.xml", xml)
    return out.getvalue()


@pytest.mark.parametrize("encoding", ["utf-8", "utf-16"])
def test_a_word_file_can_not_name_other_files(encoding: str) -> None:
    space = " " * 3000
    xml = (
        f'<?xml version="1.0"?>{space}<!DOCTYPE d [<!ENTITY x SYSTEM "file:///etc/passwd">]>'
        f'<d xmlns:w="{WORD[1:-1]}"><w:p><w:t>&x; is here</w:t></w:p></d>'
    )
    with pytest.raises(UnreadableDraftError):
        read_draft("a.docx", _docx(xml.encode(encoding)))


def test_a_word_file_nested_without_end_is_refused() -> None:
    with pytest.raises(UnreadableDraftError):
        read_draft("a.docx", _docx("<a>" * 20_000 + "</a>" * 20_000))


def test_one_address_is_written_one_way() -> None:
    assert tidy_email("Ada@\uff47mail.com") == "ada@gmail.com"
    assert tidy_email("mi\u212ae@example.org") == "mike@example.org"
    assert tidy_email("j\u00fcrgen@m\u00fcller.de") == "j\u00fcrgen@m\u00fcller.de"
    assert mailbox_of("a.da+2@\uff47mail.com") == mailbox_of("ada@gmail.com")
    assert is_throwaway("ada@m\uff41ilinator.com")
    # Written once, an address stays as it is.
    for code in range(0x110000):
        try:
            once = tidy_email(f"a{chr(code)}@example.org")
        except AccountError:
            continue
        assert tidy_email(once) == once


@pytest.mark.parametrize(
    "email", ["ada\u200b@gmail.com", "ada\x00@x.org", "ada@x.org\x7f", "ada@mailinator.com."]
)
def test_an_address_with_unseen_characters_is_refused(email: str) -> None:
    with pytest.raises(AccountError):
        tidy_email(email)


def test_answers_are_not_kept_by_a_shared_cache(client: TestClient) -> None:
    answer = client.get("/api/v1/papers", headers={"X-Request-ID": "caf\u00e9".encode("latin-1")})
    assert answer.status_code == 200
    assert "private" in answer.headers["cache-control"]
