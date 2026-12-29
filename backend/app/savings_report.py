"""The page that ``app.compare_savings`` writes: a table, and every pair of answers side by side.

One HTML file with everything in it but the typesetting of formulas, which comes from a CDN. The
answers are text from a model, so all of it is escaped. Verdicts stay in the reader's browser.
"""

import html
import re
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass

from app.ai.base import Level
from app.ai.hosted_models import name_of
from app.ai.savings import ACCEPTED, SAVINGS, Saving
from app.compare_savings import (
    AGAIN,
    AGAIN_LATER,
    AT_ONCE,
    AT_ONCE_BRIEF,
    BEFORE_LATER,
    BEFORE_TIMED,
    BRIEF,
    BRIEF_LATER,
    CLEARER,
    FOCUSED,
    FOCUSED_PLAN,
    HARD_NEW,
    HARD_TODAY,
    LATER,
    NOW,
    ON_NOW,
    PICKS,
    PICKS_MORE,
    PLAIN_AGAIN,
    PLAIN_SHORT,
    PLAIN_TIMED,
    QUICK,
    QUICK_OTHER,
    QUICK_SMALL,
    REASONED,
    TODAY,
    TODAY_LATER,
    TOGETHER,
    UNSEEN,
    VISIT,
    Answer,
    Arm,
    Asked,
    DraftRun,
    RatingRun,
    Results,
    Versus,
)
from app.savings_questions import DRAFT
from app.services.literature_review import RELATED, RELEVANT

LEVELS = {
    Level.HIGH_SCHOOL: "Novice",
    Level.UNDERGRAD: "Intermediate",
    Level.GRAD: "Advanced",
    Level.EXPERT: "Expert",
}
# How much worse than today's answers, whichever of the two is worse, still counts as the same.
FACTS_SLACK, FOLLOW_SLACK = 0.05, 0.10
FOLLOWED = ("all", "most")
KATEX = "https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/"
_MATHS = re.compile(r"\$\$.+?\$\$|\\\[.+?\\\]|\\\(.+?\\\)|\$[^$\n]+\$", re.S)
_BULLET = re.compile(r"^\s*(?:[-*\u2022]|\d+[.)])\s+")


def esc(text: object) -> str:
    return html.escape(str(text))


def prose(text: str) -> str:
    """The little Markdown that answers use, as HTML. Formulas are left for KaTeX."""
    kept: list[str] = []

    def keep(found: re.Match[str]) -> str:
        kept.append(found[0])
        return f"\0{len(kept) - 1}\0"

    parts: list[str] = []
    lines: list[str] = []
    kind = ""

    def inline(line: str) -> str:
        line = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", esc(line))
        return re.sub(r"`([^`]+)`", r"<code>\1</code>", line)

    def flush() -> None:
        nonlocal kind
        if lines and kind in ("ul", "ol"):
            items = "".join(f"<li>{inline(line)}</li>" for line in lines)
            parts.append(f"<{kind}>{items}</{kind}>")
        elif lines and kind == "table":
            rows = [[c.strip() for c in line.strip().strip("|").split("|")] for line in lines]
            rows = [row for row in rows if not all(re.fullmatch(r":?-+:?", c) for c in row)]
            cells = ("".join(f"<td>{inline(c)}</td>" for c in row) for row in rows)
            parts.append(f"<table>{''.join(f'<tr>{row}</tr>' for row in cells)}</table>")
        elif lines:
            parts.append(f"<p>{inline(' '.join(lines))}</p>")
        lines.clear()
        kind = ""

    for line in _MATHS.sub(keep, text.replace("\0", "")).split("\n"):
        heading = re.match(r"^#{1,6}\s+(.*)", line)
        if not line.strip():
            flush()
        elif heading:
            flush()
            parts.append(f"<h5>{inline(heading[1])}</h5>")
        elif bullet := _BULLET.match(line):
            now = "ol" if line.strip()[0].isdigit() else "ul"
            if kind != now:
                flush()
            kind = now
            lines.append(line[bullet.end() :])
        elif line.lstrip().startswith("|"):
            if kind != "table":
                flush()
            kind = "table"
            lines.append(line)
        elif kind in ("ul", "ol") and line.startswith(" "):
            lines[-1] += f" {line.strip()}"
        else:
            if kind:
                flush()
            lines.append(line.strip())
    flush()
    return re.sub("\0(\\d+)\0", lambda m: esc(kept[int(m[1])]), "".join(parts))


@dataclass
class Tally:
    """One arm over a set of questions."""

    questions: int = 0
    facts: int = 0
    right: int = 0
    wrong: int = 0
    mistakes: int = 0
    maths: int = 0
    judged: int = 0
    high_schooler: int = 0
    undergraduate: int = 0
    generic: int = 0
    dropped: int = 0
    first: float = 0.0
    later: float = 0.0
    words: int = 0

    @property
    def share(self) -> float:
        return self.right / self.facts if self.facts else 0.0

    def of(self, count: float) -> float:
        return count / self.questions if self.questions else 0.0

    def visit(self, questions: int = 5) -> float:
        """What a visit with so many questions costs."""
        return self.of(self.first + (questions - 1) * self.later)


def tally(asked: Iterable[Asked], arm: str) -> Tally:
    total = Tally()
    for one in asked:
        answer = one.answers[arm]
        total.questions += 1
        total.first += answer.first
        total.later += answer.later
        total.dropped += answer.dropped
        total.words += len(answer.text.split())
        if checked := one.checked.get(arm):
            # The judge may give a number twice, or one that is not on the list.
            verdicts = {fact.number: fact.verdict for fact in checked.facts}
            total.facts += len(one.ask.facts)
            for number in range(1, len(one.ask.facts) + 1):
                total.right += verdicts.get(number) == "right"
                total.wrong += verdicts.get(number) == "wrong"
            total.mistakes += len(checked.mistakes)
            total.maths += sum(m.kind == "maths" for m in checked.mistakes)
        if followed := one.followed.get(arm):
            total.judged += 1
            total.high_schooler += followed.high_schooler in FOLLOWED
            total.undergraduate += followed.undergraduate in FOLLOWED
            total.generic += followed.generic
    return total


def worse_in(new: Tally, usual: Sequence[Tally]) -> list[str]:
    """In what the new answers are worse than today's by more than today's differ among
    themselves. A pointer to where to look, no more."""
    found = []
    if new.share < min(t.share for t in usual) - FACTS_SLACK:
        found.append("fewer facts right")
    if new.mistakes > max(t.mistakes for t in usual) + max(1, round(0.1 * new.questions)):
        found.append("more mistakes")
    if new.wrong > max(t.wrong for t in usual) + 1:
        found.append("more facts told wrong")
    for name, words in (
        ("high_schooler", "harder for a high schooler"),
        ("undergraduate", "harder for an undergraduate"),
    ):
        lowest = min(getattr(t, name) / max(1, t.judged) for t in usual)
        if getattr(new, name) / max(1, new.judged) < lowest - FOLLOW_SLACK:
            found.append(words)
    if new.generic > max(t.generic for t in usual) + 1:
        found.append("more generic")
    return found


