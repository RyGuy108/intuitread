"""Ways to spend less on AI, each behind a switch of its own.

Those in ``ACCEPTED`` are on to begin with. None of the others changes anything until it is switched
on, under AI model in the app or with ``AI_SAVINGS`` in .env, so that each can be compared with
today's answers first (``python -m app.compare_savings``). What is chosen in the app is kept in
``<storage>/settings/savings.json`` and holds from then on.
"""

import logging
from collections.abc import Iterable
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path

from pydantic import BaseModel, ValidationError

from app.ai.private_file import write_private

logger = logging.getLogger(__name__)


class Saving(StrEnum):
    FIVE_MINUTES = "five-minutes"
    THINK_HARDER = "think-harder"
    LOW_EFFORT = "low-effort"
    DRAFT_CHECK = "draft-check"
    MAP_PICKS = "map-picks"
    OVERNIGHT = "overnight"
    PASSAGES_FIRST = "passages-first"
    REUSE = "reuse"
    # Not savings on today's first answers: they are here to be checked in the same way.
    PLAIN_TERMS = "plain-terms"
    AT_ONCE = "at-once"
    COMPLETE = "complete"


@dataclass(frozen=True)
class SavingInfo:
    # Its number in the list of ideas that Ryan chose from.
    number: int
    title: str
    change: str
    # What to do in the app to see it, and what would show that it makes answers worse.
    try_it: str
    watch_for: str


SAVINGS: dict[Saving, SavingInfo] = {
    Saving.FIVE_MINUTES: SavingInfo(
        3,
        "Save the paper for five minutes at a time",
        "The saved copy lasts five minutes, renewed about every four while you are reading, "
        "instead of an hour. Answers are the same.",
        "Read for ten minutes, asking a question now and then. Credits used on the Overview tab "
        "should show the paper loaded once.",
        "Answers start more slowly after a pause of over ten minutes.",
    ),
    Saving.THINK_HARDER: SavingInfo(
        4,
        "Think harder on the reading model",
        "Think harder uses the reading model with more thinking, on the copy of the paper that is "
        "already saved, instead of loading the paper into the strongest model.",
        "Ask for a derivation or a worked number with Think harder, once with this off and once "
        "with it on.",
        "A wrong step in the maths, or a hidden assumption it no longer points out.",
    ),
    Saving.LOW_EFFORT: SavingInfo(
        6,
        "Less thinking for the summary",
        "The summary is written with low effort instead of medium. The Guide stays as it is.",
        "Write the summary of a hard paper with this off, then press Refresh with it on.",
        "Wrong numbers, a result told without its condition, or terms left unexplained.",
    ),
    Saving.DRAFT_CHECK: SavingInfo(
        8,
        "Draft check: the small model takes the clear claims",
        "The smallest model checks every claim first. Only those it is sure are supported keep its "
        "verdict; everything else goes to the reading model as now.",
        "Check a draft in which you changed one number and dropped one condition on purpose.",
        "A changed claim that comes back as supported.",
    ),
    Saving.MAP_PICKS: SavingInfo(
        9,
        "Pick map papers and group themes on the reading model",
        "The reading model picks the papers of a reading map and groups a review into themes, "
        "instead of the strongest one.",
        "Make a reading map on a topic you know well.",
        "A core paper missing, a poor reading order, or themes that overlap.",
    ),
    Saving.OVERNIGHT: SavingInfo(
        11,
        "Overnight reviews at half price",
        "A new review can be sent to run overnight. The same models do the same work, for half the "
        "price, whenever Claude has room (within a day). Claude only.",
        "Start a review with Run overnight, close the app and open it again later.",
        "A review that is not done a day later.",
    ),
    Saving.PASSAGES_FIRST: SavingInfo(
        15,
        "Show matching passages before asking the AI",
        "While you type a question, the paper's own closest passages appear above the box, free. "
        "You can jump to one instead of asking.",
        "Type a question about a definition or a number and see whether a passage settles it.",
        "Passages that get in the way or have nothing to do with the question.",
    ),
    Saving.REUSE: SavingInfo(
        18,
        "Reuse the answer to the same question",
        "A question you already asked about a paper, word for word and with the same settings, "
        "shows the saved answer, marked as such. Ask again gets a new one.",
        "Ask the same question twice, then press Ask again. Then ask it at another level.",
        "An old answer to a question that meant something else this time.",
    ),
    Saving.PLAIN_TERMS: SavingInfo(
        28,
        "Clearer answers: explain every term, at every level",
        "Not a saving. Answers and explanations start in everyday words and say what each term, "
        "symbol and named result means where it first appears, at Expert too. They get a little "
        "longer, so they cost slightly more.",
        "Set the level to Expert and ask for a derivation, then give the answer to someone "
        "outside the field.",
        "A step or condition that went missing, a wrong explanation of a term, or explanations "
        "that get in an expert's way.",
    ),
    Saving.AT_ONCE: SavingInfo(
        33,
        "Answer at once from the whole paper, except for calculations",
        "The reading model has the whole paper, as it does now, but starts writing at once. A "
        "question that asks for a calculation, a derivation or a proof, or that holds two or more "
        "numbers, gets as much thinking as now.",
        "Ask what the authors argue, how far to trust it, and what the paper says against it.",
        "A claim that the paper doesn't make, a condition left out, or an answer that contradicts "
        "itself.",
    ),
    Saving.COMPLETE: SavingInfo(
        37,
        "More complete answers",
        "Not a saving. Answers keep every fact of the paper that bears on the question, and say "
        "who did what. They are about a quarter longer, so they take longer and cost more. The "
        "paper is sent in slightly fewer tokens: its list of references loses journals, pages and "
        "further authors. Questions that need a calculation are answered as before.",
        "Ask what a paper found and how far to trust it, and compare the answer with the paper.",
        "Facts that don't bear on the question, or a question about a journal or page number in "
        "the list of references that it can't answer.",
    ),
}


