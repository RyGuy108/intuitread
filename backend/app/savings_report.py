"""The page that ``app.compare_savings`` writes: each way to answer beside what was on before."""

import html
import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass

from app.ai.base import ChatRequest, Level
from app.ai.hosted_explainer import needs_working_out
from app.ai.hosted_models import name_of
from app.compare_savings import ARMS, Arm, Asked, Results

LEVELS = {
    Level.HIGH_SCHOOL: "Novice",
    Level.UNDERGRAD: "Intermediate",
    Level.GRAD: "Advanced",
    Level.EXPERT: "Expert",
}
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
    judged: int = 0
    high_schooler: int = 0
    first: float = 0.0
    later: float = 0.0
    words: int = 0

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
        total.words += len(answer.text.split())
        if checked := one.checked.get(arm):
            # The judge may give a number twice, or one that is not on the list.
            verdicts = {fact.number: fact.verdict for fact in checked.facts}
            total.facts += len(one.ask.facts)
            for number in range(1, len(one.ask.facts) + 1):
                total.right += verdicts.get(number) == "right"
                total.wrong += verdicts.get(number) == "wrong"
            total.mistakes += len(checked.mistakes)
        if followed := one.followed.get(arm):
            total.judged += 1
            total.high_schooler += followed.high_schooler in FOLLOWED
    return total


def _percent(count: float, whole: float) -> str:
    return f"{count / whole:.0%}" if whole else "not judged"


def _speed_table(pool: Sequence[Asked], arms: Sequence[Arm]) -> str:
    """One row for each way, beside the first."""
    asked = [a for a in pool if all(arm.name in a.answers for arm in arms)]
    if not asked:
        return ""
    rows = []
    before: tuple[float, float, float] | None = None
    for arm in arms:
        name = arm.name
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
            f"<tr><td>{arm.title}</td><td>{first_word}</td><td>{whole}</td>"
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