@dataclass(frozen=True)
class Side:
    """A way to answer, held against today's."""

    key: str
    title: str
    change: str
    today: str
    new: str
    again: str | None
    # What a reader would do, and what it costs with today's answers and the new ones.
    when: str
    cost: Callable[[Tally, Tally], tuple[float, float]]


def _visit(today: Tally, new: Tally) -> tuple[float, float]:
    return today.visit(), new.visit()


def _first(today: Tally, new: Tally) -> tuple[float, float]:
    return today.of(today.first), new.of(new.first)


def _hard(today: Tally, new: Tally) -> tuple[float, float]:
    # Today's loads the paper into the strongest model; the other reads the copy that is there.
    return today.of(today.first), new.of(new.later)


FIVE = "a visit with five questions"
SIDES = (
    (Saving.AFTER_BREAK, "the first question after a break", _first),
    (Saving.THINK_HARDER, "one Think harder question", _hard),
    (Saving.APPENDIX, FIVE, _visit),
    (Saving.SHORT_ANSWERS, FIVE, _visit),
    (Saving.SENTENCE_NUMBERS, FIVE, _visit),
    (Saving.SHORT_RULES, FIVE, _visit),
    (Saving.PLAIN_TERMS, FIVE, _visit),
    (Saving.LIST_CHAT, "five questions about one list", _visit),
)


def sides() -> list[Side]:
    made = []
    for saving, when, cost in SIDES:
        info, hard = SAVINGS[saving], saving is Saving.THINK_HARDER
        later = saving.value in {arm.name for arm in LATER}
        today, again = (TODAY_LATER, AGAIN_LATER) if later else (TODAY.name, AGAIN.name)
        made.append(
            Side(
                saving.value,
                f"{info.number}. {info.title}",
                info.change,
                HARD_TODAY.name if hard else today,
                HARD_NEW.name if hard else saving.value,
                None if hard else again,
                when,
                cost,
            )
        )
    made.append(
        Side(
            TOGETHER.name,
            "5, 16, 17 and 22 together",
            "The four savings that change an everyday answer, all on at once.",
            TODAY.name,
            TOGETHER.name,
            AGAIN.name,
            FIVE,
            _visit,
        )
    )
    made.append(
        Side(
            PLAIN_SHORT.name,
            "28 and 16 together",
            "Every term explained, in answers of about 120 words.",
            TODAY_LATER,
            PLAIN_SHORT.name,
            AGAIN_LATER,
            FIVE,
            _visit,
        )
    )
    brief, picks = SAVINGS[Saving.PLAIN_BRIEF], SAVINGS[Saving.PAGE_PICKS]
    quick = SAVINGS[Saving.QUICK]
    before = "Today is the answers before any saving or clearer answers were on."
    now = "Today is 28, the clearer answers in full that are on now."
    at_once = SAVINGS[Saving.AT_ONCE]
    timed = (
        (at_once, AT_ONCE.name, "", f"{at_once.change} {now}", NOW.name),
        (
            at_once,
            AT_ONCE_BRIEF.name,
            ", in about 300 words",
            f"The same together with 29, which is told to leave no main finding out. {now}",
            NOW.name,
        ),
        (quick, QUICK.name, "", f"{quick.change} {now}", PLAIN_AGAIN),
        (
            quick,
            QUICK_OTHER.name,
            ", on Sonnet 5.5",
            "The same, but Sonnet 5.5 writes the answers that need no calculation. Its thinking "
            f"can be turned off altogether, which Sonnet 5.6 does not allow. {now}",
            PLAIN_AGAIN,
        ),
        (
            quick,
            QUICK_SMALL.name,
            ", on Haiku 5.5",
            "The same, but the smallest model writes the answers that need no calculation, from "
            f"the passages it picked. {now}",
            PLAIN_AGAIN,
        ),
        (
            brief,
            BRIEF_LATER.name,
            ", told to leave no main finding out",
            f"{brief.change} It is also told to give the paper's main finding on each part of the "
            f"question, and the app checks its sums. {now}",
            PLAIN_AGAIN,
        ),
        (picks, PICKS.name, "", f"{picks.change} {before}", BEFORE_TIMED.name),
        (
            picks,
            PICKS_MORE.name,
            ", with the usual thinking",
            f"The same, but the reading model thinks as much as it does now. {before}",
            BEFORE_TIMED.name,
        ),
        (
            brief,
            BRIEF.name,
            "",
            f"{brief.change} Today is 28, the clearer answers in full that are on now.",
            PLAIN_TIMED.name,
        ),
    )
    visit = SAVINGS[Saving.VISIT]
    focused = SAVINGS[Saving.FOCUSED]
    made[:0] = (
        [
            Side(
                arm.name,
                f"{focused.number}. {focused.title}{more}",
                f"{focused.change} Today is 33, which is on now.",
                ON_NOW.name,
                arm.name,
                None,
                FIVE,
                _visit,
            )
            for arm, more in ((FOCUSED, ""), (FOCUSED_PLAN, ", with a short list first"))
        ]
        + [
            Side(
                VISIT.name,
                f"{visit.number}. {visit.title}",
                f"{visit.change} {now}",
                NOW.name,
                VISIT.name,
                None,
                FIVE,
                _visit,
            ),
            Side(
                REASONED.name,
                f"{at_once.number}, with the paper's own reasons",
                f"{at_once.change} It is told to give only the reasons that the paper gives. {now}",
                NOW.name,
                REASONED.name,
                None,
                FIVE,
                _visit,
            ),
        ]
        + [
            Side(new, f"{info.number}. {info.title}{more}", change, today, new, None, FIVE, _visit)
            for info, new, more, change, today in timed
        ]
    )
    return made


def with_all(asked: Sequence[Asked], side: Side) -> list[Asked]:
    """The questions that were answered every way this side needs."""
    needed = [name for name in (side.today, side.new, side.again) if name]
    return [a for a in asked if all(name in a.answers for name in needed)]


def _percent(count: float, whole: float) -> str:
    return f"{count / whole:.0%}" if whole else "not judged"


def _cells(total: Tally) -> str:
    return "".join(
        f"<td>{cell}</td>"
        for cell in (
            _percent(total.right, total.facts),
            f"{total.wrong}" if total.facts else "-",
            f"{total.mistakes} ({total.maths} maths)" if total.facts else "-",
            _percent(total.high_schooler, total.judged),
            _percent(total.undergraduate, total.judged),
            f"{total.generic}" if total.judged else "-",
            f"{total.of(total.words):.0f}",
            f"{total.dropped}",
        )
    )


def _less(today: float, new: float) -> str:
    change = f"{1 - new / today:.0%} less" if new <= today else f"{new / today - 1:.0%} more"
    return f"${today:.3f} to ${new:.3f}, <strong>{change}</strong>" if today else "-"


