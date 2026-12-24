import asyncio

from app.ai.base import PaperContext
from app.ai.demo_explainer import DemoExplainer
from app.check_ai import page_png, report, run_checks
from tests.conftest import PAPER_PAGES
from tests.pdf_factory import make_pdf


def test_report_covers_every_feature_and_flags_wrong_answers() -> None:
    pages = [(n, "\n".join(lines)) for n, lines in enumerate(PAPER_PAGES, 1)]
    paper = PaperContext("check", "A Paper", ["Ada"], pages)
    results = asyncio.run(run_checks(DemoExplainer(), paper, b"", lambda _: None))
    text = report(results, "demo", {})
    assert len(results) == 18
    assert "FAIL: says 28.4" in text  # the demo can't know the real paper's numbers


def test_page_png() -> None:
    assert page_png(make_pdf(PAPER_PAGES), 1).startswith(b"\x89PNG\r\n\x1a\n")