def _tables(pool: Sequence[Asked], arms: Sequence[Arm]) -> str:
    """Speed, cost and quality of each way, and what went wrong in it."""
    rows, listed = [], []
    for arm in arms:
        name, total = arm.name, tally(pool, arm.name)
        followed = [asked.followed[name] for asked in pool if name in asked.followed]
        lost = _average([len(f.unexplained) for f in followed])
        rows.append(
            f"<tr><td>{arm.title}</td><td>{total.right} of {total.facts}</td>"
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
                listed.append(f"<p>{arm.title}: {esc(asked.ask.question)}</p><ul>{items}</ul>")
    return (
        f"{_speed_table(pool, arms)}"
        '<div class="wide"><table><tr><th>Answers</th><th>Facts right</th><th>Facts wrong</th>'
        "<th>Mistakes</th><th>Unexplained terms in each (at most 6 are listed)</th>"
        "<th>High schooler follows all</th><th>High schooler follows most or all</th>"
        f"<th>Undergraduate follows all</th></tr>{''.join(rows)}</table></div>"
        f"{''.join(listed)}"
    )


def _average(values: Sequence[float]) -> float:
    return sum(values) / len(values) if values else 0.0


def _beside(before: float, now: float) -> str:
    """How much less that is than the first way, which stands for the app before the savings."""
    if not before or now == before:
        return ""
    change = 1 - now / before
    return f" ({abs(change):.0%} {'less' if change > 0 else 'more'})"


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


def _pair(key: str, heading: str, about: str, now: str, new: str, differs: bool) -> str:
    """Both columns are put in when the pair is opened: there are hundreds."""
    return (
        f'<details class="pair" data-differs="{int(differs)}" data-title="{esc(heading)}">'
        f"<summary><span>{esc(heading)}</span> "
        f'<span class="muted">{esc(about)}</span></summary>'
        f'<div class="columns"><section><h4>Before</h4><div data-from="{now}"></div></section>'
        f'<section><h4>The new way</h4><div data-from="{new}"></div></section></div>'
        f"{_choices(f'q:{key}', ('Just as good', 'New one is better', 'New one is worse'), 'You')}"
        "</details>"
    )


def _section(asked: Sequence[Asked], arm: Arm, ids: dict[tuple[int, str], str]) -> str:
    """One new way, question by question, beside what was on before."""
    now, new = ARMS[0].name, arm.name
    pairs = [
        _pair(
            ids[id(one), new],
            one.ask.question,
            f"{one.subject}, {LEVELS[one.ask.level]}. {one.title}",
            ids[id(one), now],
            ids[id(one), new],
            _marks(one, now) != _marks(one, new),
        )
        for one in asked
    ]
    heading = f'<section class="saving" id="{esc(new)}"><h2>{esc(arm.title)}</h2>'
    return f"{heading}{''.join(pairs)}</section>"


def _by_kind(pool: Sequence[Asked]) -> str:
    """The same numbers for calculations and for the other questions, when there are both."""
    kinds: tuple[list[Asked], list[Asked]] = ([], [])
    for asked in pool:
        kinds[needs_working_out(ChatRequest(asked.ask.question, asked.ask.level))].append(asked)
    others, calculated = kinds
    if not calculated or not others:
        return ""
    return (
        f"<h2>Calculations and derivations</h2>{_speed_table(calculated, ARMS)}"
        f"<h2>The other questions</h2>{_speed_table(others, ARMS)}"
    )


def report(results: Results, spent: float, limit: float, reader: str, strong: str) -> str:
    blocks: dict[str, str] = {}
    ids: dict[tuple[int, str], str] = {}
    for n, asked in enumerate(results.asked):
        for arm in asked.answers:
            ids[id(asked), arm] = key = f"a{n}-{arm.replace(' ', '-')}"
            blocks[key] = _answer(asked, arm)
    links = "".join(f'<a href="#{esc(arm.name)}">{esc(arm.title)}</a>' for arm in ARMS[1:])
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
<html lang="en"><head><meta charset="utf-8"><title>New ways to answer beside the earlier one</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="{KATEX}katex.min.css" crossorigin="anonymous"
 integrity="sha384-WwGtaC6ywCHxA5cstpj/3+xIZvTez8dq2IcBQaXRkenHZ7FVVq1ZROtURwfbtTlG">
<script defer src="{KATEX}katex.min.js" crossorigin="anonymous"
 integrity="sha384-a1WQdjRj162i159OYq041X6I4K8NenkrI09LlPmiHg0YOb7CR+wJOraXwK9abpnE"></script>
<script defer src="{KATEX}contrib/auto-render.min.js" crossorigin="anonymous"
 integrity="sha384-bjyGPfbij8/NDKJhSGZNP/khQVgtHUE5exjm4Ydllo42FwIgYsdLO2lXGmRBf5Mz"></script>
<style>{STYLE}</style></head><body>
<nav><b>Ways to answer</b><a href="#sums">All at a glance</a>{links}
<button type="button" id="copy">Copy my verdicts</button>
<span id="copied" role="status"></span></nav>
<main><h1>New ways to answer beside the earlier one</h1>{unfinished}
<section id="sums"><p>{len(results.asked)} questions about papers, answered by
{esc(name_of(reader))}. All runs together cost ${spent:.2f} (limit ${limit:.2f}).</p>
<p>{esc(name_of(strong))} graded the answers without knowing which was which: against the paper and
facts written down beforehand, and then, without the paper, for whether they can be followed. It is
an AI too and can be wrong, so the table says where to look and the answers below decide.</p>
{_tables(results.asked, ARMS)}{_by_kind(results.asked)}</section>
<p><label><input type="checkbox" id="differ"> Show only pairs where the judge saw a difference or a
mistake</label></p>
{"".join(_section(results.asked, arm, ids) for arm in ARMS[1:])}</main>
{stored}<script>{SCRIPT}</script></body></html>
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
.good{color:var(--green)}.bad{color:var(--red)}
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
.choice{border:0;padding:0;margin:12px 0 0;display:flex;flex-wrap:wrap;gap:6px 18px;font-size:14px}
.choice legend{float:left;font-weight:500;margin-right:4px}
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
for (const field of document.querySelectorAll("main input[name]")) {
  field.checked = mine[field.name] === field.value;
  field.addEventListener("input", () => {
    mine[field.name] = field.value;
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
  const lines = [...document.querySelectorAll(".pair")]
    .map((pair) => [pair.dataset.title, pair.querySelector(".choice input:checked")?.value])
    .filter(([, said]) => said)
    .map(([title, said]) => `${said}: ${title}`);
  const text = lines.join("\n") || "No verdicts yet.";
  const status = document.getElementById("copied");
  try { await navigator.clipboard.writeText(text); status.textContent = "Copied"; }
  catch { prompt("Copy this:", text); }
});
"""
