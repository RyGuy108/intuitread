from typing import Any

from app.db.models import Notebook
from app.services.notebook_markdown import CitedWork, NotebookLinks, notebook_items
from app.services.notebooks import plain_text, uses_of
from app.services.notebooks import written as read_by_ai
from app.services.notion_blocks import blocks_of

PAPER = "a" * 32
SOURCE = "b" * 32
WORKS = {
    PAPER: CitedWork(
        "Attention", ["Ashish Vaswani", "Noam Shazeer", "X Y"], 2017, None, None, None
    ),
    SOURCE: CitedWork("Guide", ["van Dyk, Jo"], None, None, None, "https://a.org/x (1)"),
}


def text(value: str, *marks: dict[str, Any]) -> dict[str, Any]:
    return {"type": "text", "text": value, "marks": list(marks)}


BOOKS = {"d" * 32: "Methods, renamed"}


def block(kind: str, /, *content: dict[str, Any], **attrs: Any) -> dict[str, Any]:
    return {"type": kind, "attrs": attrs, "content": list(content)}


def para(*content: dict[str, Any] | str) -> dict[str, Any]:
    return block("paragraph", *(text(each) if isinstance(each, str) else each for each in content))


def written(*blocks: dict[str, Any], rich: bool = True, numbered: bool = False) -> list[str]:
    notebook = Notebook(
        id="c" * 32,
        title="My  chapter",
        content={"type": "doc", "content": list(blocks)},
        numbered=numbered,
    )
    links = NotebookLinks(
        "http://app", WORKS, frozenset({PAPER}), lambda _, words: f"[[Note|{words}]]", BOOKS, rich
    )
    return [i.markdown for i in notebook_items(notebook, links, [], front_matter=True)]


def test_writing_keeps_its_looks_and_its_own_signs() -> None:
    bold = {"type": "bold"}
    link = {"type": "link", "attrs": {"href": "https://a.org/b c"}}
    items = written(
        block("heading", text("Results"), level=1),
        para("It is ", text("bold ", bold), "and costs $5 [[x]] ", text("here", link)),
        para(),
        para("- not a list", {"type": "hardBreak"}, "1. nor this"),
        block(
            "bulletList",
            block("listItem", para("one"), block("orderedList", block("listItem", para("in")))),
            block("listItem", para("two")),
        ),
        block("codeBlock", text("a = `x`\n\nb"), language="python"),
        block("blockMath", latex="x^2"),
        block("blockquote", para("said"), para("twice")),
    )
    assert 'title: "My chapter"' in items[0] and f'intuitread_id: "{"c" * 32}"' in items[0]
    assert items[1:] == [
        "# My chapter",
        "## Results",
        "It is **bold** and costs \\$5 \\[[x]] [here](https://a.org/b%20c)",
        "\\- not a list  \n1\\. nor this",
        "- one\n  1. in\n- two",
        "```python\na = `x`\n\nb\n```",
        "$$\nx^2\n$$",
        "> said\n>\n> twice",
    ]
    # Notion takes it all.
    kinds = [each["type"] for item in items[2:] for each in blocks_of(item)]
    assert kinds == [
        *["heading_2", "paragraph", "paragraph", "bulleted_list_item", "numbered_list_item"],
        *["bulleted_list_item", "code", "equation", "quote", "quote"],
    ]


def test_lists_to_tick_and_what_is_only_layout() -> None:
    items = written(
        block("contents"),
        block(
            "taskList",
            block("taskItem", para("read it"), checked=True),
            block("taskItem", para("write"), block("bulletList", block("listItem", para("in")))),
        ),
        block("pageBreak"),
        para(text("red", {"type": "ink", "attrs": {"name": "red"}})),
    )
    assert items[2:] == ["- [x] read it\n- [ ] write\n  - in", "red"]


def test_what_came_from_a_paper_leads_back_to_it() -> None:
    cited = {"paperId": PAPER, "page": 3, "quote": "the words", "showPage": True}
    page = f"http://app/papers/{PAPER}?page=3&quote=the%20words"
    gone = {"title": "Lost", "authors": ["Ann Lee", "Bo Ek"], "year": 2001, "doi": "10.1/x"}
    items = written(
        block("passage", **cited),
        para("As ", block("citation", **cited, narrative=True), " say"),
        para(block("citation", **{**cited, "showPage": False})),
        para(block("citation", sourceId=SOURCE)),
        para(block("citation", paperId="d" * 32, page=2, showPage=True, work=gone)),
        block("figure", **{**cited, "quote": None}, label="Figure 1", caption="Speed"),
    )[2:]
    assert items == [
        f"> the words ([[Note|Vaswani et al., 2017]], [p. 3]({page}))",
        f"As [[Note|Vaswani et al.]] (2017, [p. 3]({page})) say",
        "([[Note|Vaswani et al., 2017]])",
        "([van Dyk](https://a.org/x%20%281%29))",
        "([Lee and Ek, 2001](https://doi.org/10.1/x), p. 2)",
        f"*Figure 1: Speed* ([[Note|Vaswani et al., 2017]], "
        f"[p. 3](http://app/papers/{PAPER}?page=3))",
    ]