def _table(results: Results) -> str:
    head = (
        "<tr><th>Saving</th><th>Cost</th><th>Facts right</th><th>Facts wrong</th><th>Mistakes</th>"
        "<th>High schooler follows</th><th>Undergraduate follows</th><th>Generic</th>"
        "<th>Words</th><th>Quotes not in paper</th></tr>"
    )
    rows = []
    for side in sides():
        asked = with_all(_pool(results, side), side)
        if not asked:
            continue
        today, new = tally(asked, side.today), tally(asked, side.new)
        usual = [today, *([tally(asked, side.again)] if side.again else [])]
        cost = _less(*side.cost(today, new))
        if new.facts and new.judged:
            worse = worse_in(new, usual)
            mark = "bad" if worse else "good"
            said = f"Look closely: {', '.join(worse)}" if worse else "No worse in this test"
        else:
            mark, said = "", "Not judged yet"
        rows.append(
            f'<tbody><tr class="new"><td><a href="#{side.key}">{esc(side.title)}</a>'
            f'<div class="reading {mark}">{esc(said)}</div></td>'
            f'<td>{cost}<div class="muted">{side.when}, average of {len(asked)}</div></td>'
            f"{_cells(new)}</tr>"
            f'<tr class="muted"><td>Today</td><td></td>{_cells(today)}</tr>'
        )
        if side.again:
            rows.append(
                f'<tr class="muted"><td>Today, asked again</td><td></td>{_cells(usual[1])}</tr>'
            )
        rows.append("</tbody>")
    return f'<div class="wide"><table class="sums">{head}{"".join(rows)}</table></div>'


def _mean(numbers: Sequence[float]) -> str:
    return f"{sum(numbers) / len(numbers):.1f} s" if numbers else "-"


def _speed_table(pool: Sequence[Asked], arms: Sequence[tuple[str, str]]) -> str:
    """One row for each way, beside the first."""
    asked = [a for a in pool if all(name in a.answers for name, _ in arms)]
    if not asked:
        return ""
    rows = []
    before: tuple[float, float, float] | None = None
    for name, title in arms:
        answers = [a.answers[name] for a in asked]
        firsts = [a.first_word for a in answers if a.first_word is not None]
        total = tally(asked, name)
        now = (_average(firsts), _average([a.seconds for a in answers]), total.visit())
        before = before or now
        first_word, whole, visit = (
            f"{shown}{_beside(was, value)}"
            for shown, was, value in zip(
                (f"{now[0]:.1f} s", f"{now[1]:.1f} s", f"${now[2]:.3f}"), before, now, strict=True
            )
        )
        rows.append(
            f"<tr><td>{title}</td><td>{first_word}</td><td>{whole}</td>"
            f"<td>{max(a.seconds for a in answers):.1f} s</td><td>{visit}</td>"
            f"<td>{_percent(total.right, total.facts)}</td><td>{total.mistakes}</td>"
            f"<td>{_percent(total.high_schooler, total.judged)}</td>"
            f"<td>{total.of(total.words):.0f}</td></tr>"
        )
    return (
        f"<p>The same {len(asked)} questions, asked in each way at the same moment with the paper "
        "already loaded. The app shows an answer while it is written, so the first word is how "
        'long a reader looks at nothing.</p><div class="wide"><table><tr><th>Answers</th>'
        "<th>First word</th><th>Whole answer</th><th>Slowest</th><th>Five questions cost</th>"
        "<th>Facts right</th><th>Mistakes</th><th>High schooler follows</th><th>Words</th></tr>"
        f"{''.join(rows)}</table></div>"
    )


def _speed_section(results: Results) -> str:
    """Clearer answers and the draft check, by the clock."""
    arms = (
        (BEFORE_TIMED.name, "Without clearer answers"),
        (PLAIN_TIMED.name, "28, clearer answers in full (on now)"),
        (BRIEF.name, "29, clearer answers in about 300 words"),
        (PICKS.name, "30, from passages the small model picks"),
        (PICKS_MORE.name, "30, with the usual thinking"),
    )
    later = (
        (BEFORE_LATER.name, "Without clearer answers"),
        (BRIEF_LATER.name, "29, told to leave no main finding out"),
        (QUICK.name, "31, without thinking first"),
        (QUICK_OTHER.name, "31, on Sonnet 5.5"),
        (QUICK_SMALL.name, "31, on Haiku 5.5"),
    )
    last = (
        (NOW.name, "28, clearer answers in full (on now)"),
        (AT_ONCE.name, "33, at once from the whole paper"),
        (AT_ONCE_BRIEF.name, "33 with 29, in about 300 words"),
    )
    drafts = [
        f"<tr><td>{title}</td><td>{_mean([run.seconds for run in runs])}</td>"
        f"<td>{', '.join(f'{run.seconds:.1f} s' for run in runs)}</td></tr>"
        for title, runs in (
            ("Draft check, all on the reading model", results.draft_today),
            ("8, the small model first (on now)", results.draft_new),
        )
        if runs
    ]
    answered = "".join(_speed_table(results.asked, table) for table in (last, later, arms))
    if not answered and not drafts:
        return ""
    checked = (
        f"<p>One draft with {len(results.draft_claims)} claims, half of them wrong, which is "
        'harder on 8 than most drafts.</p><div class="wide"><table><tr><th>Draft check</th>'
        f"<th>Average</th><th>Each run</th></tr>{''.join(drafts)}</table></div>"
    )
    return (
        '<section class="saving" id="speed"><h2>How quick each one is</h2>'
        f"{answered}{checked if drafts else ''}</section>"
    )


def _left(results: Results, asked: Asked, arm: str) -> int:
    """How many mistakes are still in an answer after the check, by the judge's word."""
    mistakes = asked.checked[arm].mistakes if arm in asked.checked else []
    if not (settled := results.settled.get((asked.ask.question, arm))):
        return len(mistakes)
    fixed = {n for n in settled.fixed if 1 <= n <= len(mistakes)}
    return len(mistakes) - len(fixed) + len(settled.spoiled)


def _again_section(results: Results) -> str:
    """33 as it is now, and what the check leaves of its mistakes."""
    if not results.again:
        return ""
    arms = (
        (NOW.name, "28, clearer answers in full (on now)"),
        (REASONED.name, "33, with the paper's own reasons"),
    )
    name = REASONED.name
    proofs = [
        proof
        for asked in results.again
        if (proof := results.proofs.get((asked.ask.question, name)))
    ]
    today, new = tally(results.again, NOW.name), tally(results.again, name)
    left = sum(_left(results, asked, name) for asked in results.again)
    cost = _average([proof.cost for proof in proofs])
    listed = "".join(
        f"<li>{esc(title)}: {esc(asked.ask.question)}<br>{esc(m.claim)} <i>In truth:</i> "
        f"{esc(m.truth)}</li>"
        for asked in results.again
        for arm, title in arms
        if arm in asked.checked
        for m in asked.checked[arm].mistakes
    )
    return (
        '<section class="saving" id="reasons"><h2>33 with the paper\'s own reasons, and the check'
        "</h2><p>Every question that 33 answers in another way than now. Calculations are left "
        "out: they are answered as before.</p>"
        f"{_speed_table(results.again, arms)}"
        f"<p><b>Mistakes: {today.mistakes} now, {new.mistakes} with 33, {left} with 33 after the "
        f"check (34).</b> One check costs ${cost:.4f} and takes "
        f"{_mean([p.seconds for p in proofs])}, behind an answer that can already be read. With "
        f"it, five questions cost ${new.visit() + 5 * cost:.3f}, against ${today.visit():.3f} "
        f"now.</p>{f'<ul>{listed}</ul>' if listed else ''}</section>"
    )


