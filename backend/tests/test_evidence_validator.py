from app.services.evidence_validator import comparable_text, validate_quotes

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
