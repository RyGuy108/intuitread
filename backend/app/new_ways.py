"""Ways to answer a question that ``app.compare_savings`` holds against the one that is on.

They live here, and not behind switches in the app, until one of them has done better there.
"""

import re
from collections.abc import Sequence
from dataclasses import replace
from typing import Any

from app.ai.anthropic_explainer import AnthropicExplainer
from app.ai.base import PaperContext
from app.ai.hosted_explainer import OUTPUT_SCHEMA, Block, Keep
from app.ai.prompts import REASONS_GIVEN
from app.services.library_search import reference_list
from app.services.references import parse_reference, split_references

# As FOCUSED_ANSWER, which made answers clearer and dropped facts: it said to stop after the main
# finding and the strongest limit.
COMPLETE_ANSWER = (
    "Spend your words on what was asked, and leave out nothing that bears on it.\n"
    "- For each part of the question, give first the paper's own main finding on it, with its "
    "number and the reason the paper gives. Then give what someone needs in order to judge or use "
    "that finding, as far as the paper has it: the evidence, the conditions and limits, where an "
    "idea or a term comes from, and what the authors grant to the other side. A short sentence "
    "each is enough. When you are not sure whether a fact bears on the question, keep it.\n"
    "- Say exactly who did what: what these authors did themselves, what they took ready-made from "
    "earlier work, and what they only propose or suppose.\n"
    "- Leave out neighbouring results, and remarks of your own that nobody asked for. When the "
    "reader asks for a judgement, add your own only where it would change their mind, and only "
    "when you can name the exact line, table or equation of the paper that it rests on.\n"
    "- Save words on names, not on facts. Say a fact in plain words. Where the name of a method, "
    "test, dataset, symbol or label is needed, say in a few words what it is and what it is for, "
    "right there. Never list several of them by name alone.\n"
    "- Say what a number means for the question: which way is better, how large that is, and, "
    "for a coefficient or score, what it comes to in everyday units.\n"
    "- One new idea to a sentence. Say why each step follows from the one before it."
)
# Two fields, and two kinds of question. The papers are made up, so that nothing in them can be
# taken for a fact.
WORKED_EXAMPLES = """Two answers about other, made-up papers show the manner. Take nothing in them \
as a fact.
<examples>
<example>
Question: Does the reminder letter work, and how sure can we be?
Answer: Probably yes, a little: people who got a letter were somewhat more likely to come for \
their check-up. In the letter group 34% came, against 29% of those who got none, so about one \
extra visit for every 20 letters. The authors put this down to the date printed in the letter, \
because a version without a date did no better than no letter.

How sure this is: the clinics drew lots for who got a letter, so the two groups should have been \
alike to begin with. The range that fits the data (the 95% confidence interval) runs from 1 to 9 \
extra visits per 100 people, so the true effect could be very small. The authors also grant that \
all six clinics were in cities. They did not test the letter in the countryside; they only suppose \
it would work there. The wording of the letter was not theirs: they took it from an earlier trial.
</example>
<example>
Question: Why is their sorting method faster, and when is it not?
Answer: It is faster because it skips work that is already done: it first looks for stretches of \
the list that are in order, and only merges those. On lists that were nearly in order it needed \
0.8 seconds where the usual method needed 3.1, so about a quarter of the time.

On a list in random order there are no such stretches to find. The search for them is then wasted, \
and the method was 6% slower than the usual one. The authors say so themselves and advise it only \
where new items are added to a list that was sorted before. The merging step is an older \
method that they use unchanged; only the search for ordered stretches is new.
</example>
</examples>"""
QUOTES_FIRST = (
    "`quotes` comes before `answer` this time. Choose first the sentences of the paper that settle "
    "each part of the question, limits and conditions included, and then answer from them and "
    "from the text around them."
)


class Complete(AnthropicExplainer):
    """36, but it keeps every fact that bears on the question."""

    @property
    def answer_rules(self) -> str:
        return COMPLETE_ANSWER