_CLEARER = {
    ON_NOW.name: "As it is now (33)",
    FOCUSED.name: "36, to the point",
    FOCUSED_PLAN.name: "36, with a short list first",
}


def _clearer_tables(pool: Sequence[Asked], arms: Sequence[Arm]) -> str:
    """Speed, cost and quality of each way, and what went wrong in it."""
    rows, listed = [], []
    for arm in arms:
        name, total = arm.name, tally(pool, arm.name)
        followed = [asked.followed[name] for asked in pool if name in asked.followed]
        lost = _average([len(f.unexplained) for f in followed])
        rows.append(
            f"<tr><td>{_CLEARER[name]}</td><td>{total.right} of {total.facts}</td>"
            f"<td>{total.wrong}</td><td>{total.mistakes}</td><td>{lost:.1f}</td>"
            f"<td>{sum(f.high_schooler == 'all' for f in followed)}</td>"
            f"<td>{total.high_schooler} of {total.judged}</td>"
            f"<td>{sum(f.undergraduate == 'all' for f in followed)} of {len(followed)}</td></tr>"
        )
        for asked in pool:
            checked = asked.checked.get(name)
            if checked is None:
                continue
            verdicts = {fact.number: fact.verdict for fact in checked.facts}
            notes = [
                f"<b>Mistake</b> {esc(m.claim)} <i>In truth:</i> {esc(m.truth)}"
                for m in checked.mistakes
            ] + [
                f"<b>Left out or wrong</b> {esc(fact)}"
                for n, fact in enumerate(asked.ask.facts, 1)
                if verdicts.get(n) != "right"
            ]
            if notes:
                items = "".join(f"<li>{note}</li>" for note in notes)
                listed.append(f"<p>{_CLEARER[name]}: {esc(asked.ask.question)}</p><ul>{items}</ul>")
    return (
        f"{_speed_table(pool, [(arm.name, _CLEARER[arm.name]) for arm in arms])}"
        '<div class="wide"><table><tr><th>Answers</th><th>Facts right</th><th>Facts wrong</th>'
        "<th>Mistakes</th><th>Unexplained terms in each (at most 6 are listed)</th>"
        "<th>High schooler follows all</th><th>High schooler follows most or all</th>"
        f"<th>Undergraduate follows all</th></tr>{''.join(rows)}</table></div>"
        f"{''.join(listed)}"
    )


def _clearer_section(results: Results) -> str:
    """36: whether answers get better at no more cost or time."""
    if not results.clearer:
        return ""
    return (
        '<section class="saving" id="clearer"><h2>36, answers that keep to the point</h2>'
        "<p>Every question, calculations too, asked in each way at the same moment. Better means "
        "more facts, fewer mistakes and fewer unexplained terms, with no more time or cost.</p>"
        f"{_clearer_tables(results.clearer, CLEARER)}</section>"
    )


def _unseen_section(results: Results, ids: dict[tuple[int, str], str]) -> str:
    """36 on papers and questions that came after it."""
    if not results.unseen:
        return ""
    old, new = (arm.name for arm in UNSEEN)
    pairs = [
        _pair(
            ids[id(asked), new],
            asked.ask.question,
            f"{asked.subject}, {LEVELS[asked.ask.level]}. {asked.title}",
            ids[id(asked), old],
            ids[id(asked), new],
            _marks(asked, old) != _marks(asked, new),
        )
        for asked in results.unseen
    ]
    return (
        '<section class="saving" id="unseen"><h2>36 on new questions</h2>'
        "<p>These papers and questions were added after 36 was written and tried, so it can't "
        "have been fitted to them. None needs a calculation.</p>"
        f"{_clearer_tables(results.unseen, UNSEEN)}{''.join(pairs)}</section>"
    )


def _visit_section(results: Results) -> str:
    """35: every question again, each paper's as one visit."""
    if not results.visits:
        return ""
    quicker = [asked for asked in results.visits if REASONED.name in asked.answers]
    calculations = [asked for asked in results.visits if REASONED.name not in asked.answers]
    starts = {asked.title: asked for asked in reversed(results.visits)}
    begins = {id(asked) for asked in starts.values()}
    rows = []
    for title, pool, arms in (
        ("without a calculation", quicker, (NOW.name, REASONED.name, VISIT.name)),
        ("with a calculation or proof", calculations, (NOW.name, VISIT.name)),
    ):
        if not pool:
            continue
        for arm in arms:
            answers = [asked.answers[arm] for asked in pool]
            firsts = [a.first_word for a in answers if a.first_word is not None]
            total = tally(pool, arm)
            each = _average([a.later for a in answers])
            rows.append(
                f"<tr><td>{len(pool)} {title}: {_VISITED[arm]}</td><td>{_average(firsts):.1f} s"
                f"</td><td>{_average([a.seconds for a in answers]):.1f} s</td>"
                f"<td>${each:.4f}</td><td>{total.right} of {total.facts}</td>"
                f"<td>{total.mistakes}</td><td>{total.high_schooler} of {total.judged}</td>"
                f"<td>{total.of(total.words):.0f}</td></tr>"
            )

    def five(arm: str) -> float:
        answers = [(id(a) in begins, a.answers.get(arm, a.answers[NOW.name])) for a in pool_all]
        if arm != VISIT.name:
            found = [answer for _, answer in answers]
            return _average([a.first for a in found]) + 4 * _average([a.later for a in found])
        first = _average([answer.first for begun, answer in answers if begun])
        return first + 4 * _average([answer.later for begun, answer in answers if not begun])

    pool_all = results.visits
    listed = "".join(
        f"<li>{_VISITED[arm]}: {esc(asked.ask.question)}<br>{esc(m.claim)} <i>In truth:</i> "
        f"{esc(m.truth)}</li>"
        for asked in results.visits
        for arm in (NOW.name, REASONED.name, VISIT.name)
        if arm in asked.checked
        for m in asked.checked[arm].mistakes
    )
    return (
        '<section class="saving" id="visits"><h2>35, passages kept through a visit</h2>'
        f"<p>All {len(results.visits)} questions. For 35, those about one paper were asked one "
        "after the other, as in a visit, and each cost is what was really paid. The other answers "
        "are from earlier runs, so their times are from another hour.</p>"
        f"<p><b>Five questions, calculations included: ${five(NOW.name):.3f} now, "
        f"${five(REASONED.name):.3f} with 33, ${five(VISIT.name):.3f} with 35. The goal is "
        "$0.13.</b></p>"
        '<div class="wide"><table><tr><th>Answers</th><th>First word</th><th>Whole answer</th>'
        "<th>Cost each, once the visit is under way</th><th>Facts right</th><th>Mistakes</th>"
        f"<th>High schooler follows</th><th>Words</th></tr>{''.join(rows)}</table></div>"
        f"{f'<ul>{listed}</ul>' if listed else ''}</section>"
    )


_VISITED = {
    NOW.name: "28 (on now)",
    REASONED.name: "33",
    VISIT.name: "35",
}


