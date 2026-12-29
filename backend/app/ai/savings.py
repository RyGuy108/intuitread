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
    LIST_CHAT = "list-chat"
    AFTER_BREAK = "after-break"
    FIVE_MINUTES = "five-minutes"
    THINK_HARDER = "think-harder"
    APPENDIX = "appendix"
    LOW_EFFORT = "low-effort"
    DRAFT_CHECK = "draft-check"
    MAP_PICKS = "map-picks"
    OVERNIGHT = "overnight"
    PASSAGES_FIRST = "passages-first"
    SHORT_ANSWERS = "short-answers"
    SENTENCE_NUMBERS = "sentence-numbers"
    REUSE = "reuse"
    SHORT_RULES = "short-rules"
    # Not savings on today's first answers: they are here to be checked in the same way.
    PLAIN_TERMS = "plain-terms"
    PLAIN_BRIEF = "plain-brief"
    PAGE_PICKS = "page-picks"
    QUICK = "quick-answers"
    CLOSE_RATINGS = "close-ratings"
    AT_ONCE = "at-once"
    VISIT = "visit"
    FOCUSED = "focused"
    ANSWER_CHECK = "answer-check"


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
    Saving.LIST_CHAT: SavingInfo(
        1,
        "Cheaper chat in reviews and maps",
        "The reading model answers in place of the strongest one, and gets the abstracts that fit "
        "the question instead of all of them. It can ask for others by number.",
        "Open a finished review and ask which three papers to read first and why, then ask how two "
        "papers that share no words disagree.",
        "It misses a paper that belongs, or describes a paper from its title alone.",
    ),
    Saving.AFTER_BREAK: SavingInfo(
        2,
        "After a break, answer from the matching passages",
        "The first question after the saved copy has gone is answered from the passages that match "
        "it. The whole paper is loaded when those don't settle it, or on a second question.",
        "Ask something, leave the paper for longer than its copy is saved, come back and ask about "
        "a detail. Then ask what the paper's weakest assumption is.",
        "It says the paper doesn't cover something it does cover, or leaves out a condition stated "
        "elsewhere.",
    ),
    Saving.FIVE_MINUTES: SavingInfo(
        3,
        "Save the paper for five minutes at a time",
        "The saved copy lasts five minutes, renewed about every four while you are reading, "
        "instead of an hour. Answers are the same.",
        "Read for ten minutes, asking a question now and then. The AI cost on the Overview tab "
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
    Saving.APPENDIX: SavingInfo(
        5,
        "Load a long appendix only when it is needed",
        "The appendix after the references is left out of the saved copy. The AI is told what is "
        "in it, and it is added when a question needs it.",
        "On a paper with proofs in its appendix, ask how a theorem is proved, then ask for the "
        "training settings or constants given only there.",
        '"The paper doesn\'t say" about something that is in the appendix.',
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
    Saving.SHORT_ANSWERS: SavingInfo(
        16,
        "Shorter answers, with More detail on a click",
        "Answers in the chat aim for about 120 words. Conditions, limits and the steps of a "
        "calculation stay. A button asks for the long version.",
        "Ask how the method works, read the short answer, then press More detail.",
        "A short answer that you could not follow, or that dropped a condition.",
    ),
    Saving.SENTENCE_NUMBERS: SavingInfo(
        17,
        "Quote by sentence number",
        "The AI names the sentences it relies on by number, and the app fills in the paper's exact "
        "words, instead of the AI copying them out.",
        "Ask a few questions and click the quotes under each answer.",
        "A quote that doesn't support the answer, or that is only part of a sentence.",
    ),
    Saving.REUSE: SavingInfo(
        18,
        "Reuse the answer to the same question",
        "A question you already asked about a paper, word for word and with the same settings, "
        "shows the saved answer, marked as such. Ask again gets a new one.",
        "Ask the same question twice, then press Ask again. Then ask it at another level.",
        "An old answer to a question that meant something else this time.",
    ),
    Saving.SHORT_RULES: SavingInfo(
        22,
        "Shorter standing instructions",
        "The instructions sent with every paper are cut to about half.",
        "Ask for a derivation and for something the paper does not cover.",
        "Outside knowledge told as the paper's, missing quotes, or unexplained terms.",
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
    Saving.PLAIN_BRIEF: SavingInfo(
        29,
        "Clearer answers in about 300 words",
        "As 28, but answers in the chat aim for about 300 words, so that they arrive sooner and "
        "cost less. Side points and repetition go; steps, conditions and explanations stay. More "
        "detail asks for the long version.",
        "Ask what two sides of a debate disagree about, or for a derivation, once with this off "
        "and once with it on.",
        "A step of the reasoning, a condition or one side of an argument that went missing.",
    ),
    Saving.PAGE_PICKS: SavingInfo(
        30,
        "The small model finds the passages, the reading model answers from them",
        "For each question the smallest model goes through the whole paper and picks the passages "
        "that bear on it. The reading model then writes the answer from those, as in 29 and with "
        "less thinking, and can ask for more passages or for the whole paper. Think harder still "
        "reads the whole paper.",
        "Ask about a detail in an appendix, for a derivation, and what the paper's weakest "
        "assumption is.",
        "It says the paper doesn't cover something it does, misses a condition stated elsewhere, "
        "or gets a step of a calculation wrong.",
    ),
    Saving.QUICK: SavingInfo(
        31,
        "Answer without thinking first, except for calculations",
        "As 30, with more passages the first time and quotes by sentence number, but the reading "
        "model starts writing at once. When the small model sees that a question needs a "
        "calculation, a derivation or a proof, the reading model thinks as much as it does now.",
        "Ask what a term means, what the authors argue and how far to trust it, and then for a "
        "worked number.",
        "A wrong number or step, an answer that contradicts itself, or one that is shallower "
        "than before.",
    ),
    Saving.CLOSE_RATINGS: SavingInfo(
        32,
        "Rate a review's best abstracts on the reading model",
        "The abstracts that the small model rates highest are rated again by the reading model "
        "instead of the strongest one.",
        "Run a quick review on a topic you know well, once with this off and once with it on.",
        "A paper that belongs among the relevant ones and is listed as only related, or the "
        "other way round.",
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
    # Costs a little more, and is here to be checked in the same way.
    Saving.ANSWER_CHECK: SavingInfo(
        34,
        "Check each answer against the paper",
        "While you read an answer, the smallest model looks up every number, comparison and "
        "reason in it in the whole paper, one by one. What it doubts goes to the reading model, "
        "which looks it up and puts right only what is wrong. Meant for use with 33.",
        "Ask about the numbers in a table, and what causes what.",
        "A sentence that was right and changed to a wrong one, or a long wait at the end.",
    ),
    Saving.VISIT: SavingInfo(
        35,
        "Send only the passages a question needs, and keep them for the next ones",
        "For each question the smallest model goes through the whole paper and picks the passages "
        "that bear on it. The reading model answers from those and from all that were picked "
        "earlier in the visit, which stay saved, so that every question adds only what is new. "
        "Answers are as long as now and start at once, except for calculations. The reading model "
        "can ask for more passages or for the whole paper.",
        "Ask four or five questions in a row about one paper, some about its limits.",
        "It says the paper doesn't cover something it does, or misses a condition stated "
        "elsewhere.",
    ),
    Saving.FOCUSED: SavingInfo(
        36,
        "Spend the words on the main findings, and explain whatever stays",
        "Answers give the paper's own main finding for each part of the question first, with its "
        "number and reason. Side remarks nobody asked for go, and with them the terms that they "
        "bring along. Every term, table and number that stays is explained where it stands. "
        "Calculations and proofs are answered as before, with every step.",
        "Ask what a paper found and how far to trust it, and read only the answer.",
        "A limit of the paper that you would have wanted to know, and that is no longer there.",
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
    Saving.FOCUSED,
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
