from app.services.evidence_validator import comparable_text, is_cut_short, validate_quotes

PAGES = [
    (1, "We intro-\nduce a ﬁne-grained method.\nIt uses “global” tokens."),
    (2, "Results improve by 3.2 points on\nSQuAD over the baseline."),
]


def test_normalizes_pdf_artifacts() -> None:
    assert comparable_text("ﬁne  grained\n") == "fine grained"
    assert comparable_text("intro-\nduce") == "introduce"


def test_validates_quotes_and_assigns_pages() -> None:
    result = validate_quotes(
        PAGES,
        [
            "We introduce a fine-grained method.",
            'It uses "global" tokens.',
            "Results improve by 3.2 points on SQuAD",
            "Results improve by 5 points",
            "short",
            "We introduce a fine-grained method.",  # duplicate is dropped silently
        ],
    )
    assert [(c.quote, c.page_number) for c in result.citations] == [
        ("We introduce a fine-grained method.", 1),
        ('It uses "global" tokens.', 1),
        ("Results improve by 3.2 points on SQuAD", 2),
    ]
    assert result.rejected == ("Results improve by 5 points", "short")


def test_quote_across_page_break() -> None:
    result = validate_quotes(PAGES, ["uses “global” tokens. Results improve"])
    assert result.citations[0].page_number == 1


def test_hyphens_in_words_are_ignored_but_not_between_numbers() -> None:
    pages = [(1, "Uses self-\nattention with 1-\ndimensional input over 3-5 layers in total.")]
    ok = validate_quotes(pages, ["Uses self-attention with 1-dimensional input"])
    assert len(ok.citations) == 1
    assert validate_quotes(pages, ["dimensional input over 35 layers in total"]).rejected


BREAK = [
    (6, "Self-attention layers are faster than recurrent layers when the sequence\n6"),
    (7, "length n is smaller than the representation dimensionality d. Another sentence.\n7"),
]


def test_a_quote_cut_at_a_page_break_is_completed_with_both_pages() -> None:
    for quote in (
        "Self-attention layers are faster than recurrent layers when the sequence",
        "Self-attention layers are faster than recurrent layers",  # stops before its condition
        "length n is smaller than the representation dimensionality d",
    ):
        (found,) = validate_quotes(BREAK, [quote]).citations
        assert found.quote.rstrip(".") == (
            "Self-attention layers are faster than recurrent layers when the sequence "
            "length n is smaller than the representation dimensionality d"
        ), quote
        assert (found.page_number, found.page_end, found.pages) == (6, 7, "pp. 6-7")
    both = validate_quotes(BREAK, [BREAK[0][1][:-2], "length n is smaller than the representation"])
    assert len(both.citations) == 1  # two halves of one sentence are one quote


def test_a_quote_is_not_joined_to_something_that_does_not_continue_it() -> None:
    pages = [
        (1, "The model is trained for twelve hours on eight machines."),
        (2, "Results improve on every task."),
        (3, "During inference, we"),
        (4, "Table 4: Results of parsing. Model WSJ 23 F1\n88.3 90.4"),
    ]
    whole = validate_quotes(pages, ["The model is trained for twelve hours on eight machines"])
    assert whole.citations[0].page_end is None
    assert not is_cut_short("The model is trained for twelve hours.")
    assert is_cut_short("faster than recurrent layers when the sequence")


def test_a_running_head_and_page_number_do_not_break_a_sentence() -> None:
    pages = [
        (1, "Sparse Attention\nFirst page text that ends here.\n1"),
        (2, "Sparse Attention\nThe cost of attention grows with the square of\n2"),
        (3, "Sparse Attention\nthe number of tokens in the input. More text follows.\n3"),
        (4, "Sparse Attention\nThe end of the paper.\n4"),
    ]
    (found,) = validate_quotes(pages, ["The cost of attention grows with the square of"]).citations
    assert found.quote == (
        "The cost of attention grows with the square of the number of tokens in the input."
    )
    assert found.pages == "pp. 2-3"


def test_a_quote_matches_whether_or_not_it_marks_a_power() -> None:
    marked = [(1, "The strain reached 1.0 x 10^-21 at its peak.")]
    plain = [(1, "The strain reached 1.0 x 10\u221221 at its peak.")]

    for pages in (marked, plain):
        for quote in ("The strain reached 1.0 x 10^-21 at", "The strain reached 1.0 x 10-21 at"):
            assert not validate_quotes(pages, [quote]).rejected
    pages = [(1, "Every edge may touch at most 2^{k/48} other edges.")]
    for quote in ("touch at most 2^{k/48} other", "touch at most 2k/48 other"):
        assert not validate_quotes(pages, [quote]).rejected