def _fresh_section(results: Results) -> str:
    """33 as it was first, on questions that played no part in choosing it."""
    if not results.fresh:
        return ""
    arms = (
        (NOW.name, "28, clearer answers in full (on now)"),
        (AT_ONCE.name, "33, at once from the whole paper"),
    )
    return (
        '<section class="saving" id="fresh"><h2>New questions: 28 beside 33 as it was first</h2>'
        "<p>None of these questions was used when 33 was chosen.</p>"
        f"{_speed_table(results.fresh, arms)}</section>"
    )


def _average(values: Sequence[float]) -> float:
    return sum(values) / len(values) if values else 0.0


def _beside(before: float, now: float) -> str:
    """How much less that is than the first way, which stands for the app before the savings."""
    if not before or now == before:
        return ""
    change = 1 - now / before
    return f" ({abs(change):.0%} {'less' if change > 0 else 'more'})"


def _pool(results: Results, side: Side) -> list[Asked]:
    if side.key == REASONED.name:
        return results.again
    if side.key in (FOCUSED.name, FOCUSED_PLAN.name):
        return results.clearer
    if side.key == VISIT.name:
        return results.visits
    return results.lists if side.key == Saving.LIST_CHAT.value else results.asked


def _answer(asked: Asked, arm: str) -> str:
    answer = asked.answers[arm]
    parts = [f'<div class="prose">{prose(answer.text) or "<p>No answer.</p>"}</div>']
    if answer.note:
        parts.append(f'<p class="muted">{esc(answer.note)}</p>')
    if checked := asked.checked.get(arm):
        verdicts = {fact.number: fact.verdict for fact in checked.facts}
        items = "".join(
            f'<li class="{verdicts.get(n, "missing")}"><b>{verdicts.get(n, "missing")}</b> '
            f"{esc(fact)}</li>"
            for n, fact in enumerate(asked.ask.facts, 1)
        )
        right = sum(verdicts.get(n) == "right" for n in range(1, len(asked.ask.facts) + 1))
        parts.append(
            f"<details><summary>{right} of {len(asked.ask.facts)} facts right</summary>"
            f'<ul class="facts">{items}</ul></details>'
        )
        parts += [
            f'<p class="mistake"><b>{"Maths mistake" if m.kind == "maths" else "Mistake"}</b> '
            f"{esc(m.claim)} <b>Instead</b> {esc(m.truth)}</p>"
            for m in checked.mistakes
        ]
    if followed := asked.followed.get(arm):
        unexplained = f" Not explained: {', '.join(followed.unexplained)}."
        parts.append(
            f'<p class="muted">A high schooler follows {followed.high_schooler} of it, an '
            f"undergraduate {followed.undergraduate}.{' Generic.' * followed.generic} "
            f"{esc(followed.why)}{esc(unexplained) if followed.unexplained else ''}</p>"
        )
    if answer.quotes or answer.dropped:
        quotes = "".join(f"<li>{esc(quote)}</li>" for quote in answer.quotes)
        dropped = f", {answer.dropped} not in the paper and left out" if answer.dropped else ""
        parts.append(
            f"<details><summary>{len(answer.quotes)} quotes{dropped}</summary>"
            f"<ul>{quotes}</ul></details>"
        )
    parts.append(
        f'<p class="muted price">{len(answer.text.split())} words, {answer.seconds:.0f} s, '
        f"${answer.later:.4f} with the paper at hand, ${answer.first:.4f} loading it</p>"
    )
    return "".join(parts)


def _marks(asked: Asked, arm: str) -> tuple[object, ...]:
    checked = asked.checked.get(arm)
    if checked is None:
        return ()
    return (*sorted((f.number, f.verdict) for f in checked.facts), len(checked.mistakes))


def _choices(key: str, options: Sequence[str], label: str) -> str:
    buttons = "".join(
        f'<label><input type="radio" name="{esc(key)}" value="{esc(o)}"> {esc(o)}</label>'
        for o in options
    )
    return f'<fieldset class="choice"><legend>{esc(label)}</legend>{buttons}</fieldset>'


def _verdict(key: str, title: str) -> str:
    return (
        f'<div class="verdict" data-title="{esc(title)}">'
        f"{_choices(f'v:{key}', ('Turn it on', 'Not sure', 'Leave it off'), 'Your verdict')}"
        f'<textarea name="n:{esc(key)}" rows="2" aria-label="Notes" '
        f'placeholder="Notes"></textarea></div>'
    )


def _pair(key: str, heading: str, about: str, today: str, new: str, differs: bool) -> str:
    """Both columns are put in when the pair is opened: there are hundreds."""
    return (
        f'<details class="pair" data-differs="{int(differs)}" data-title="{esc(heading)}">'
        f"<summary><span>{esc(heading)}</span> "
        f'<span class="muted">{esc(about)}</span></summary>'
        f'<div class="columns"><section><h4>Today</h4><div data-from="{today}"></div></section>'
        f'<section><h4>With the saving</h4><div data-from="{new}"></div></section></div>'
        f"{_choices(f'q:{key}', ('Just as good', 'New one is better', 'New one is worse'), 'You')}"
        "</details>"
    )


def _side_section(side: Side, results: Results, ids: dict[tuple[int, str], str]) -> str:
    pairs = []
    for asked in with_all(_pool(results, side), side):
        differs = _marks(asked, side.today) != _marks(asked, side.new) or any(
            asked.checked[arm].mistakes for arm in (side.today, side.new) if arm in asked.checked
        )
        about = f"{asked.subject}, {LEVELS[asked.ask.level]}. {asked.title}"
        new = ids[id(asked), side.new]
        pairs.append(
            _pair(new, asked.ask.question, about, ids[id(asked), side.today], new, differs)
        )
    if not pairs:
        return ""
    return (
        f'<section class="saving" id="{side.key}"><h2>{esc(side.title)}</h2>'
        f"<p>{esc(side.change)}</p>{''.join(pairs)}{_verdict(side.key, side.title)}</section>"
    )


def _ratings_section(results: Results) -> str:
    if not results.ratings:
        return ""

    def apart(one: RatingRun, other: RatingRun) -> tuple[int, int, int, float]:
        """How many papers were scored, how many got the same place in the review (relevant,
        related or left out), how many of the best ten are the same, and the mean difference."""
        both = [
            (a, b)
            for a, b in zip(one.scores, other.scores, strict=True)
            if a is not None and b is not None
        ]
        same = sum(_place(a) == _place(b) for a, b in both)
        tops = [set(sorted(range(len(both)), key=lambda n: -both[n][side])[:10]) for side in (0, 1)]
        away = _average([abs(a - b) for a, b in both])
        return len(both), same, len(tops[0] & tops[1]), away

    rows = []
    for topic, (today, again, new) in results.ratings.items():
        for title, other in (("The strongest model, asked again", again), ("32", new)):
            count, same, top, away = apart(today, other)
            rows.append(
                f"<tr><td>{esc(topic)}</td><td>{title}</td><td>{same} of {count}</td>"
                f"<td>{top} of {min(10, count)}</td><td>{away:.1f}</td><td>${other.cost:.3f}</td>"
                f"<td>{other.seconds:.0f} s</td></tr>"
            )
    info = SAVINGS[Saving.CLOSE_RATINGS]
    title = f"{info.number}. {info.title}"
    return (
        f'<section class="saving" id="{Saving.CLOSE_RATINGS.value}"><h2>{esc(title)}</h2>'
        f"<p>{esc(info.change)} Each row is compared with the strongest model's first ratings of "
        "the same abstracts. 32 does well where it is about as close to them as the strongest "
        'model is to itself.</p><div class="wide"><table><tr><th>Question</th><th>Rated by</th>'
        "<th>Same place in the review</th><th>Same among the best ten</th><th>Points apart</th>"
        f"<th>Cost</th><th>Time</th></tr>{''.join(rows)}</table></div>"
        f"{_verdict(Saving.CLOSE_RATINGS.value, title)}</section>"
    )