class WithExamples(Complete):
    """The same, shown as well as told."""

    @property
    def answer_rules(self) -> str:
        return f"{COMPLETE_ANSWER}\n\n{WORKED_EXAMPLES}"


def _quotes_first(schema: dict[str, Any]) -> dict[str, Any]:
    names = ["organize", "quotes", *(n for n in schema["required"] if n not in _LED)]
    return schema | {
        "properties": {name: schema["properties"][name] for name in names},
        "required": names,
    }


_LED = ("organize", "quotes")


class QuotesFirst(Complete):
    """The model finds its evidence before it answers, for the same number of tokens."""

    output_schema = _quotes_first(OUTPUT_SCHEMA)

    @property
    def answer_rules(self) -> str:
        return f"{COMPLETE_ANSWER}\n\n{QUOTES_FIRST}"


class ShorterPaper(Complete):
    """The whole paper in fewer tokens."""

    def _paper_system(self, paper: PaperContext, keep: Keep) -> list[Block]:
        return super()._paper_system(replace(paper, pages=shorter(paper.pages)), keep)


class SmallReader(Complete):
    """The smallest model reads the whole paper, with its usual thinking."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs | {"reader_model": kwargs["screen_model"]})

    @property
    def answer_rules(self) -> str:
        return f"{COMPLETE_ANSWER}\n\n{REASONS_GIVEN}"


# A paper in fewer tokens --------------------------------------------------------------------------

# A longer one may have the start of an appendix in it.
MAX_REFERENCE = 700
_PROSE = re.compile(r"[a-z]{2,}")


def shorter(pages: Sequence[tuple[int, str]]) -> list[tuple[int, str]]:
    """The paper with nothing left out but the journals, pages, links and further authors in its
    list of references, and with its running text no longer broken into lines."""
    texts = [text for _, text in pages]
    regions: dict[int, tuple[int, int]] = {}
    continued = False
    for n, text in enumerate(texts):
        start, end = reference_list(text, continued)
        if start is not None:
            if not (continued and start == 0):
                regions = {}  # a later heading: the first was in the contents, or of one chapter
            regions[n] = (start, len(text) if end is None else end)
        continued = start is not None and end is None
    lines = [line.strip() for n, (a, b) in regions.items() for line in texts[n][a:b].splitlines()]
    entries = [_short_entry(text, key) for text, key in split_references([x for x in lines if x])]
    found = []
    for n, (number, text) in enumerate(pages):
        if n in regions:
            start, end = regions[n]
            listed = "\n".join(entries) if n == min(regions) else ""
            text = f"{_unbroken(text[:start])}\n{listed}\n{_unbroken(text[end:])}".strip()
        else:
            text = _unbroken(text)
        found.append((number, text))
    return found


def _short_entry(text: str, key: str | None) -> str:
    entry = parse_reference(text, key)
    label = f"[{key}] " if key else ""
    if len(text) > MAX_REFERENCE or not (entry.year and entry.byline and len(entry.title) >= 12):
        return label + text
    return f"{label}{entry.byline} {entry.year}. {entry.title}"


def _unbroken(text: str) -> str:
    """Lines of running text joined; tables, formulas and headings keep their lines."""
    lines = [line.rstrip() for line in text.splitlines()]
    lengths = sorted(len(line) for line in lines if line.strip())
    usual = lengths[len(lengths) * 3 // 4] if lengths else 0
    joined = ""
    for n, line in enumerate(lines):
        joined += line
        if n + 1 < len(lines):
            goes_on = len(line) >= 0.7 * usual and _is_prose(line) and _is_prose(lines[n + 1])
            joined += " " if goes_on else "\n"
    return joined


def _is_prose(line: str) -> bool:
    words = line.split()
    return bool(words) and len(_PROSE.findall(line)) >= max(1, 0.6 * len(words))