# Checked and accepted by Ryan: on unless AI_SAVINGS or a choice in the app says otherwise.
ACCEPTED = (
    Saving.FIVE_MINUTES,
    Saving.THINK_HARDER,
    Saving.LOW_EFFORT,
    Saving.DRAFT_CHECK,
    Saving.MAP_PICKS,
    Saving.OVERNIGHT,
    Saving.PLAIN_TERMS,
    Saving.AT_ONCE,
    Saving.COMPLETE,
)


class SavedSavings(BaseModel):
    on: list[str] = []


def parse_savings(names: Iterable[str]) -> frozenset[Saving]:
    """The savings that these names stand for. "all" is every one; unknown names are skipped."""
    found: set[Saving] = set()
    for name in (n.strip().lower() for n in names):
        if name == "all":
            found.update(Saving)
        elif name in set(Saving):
            found.add(Saving(name))
        elif name:
            logger.warning("savings.unknown", extra={"saving": name})
    return frozenset(found)


class Savings:
    """The savings that are on. Everything that uses them holds this one object, so a switch works
    from the next request on."""

    def __init__(self, on: Iterable[Saving] = (), path: Path | None = None) -> None:
        self._path = path
        self._on = self._load() if path is not None and path.exists() else frozenset(on)

    def __contains__(self, saving: object) -> bool:
        return saving in self._on

    @property
    def on(self) -> list[Saving]:
        return [saving for saving in Saving if saving in self._on]

    def _load(self) -> frozenset[Saving]:
        assert self._path is not None
        try:
            saved = SavedSavings.model_validate_json(self._path.read_text(encoding="utf-8"))
        except (OSError, ValidationError):
            logger.warning("savings.unreadable", exc_info=True)
            return frozenset()  # today's answers are the safe choice
        return parse_savings(saved.on)

    def choose(self, on: Iterable[Saving]) -> None:
        chosen = frozenset(on)
        if self._path is not None:
            saved = SavedSavings(on=[s.value for s in Saving if s in chosen])
            write_private(self._path, saved.model_dump_json(indent=2))
        self._on = chosen