def _proof_section(results: Results) -> str:
    """Saving.ANSWER_CHECK, on answers whose mistakes the judge had listed before."""
    names = {
        NOW.name: "28 (on now)",
        AT_ONCE.name: "33 as it was first",
        REASONED.name: "33 with the paper's own reasons",
        AT_ONCE_BRIEF.name: "33 with 29",
        QUICK.name: "31",
        QUICK_OTHER.name: "31, on Sonnet 5.5",
        QUICK_SMALL.name: "31, on Haiku 5.5",
    }
    rows, details = [], []
    for arm, title in names.items():
        pool = results.again if arm == REASONED.name else [*results.asked, *results.fresh]
        found = [a for a in pool if arm in a.checked and (a.ask.question, arm) in results.proofs]
        if not found:
            continue
        known = fixed = more = spoiled = changed = 0
        proofs = [results.proofs[a.ask.question, arm] for a in found]
        for asked, proof in zip(found, proofs, strict=True):
            mistakes = asked.checked[arm].mistakes if arm in asked.checked else []
            known += len(mistakes)
            changed += proof.text != asked.answers[arm].text
            settled = results.settled.get((asked.ask.question, arm))
            done = {n for n in settled.fixed if 1 <= n <= len(mistakes)} if settled else set()
            fixed += len(done)
            lines = [
                f"<b>{'Put right' if n in done else 'Not found'}</b> {esc(m.claim)} "
                f"<i>In truth:</i> {esc(m.truth)}"
                for n, m in enumerate(mistakes, 1)
            ]
            if settled:
                more += len(settled.also_fixed)
                spoiled += len(settled.spoiled)
                lines += [f"<b>Also put right</b> {esc(text)}" for text in settled.also_fixed]
                lines += [f"<b>Made worse</b> {esc(text)}" for text in settled.spoiled]
            if lines:
                items = "".join(f"<li>{line}</li>" for line in lines)
                details.append(f"<p>{esc(title)}: {esc(asked.ask.question)}</p><ul>{items}</ul>")
        rows.append(
            f"<tr><td>{esc(title)}</td><td>{len(found)}</td><td>{fixed} of {known}</td>"
            f"<td>{more}</td><td>{spoiled}</td><td>{changed}</td>"
            f"<td>${_average([p.cost for p in proofs]):.4f}</td>"
            f"<td>{_mean([p.seconds for p in proofs])}</td></tr>"
        )
    if not rows:
        return ""
    info = SAVINGS[Saving.ANSWER_CHECK]
    title = f"{info.number}. {info.title}"
    return (
        f'<section class="saving" id="{Saving.ANSWER_CHECK.value}"><h2>{esc(title)}</h2>'
        f"<p>{esc(info.change)} Tried on answers from this test, whose mistakes were already "
        'listed.</p><div class="wide"><table><tr><th>Answers of</th><th>Answers</th>'
        "<th>Known mistakes put right</th><th>Others put right</th><th>Made worse</th>"
        "<th>Answers changed</th><th>Cost of one check</th><th>Time</th></tr>"
        f"{''.join(rows)}</table></div>{''.join(details)}"
        f"{_verdict(Saving.ANSWER_CHECK.value, title)}</section>"
    )


def _place(score: int) -> str:
    return "relevant" if score >= RELEVANT else "related" if score >= RELATED else "left out"


def _versus_section(saving: Saving, results: Results, blocks: dict[str, str]) -> str:
    made = [v for v in results.versus if v.saving is saving]
    if not made:
        return ""
    pairs = []
    outcomes = {"new": 0, "same": 0, "today": 0, "clearly": 0}
    for n, versus in enumerate(made):
        keys = [f"{saving.value}-{n}-{side}" for side in ("today", "new")]
        for key, is_new in zip(keys, (False, True), strict=True):
            blocks[key] = _work(versus, new=is_new)
        judged = versus.judged
        about = "not judged"
        if judged:
            won = (
                "same"
                if judged.better == "same"
                else "new"
                if judged.better == versus.new_was
                else "today"
            )
            outcomes[won] += 1
            outcomes["clearly"] += won == "today" and judged.margin == "clear"
            about = {"same": "equally good", "new": "new one better", "today": "today's better"}[
                won
            ]
            if won != "same":
                about += f" ({judged.margin})"
        differs = judged is None or judged.better != "same"
        pairs.append(_pair(keys[1], versus.title, about, keys[0], keys[1], differs))
    today = sum(v.today.later for v in made) / len(made)
    new = sum(v.new.later for v in made) / len(made)
    info = SAVINGS[saving]
    title = f"{info.number}. {info.title}"
    return (
        f'<section class="saving" id="{saving.value}"><h2>{esc(title)}</h2>'
        f"<p>{esc(info.change)}</p><p>Cost of one: {_less(today, new)}. The judge found the new "
        f"one better {outcomes['new']} times, as good {outcomes['same']} times and today's better "
        f"{outcomes['today']} times ({outcomes['clearly']} clearly).</p>"
        f"{''.join(pairs)}{_verdict(saving.value, title)}</section>"
    )


def _work(versus: Versus, *, new: bool) -> str:
    answer: Answer = versus.new if new else versus.today
    parts = [f'<div class="prose">{prose(answer.text) or "<p>Nothing.</p>"}</div>']
    if answer.note:
        parts.append(f'<p class="muted">{esc(answer.note)}</p>')
    if judged := versus.judged:
        is_a = new == (versus.new_was == "A")
        problems = judged.a_problems if is_a else judged.b_problems
        parts += [f'<p class="mistake"><b>Problem</b> {esc(p)}</p>' for p in problems]
        # The judge's reasons speak of A and B.
        parts.append(
            f'<p class="muted">The judge knew this as {"A" if is_a else "B"}. '
            f"{esc(judged.why) if new else ''}</p>"
        )
    parts.append(f'<p class="muted price">{answer.seconds:.0f} s, ${answer.later:.4f}</p>')
    return "".join(parts)