def test_tables() -> None:
    table = block(
        "table",
        block("tableRow", block("tableHeader", para("a|b")), block("tableHeader", para("c"))),
        block("tableRow", block("tableCell", para("1")), block("tableCell", para())),
    )
    assert written(table)[2:] == ["| a\\|b | c |\n| --- | --- |\n| 1 |   |"]
    assert written(table, rich=False)[2:] == ["a\\|b · c  \n1 · –"]


def test_pictures_and_raised_and_lowered_words() -> None:
    line = para("x", text("2", {"type": "superscript"}), "a", text("i", {"type": "subscript"}))
    picture = block("image", imageId="1", alt="", caption="My plot")
    assert written(line, picture)[2:] == ["x<sup>2</sup>a<sub>i</sub>", "*My plot*"]
    assert written(line, rich=False)[2:] == ["x^2a\\_i"]


def test_a_document_nested_too_deep_is_still_written() -> None:
    inside = para("deep")
    for _ in range(5000):
        inside = block("blockquote", inside)
    assert "deep" in written(inside)[2]


def test_a_link_to_a_notebook_has_its_name_as_it_is_now() -> None:
    there = block("notebookLink", notebookId="d" * 32, title="Methods", heading="Sam*pling")
    gone = block("notebookLink", notebookId="e" * 32, title="Old ideas", heading=None)
    assert written(para("See ", there, " and ", gone, "."))[2:] == [
        f"See [Methods, renamed › Sam\\*pling](http://app/notebooks/{'d' * 32}) and Old ideas."
    ]


def test_footnotes_are_numbered_and_listed_last() -> None:
    notes = [block("footnote", text="First *one*"), block("footnote", text="Second")]
    lines = [para("It works", notes[0], "."), para("So", notes[1], ".")]
    assert written(*lines)[2:] == [
        "It works[^1].",
        "So[^2].",
        "[^1]: First \\*one\\*",
        "[^2]: Second",
    ]
    assert written(*lines, rich=False)[-1] == "^2 Second"


def test_figures_tables_and_equations_have_numbers_where_they_are_wanted() -> None:
    from_paper = {"paperId": PAPER, "page": 2, "caption": "Table 3: Scores"}
    cell = block("tableCell", block("image", caption="In a cell"), para("x"))
    blocks = [
        block("image", caption="Mine"),
        block("figure", label="Table 3", **from_paper),
        block("table", block("tableRow", cell), caption="Scores"),
        block("image", caption=""),
        block("blockMath", latex="a=b"),
        block("blockMath", latex="c=d \\tag{7}"),
        para("See ", block("ownRef", label="Figure 2"), "."),
    ]
    plain = "\n".join(written(*blocks))
    assert "*Mine*" in plain and "Figure 1" not in plain
    items = "\n".join(written(*blocks, numbered=True))
    for expected in (
        "*Figure 1. Mine*",
        "*Table 1. Table 3: Scores*",
        "*Table 2. Scores*",
        "*Figure 2*",
        "a=b\n$$\n\n(1)",
        "See Figure 2.",
    ):
        assert expected in items
    assert "(2)" not in items


def test_an_argument_outline_is_its_claim_and_its_groups_by_name() -> None:
    passage = {"paperId": PAPER, "page": 3, "quote": "It works."}
    outline = block(
        "argument",
        para("Noise ", text("helps", {"type": "bold"})),
        block("argumentGroup", block("passage", **passage), para("So I think."), side="supports"),
        block("argumentGroup", block("figure", label="", caption="Mine"), side="unsure"),
        folded=True,
    )
    [item] = written(outline, numbered=True)[2:]
    assert item.split("\n\n") == [
        "**Noise** **helps**",
        "*Supports*",
        "> It works. ([[Note|Vaswani et al., 2017]], "
        f"[p. 3](http://app/papers/{PAPER}?page=3&quote=It%20works.))",
        "So I think.",
        "*Unsure*",
        "*Figure 1. Mine*",
    ]
    document = {"type": "doc", "content": [outline]}
    assert plain_text(document) == "Noise helps It works. So I think."
    assert read_by_ai(document, {PAPER: 1})[:3] == [
        "Noise helps",
        "(Supports:)",
        "> It works. [P1, p. 3]",
    ]
    assert [use.page for use in uses_of(document, PAPER)] == [3]
    notion = [each["type"] for each in blocks_of(item)]
    assert notion == ["paragraph", "paragraph", "quote", "paragraph", "paragraph", "paragraph"]


def test_theorems_are_numbered_and_what_is_suggested_to_go_is_gone() -> None:
    gone = {"type": "suggestDelete", "attrs": {"at": "2027-01-01"}}
    blocks = [
        block("statement", para("A set is open."), kind="Definition", title=""),
        block("statement", para("It holds."), para("Always."), kind="Theorem", title="Main"),
        block("statement", para("Clear."), kind="Proof", title=""),
        para("Kept ", text("dropped ", gone), text("added", {"type": "suggestAdd"})),
        para(text("all of it", gone)),
    ]
    assert written(*blocks)[2:] == [
        "**Definition 1.** A set is open.",
        "**Theorem 1 (Main).** It holds.\n\nAlways.",
        "**Proof.** Clear.",
        "Kept added",
    ]
    document = block("doc", *blocks)
    assert "dropped" not in plain_text(document)
    assert not any("dropped" in each for each in read_by_ai(document, {}))
