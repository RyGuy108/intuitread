"""Ways to answer a question that ``app.compare_savings`` holds against each other.

They live here, and not behind switches in the app. The one that Ryan chose is Saving.COMPLETE.
"""

from typing import Any

from app.ai.anthropic_explainer import AnthropicExplainer
from app.ai.hosted_explainer import OUTPUT_SCHEMA
from app.ai.prompts import COMPLETE_ANSWER, REASONS_GIVEN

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
    """The rules of Saving.COMPLETE, with the paper as it is."""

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


class SmallReader(Complete):
    """The smallest model reads the whole paper, with its usual thinking."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs | {"reader_model": kwargs["screen_model"]})

    @property
    def answer_rules(self) -> str:
        return f"{COMPLETE_ANSWER}\n\n{REASONS_GIVEN}"