def _draft_section(results: Results) -> str:
    pairs = list(zip(results.draft_today, results.draft_new, strict=False))
    if not pairs:
        return ""
    today, new = pairs[0]
    known = {line.text: line for line in DRAFT}
    rows = []
    lines = results.draft_claims

    def missed(runs: Iterable[DraftRun]) -> int:
        return sum(
            said == "supported" and bool(known[text].changed)
            for run in runs
            for text, said in zip(lines, run.verdicts, strict=True)
        )

    for text, before, after in zip(lines, today.verdicts, new.verdicts, strict=True):
        changed = known[text].changed
        truth = f"Changed on purpose. The paper: {changed}" if changed else "True to the paper"
        cells = "".join(
            f'<td class="{"wrong" if (said == "supported") == bool(changed) else ""}">{said}</td>'
            for said in (before, after)
        )
        rows.append(f"<tr><td>{esc(text)}</td><td>{esc(truth)}</td>{cells}</tr>")
    info = SAVINGS[Saving.DRAFT_CHECK]
    title = f"{info.number}. {info.title}"
    planted = sum(bool(known[text].changed) for text in lines)
    return (
        f'<section class="saving" id="{Saving.DRAFT_CHECK.value}"><h2>{esc(title)}</h2>'
        f"<p>{esc(info.change)}</p><p>Cost: {_less(today.cost, new.cost)}. Each way checked "
        f"{planted} claims changed on purpose, {len(pairs)} times over. Without the saving "
        f"{missed(run for run, _ in pairs)} passed as supported, and with it "
        f"{missed(run for _, run in pairs)}. This is the number that matters most here. The table "
        "shows the first run.</p>"
        '<div class="wide"><table><tr><th>Claim</th><th>What is known</th><th>Today</th>'
        f"<th>With the saving</th></tr>{''.join(rows)}</table></div>"
        f"{_verdict(Saving.DRAFT_CHECK.value, title)}</section>"
    )


def _plain_section(saving: Saving, body: str) -> str:
    info = SAVINGS[saving]
    title = f"{info.number}. {info.title}"
    return (
        f'<section class="saving" id="{saving.value}"><h2>{esc(title)}</h2>'
        f"<p>{esc(info.change)}</p>{body}{_verdict(saving.value, title)}</section>"
    )


def _cache_section(results: Results) -> str:
    run = results.cache
    if run is None:
        return ""
    lasted = run.read > 0 and run.again < 0.1 * run.loaded
    said = (
        f"After eight minutes the paper was still there: the last question read "
        f"{run.read:,} tokens from the saved copy."
        if lasted
        else f"<strong>The copy did not last:</strong> {run.again:,} tokens were loaded again."
    )
    return _plain_section(
        Saving.FIVE_MINUTES,
        f"<p>Two questions eight minutes apart, with one renewal between them. {said} That visit "
        f"cost {_less(run.hour_cost, run.cost)}. The answers come from the same model and the same "
        "text, so there is nothing to compare.</p>",
    )


def _night_section(results: Results) -> str:
    night = results.night
    if night is None:
        return ""
    queries = "".join(f"<li>{esc(query)}</li>" for query in night.queries)
    return _plain_section(
        Saving.OVERNIGHT,
        f"<p>One small job, the plan of a review, went through the overnight queue: "
        f"{_less(night.day_cost, night.cost)}. It is the same model with the same instructions. "
        f"It came back with these searches:</p><ul>{queries}</ul>",
    )


def _passages_section(results: Results) -> str:
    if not results.asked:
        return ""
    found = sum(bool(asked.passages) for asked in results.asked)
    pairs = "".join(
        f"<details><summary>{esc(a.ask.question)} "
        f'<span class="muted">{len(a.passages)} passages</span></summary>'
        + "".join(f"<blockquote>p. {page}: {esc(text)}</blockquote>" for page, text in a.passages)
        + "</details>"
        for a in results.asked
    )
    return _plain_section(
        Saving.PASSAGES_FIRST,
        f"<p>Free. It showed something for {found} of {len(results.asked)} questions. These "
        "questions are harder than most; whether what it shows helps is for you to say.</p>"
        f"{pairs}",
    )


def _checklist() -> str:
    items = "".join(
        f'<li><label><input type="checkbox" name="t:{saving.value}"> '
        f"<b>{info.number}. {esc(info.title)}</b></label><div>{esc(info.try_it)}</div>"
        f'<div class="muted">Watch for: {esc(info.watch_for)}</div></li>'
        for saving, info in SAVINGS.items()
    )
    return (
        '<section class="saving" id="try"><h2>Try them in the app</h2><p>On already, as you '
        f"accepted them: {', '.join(str(SAVINGS[s].number) for s in ACCEPTED)}. The rest are off. "
        "Open AI model in the library, then Cost savings to check, and switch one at a time."
        f'</p><ol class="try">{items}</ol></section>'
    )


def report(results: Results, spent: float, limit: float, reader: str, strong: str) -> str:
    blocks: dict[str, str] = {}
    ids: dict[tuple[int, str], str] = {}
    for n, asked in enumerate(
        [
            *results.asked,
            *results.fresh,
            *results.again,
            *results.visits,
            *results.clearer,
            *results.lists,
            *results.unseen,
        ]
    ):
        for arm in asked.answers:
            ids[id(asked), arm] = key = f"a{n}-{arm.replace(' ', '-')}"
            blocks[key] = _answer(asked, arm)
    sections = [
        _unseen_section(results, ids),
        _clearer_section(results),
        _visit_section(results),
        _again_section(results),
        _fresh_section(results),
        _speed_section(results),
        *(_side_section(side, results, ids) for side in sides()),
        *(_versus_section(s, results, blocks) for s in (Saving.LOW_EFFORT, Saving.MAP_PICKS)),
        _proof_section(results),
        _ratings_section(results),
        _draft_section(results),
        _cache_section(results),
        _night_section(results),
        _passages_section(results),
    ]
    links = "".join(
        f'<a href="#{found[1]}">{found[2]}</a>'
        for section in sections
        if (found := re.search(r'id="([^"]+)"><h2>(.*?)</h2>', section))
    )
    known = {asked.ask.question for asked in results.asked}
    new_ones = sum(asked.ask.question not in known for asked in results.fresh)
    new_ones += len(results.unseen)
    problems = "".join(f"<li>{esc(problem)}</li>" for problem in results.problems)
    unfinished = (
        f'<div class="notice"><b>Not finished.</b> Run the same command again to go on; what is '
        f"done is not paid for twice.<ul>{problems}</ul></div>"
        if problems
        else ""
    )
    stored = "".join(
        f'<template id="{esc(key)}">{block}</template>' for key, block in blocks.items()
    )
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Cost savings beside today's answers</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="{KATEX}katex.min.css" crossorigin="anonymous"
 integrity="sha384-WwGtaC6ywCHxA5cstpj/3+xIZvTez8dq2IcBQaXRkenHZ7FVVq1ZROtURwfbtTlG">
<script defer src="{KATEX}katex.min.js" crossorigin="anonymous"
 integrity="sha384-a1WQdjRj162i159OYq041X6I4K8NenkrI09LlPmiHg0YOb7CR+wJOraXwK9abpnE"></script>
<script defer src="{KATEX}contrib/auto-render.min.js" crossorigin="anonymous"
 integrity="sha384-bjyGPfbij8/NDKJhSGZNP/khQVgtHUE5exjm4Ydllo42FwIgYsdLO2lXGmRBf5Mz"></script>
<style>{STYLE}</style></head><body>
<nav><b>Cost savings</b><a href="#sums">All at a glance</a>{links}
<a href="#try">Try them in the app</a>
<button type="button" id="copy">Copy my verdicts</button>
<span id="copied" role="status"></span></nav>
<main><h1>Cost savings beside today's answers</h1>{unfinished}
<section id="sums"><p>{len(results.asked) + new_ones} questions about papers and
{len(results.lists)} about lists of papers, answered by {esc(name_of(reader))}, or by
{esc(name_of(strong))} where the app uses it today. All runs together
cost ${spent:.2f} (limit ${limit:.2f}).</p>
<p>Two answers to one question always differ a little, so today's was asked twice. A saving is
marked for a closer look when it does worse than both of those. {esc(name_of(strong))} graded
the answers without knowing which was which: against the paper and facts written down beforehand,
and then, without the paper, for whether they can be followed. It is an AI too and can be wrong, so
the table says where to look and the answers below decide.</p>{_table(results)}</section>
<p><label><input type="checkbox" id="differ"> Show only pairs where the judge saw a difference or a
mistake</label></p>
{"".join(sections)}{_checklist()}</main>{stored}<script>{SCRIPT}</script></body></html>
"""


STYLE = """
:root{color-scheme:light;--line:#e3e5e8;--soft:#f6f7f8;--muted:#5f6773;--ink:#1b1f24;--blue:#1f5fd0;
--red:#b3261e;--green:#1c6e3d}
*{box-sizing:border-box}html{scroll-padding-top:16px}
body{margin:0;font:15px/1.55 Inter,system-ui,sans-serif;color:var(--ink);display:grid;
grid-template-columns:250px minmax(0,1fr)}
nav{position:sticky;top:0;height:100vh;overflow:auto;padding:20px 16px;border-right:1px solid
var(--line);background:var(--soft);display:flex;flex-direction:column;gap:2px;font-size:13px}
nav a{color:inherit;text-decoration:none;padding:5px 8px;border-radius:5px}nav a:hover{background:
#e9ebee}nav b{padding:0 8px 8px}
button{font:inherit;margin-top:12px;padding:7px 10px;border:1px solid var(--line);border-radius:6px;
background:#fff;cursor:pointer}
main{padding:28px 36px 80px;max-width:1500px;min-width:0}h1{font-size:24px;margin:0 0 12px}
h2{font-size:18px;margin:0 0 6px}h4{font-size:13px;margin:0 0 8px;color:var(--muted)}
h5{font-size:15px;margin:14px 0 4px}#sums>p{max-width:80ch}
.saving{margin-top:40px;padding-top:20px;border-top:1px solid var(--line)}
.muted{color:var(--muted);font-size:13px}.wide{overflow-x:auto}
table{border-collapse:collapse;font-size:13px}td,th{padding:7px 10px;text-align:left;vertical-align:
top;border-bottom:1px solid var(--line)}th{color:var(--muted);font-weight:500}
.sums td:nth-child(n+3){white-space:nowrap}
.sums{width:100%;font-variant-numeric:tabular-nums}.sums .muted td{border-bottom:0;padding:3px 10px}
.sums .new td{border-top:1px solid var(--line);border-bottom:0;padding-top:12px}
.sums a{color:var(--blue);text-decoration:none;font-weight:500}
.reading{font-size:13px}.good{color:var(--green)}.bad{color:var(--red)}
details{margin:6px 0}summary{cursor:pointer}
.pair{border:1px solid var(--line);border-radius:8px;padding:10px 14px;margin:8px 0}
.pair>summary span:first-child{font-weight:500}
.columns{display:grid;grid-template-columns:1fr 1fr;gap:28px;margin-top:14px}
.columns section{min-width:0;overflow-wrap:break-word}.prose{overflow-x:auto}
.columns section+section{border-left:1px solid var(--line);padding-left:28px}
.facts{list-style:none;padding:0;font-size:13px}.facts b{display:inline-block;width:58px}
.facts .right b{color:var(--green)}.wrong,.facts .wrong b{color:var(--red)}
.facts .missing b{color:var(--muted)}
.mistake{font-size:13px;background:#fdf1f0;padding:8px 10px;border-radius:6px}
.mistake b{color:var(--red)}
.notice{background:#fff7e6;padding:12px 16px;border-radius:8px;margin-bottom:16px}
blockquote{margin:8px 0;padding:8px 12px;background:var(--soft);border-radius:6px;font-size:14px}
.choice{border:0;padding:0;margin:12px 0 0;display:flex;flex-wrap:wrap;gap:6px 18px;font-size:14px}
.choice legend{float:left;font-weight:500;margin-right:4px}
.verdict{background:var(--soft);border-radius:8px;padding:4px 16px 14px;margin-top:16px}
textarea{width:100%;margin-top:10px;font:inherit;padding:8px;border:1px solid var(--line);
border-radius:6px}.try li{margin-bottom:12px}
.only-differ .pair[data-differs="0"]{display:none}
:focus-visible{outline:2px solid var(--blue);outline-offset:2px}
@media(max-width:900px){body{display:block}nav{position:static;height:auto}main{padding:20px 16px}
.columns{grid-template-columns:1fr}.columns section+section{border-left:0;padding-left:0}}
"""

SCRIPT = r"""
const KEY = "intuitread-savings-check";
let mine = {};
try { mine = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* kept for this visit only */ }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(mine)); } catch {} };
for (const field of document.querySelectorAll("main input[name], main textarea[name]")) {
  const kept = mine[field.name];
  if (field.type === "radio") field.checked = kept === field.value;
  else if (field.type === "checkbox") field.checked = Boolean(kept);
  else field.value = kept || "";
  field.addEventListener("input", () => {
    mine[field.name] = field.type === "checkbox" ? field.checked : field.value;
    save();
  });
}
for (const pair of document.querySelectorAll(".pair")) {
  pair.addEventListener("toggle", () => {
    for (const place of pair.querySelectorAll("[data-from]")) {
      place.append(document.getElementById(place.dataset.from).content.cloneNode(true));
      place.removeAttribute("data-from");
      if (window.renderMathInElement) {
        // A price is not a formula.
        renderMathInElement(place, {
          throwOnError: false,
          ignoredClasses: ["price"],
          delimiters: [
            {left: "$$", right: "$$", display: true}, {left: "\\[", right: "\\]", display: true},
            {left: "\\(", right: "\\)", display: false}, {left: "$", right: "$", display: false},
          ],
        });
      }
    }
  });
}
document.getElementById("differ").addEventListener("change", (event) =>
  document.body.classList.toggle("only-differ", event.target.checked));
document.getElementById("copy").addEventListener("click", async () => {
  const lines = [];
  for (const saving of document.querySelectorAll(".saving")) {
    const box = saving.querySelector(".verdict");
    if (!box) continue;
    const verdict = box.querySelector("input:checked")?.value;
    const notes = box.querySelector("textarea").value.trim();
    const pairs = [...saving.querySelectorAll(".pair")]
      .map((pair) => [pair.dataset.title, pair.querySelector(".choice input:checked")?.value])
      .filter(([, said]) => said);
    if (!verdict && !notes && !pairs.length) continue;
    lines.push(`${box.dataset.title}: ${verdict || "no verdict yet"}`);
    if (notes) lines.push(`  Notes: ${notes}`);
    for (const [title, said] of pairs) lines.push(`  ${said}: ${title}`);
  }
  const text = lines.join("\n") || "No verdicts yet.";
  const status = document.getElementById("copied");
  try { await navigator.clipboard.writeText(text); status.textContent = "Copied"; }
  catch { prompt("Copy this:", text); }
});
"""
