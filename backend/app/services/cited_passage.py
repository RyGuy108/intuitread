"""What a cited paper itself says: the sentences closest to the claim it is cited for.

Reading a citation usually stops at the name of a paper. Here the sentence that cites is held
against the cited paper's own text, and the reader sees both and judges. No AI is involved, and
nothing says whether the claim holds: the passages are the closest in wording, which is said.
"""

import asyncio
import re
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Paper, PaperPage
from app.domain.search_text import search_text, shown_text
from app.services.cross_paper import Cited, Sources, listed
from app.services.library_search import PassageKind, Scope, sentence_spans
from app.services.passages import Found, find_passages, opening, query_words, stem
from app.services.references import without_citations

MAX_PASSAGES = 3
PASSAGE_CHARS = 4_000
OPENING_CHARS = 700
MAX_CLAIM = 900
# Stands where the citation is while the text around it is mended.
_HERE = "\ue000"
_CITATION_ENDS = re.compile(r"\[[^\][]{1,60}\]|\([^()]*\b(?:19|20)\d{2}[a-z]?\)")


@dataclass(frozen=True)
class Claim:
    """The sentence that cites, and the part of it that the citation stands behind."""

    text: str
    part: str


def claim_at(context: str, at: int) -> Claim:
    """The sentence around a citation. ``context`` holds lines of the page, and ``at`` is where the
    citation starts in it."""
    at = max(0, min(at, len(context)))
    marked = shown_text(f"{context[:at]}{_HERE}{context[at:]}")
    # A word broken over two lines is closed up; "left-to-" and "right" keep their hyphen.
    marked = re.sub(
        rf"(?<![\w-])([^\W\d_]*[a-z])-({_HERE}?)\n({_HERE}?)(?=[a-z])", r"\1\2\3", marked
    )
    marked = re.sub(rf"(?<=[a-z]-)({_HERE}?)\n({_HERE}?)(?=[a-z])", r"\1\2", marked)
    here = marked.index(_HERE)
    spans = sentence_spans(marked)
    first = last = next((n for n, (a, b) in enumerate(spans) if a <= here < b), 0)
    start, end = spans[first] if spans else (0, len(marked))
    # A line that opens with a name can pass for a new sentence inside "(Cho, 2014;\nBa, 2016)".
    for _ in range(6):
        whole = marked[start:end]
        before = marked[:start].rstrip()
        if first > 0 and (whole.count("(") < whole.count(")") or before.endswith((",", ";"))):
            first -= 1
        elif last + 1 < len(spans) and (
            whole.count("(") > whole.count(")") or whole.rstrip().endswith((",", ";"))
        ):
            last += 1
        start, end = (spans[first][0], spans[last][1]) if spans else (start, end)
    # A sentence that a table or a formula runs into is cut around the citation.
    start, end = max(start, here - MAX_CLAIM // 2), min(end, here + MAX_CLAIM // 2)
    before, after = marked[start:here], marked[here + 1 : end]
    # The bracket that the citation stands in opens before it.
    opened = re.search(r"[\[(][^\])]*$", before)
    earlier = before[: opened.start()] if opened else before
    ends = [m.end() for m in _CITATION_ENDS.finditer(earlier)]
    closed = after[after.find("])"[opened[0][0] == "("]) + 1 :] if opened else after
    shared = ends or _CITATION_ENDS.search(closed)
    part = earlier[ends[-1] if ends else 0 :] if shared else ""
    return Claim(" ".join(f"{before}{after}".split()), " ".join(part.split()))


async def cited_passages(session: AsyncSession, paper: Paper, claim: Claim) -> list[Cited]:
    """The sentences of ``paper`` closest to the claim, best first. Empty when none is close."""
    # "recurrent [13] and gated [7] networks": the words before a citation are what it is for, the
    # nearest most of all. The whole sentence helps only when they find nothing.
    part = without_citations(claim.part)
    clause = re.split(r"[,;:]\s", part.rstrip(" ,;:"))[-1]
    used = await _stems(session, paper.id)
    queries: list[str] = []
    for text, least in ((clause, 2), (part, 2), (without_citations(claim.text), 3)):
        # Then by the words that the cited paper uses at all: "for many projects in the past" is
        # the citing paper's own way of putting it, and would count against every sentence.
        shared = " ".join(word for word in search_text(text).split() if stem(word) in used)
        queries += [each for each in (text, shared) if len(set(query_words(each))) >= least]
    for query in dict.fromkeys(queries):
        found = await find_passages(
            session, query, Scope(paper_id=paper.id), max_chars=PASSAGE_CHARS, only_close=True
        )
        found = [f for f in found if f.kind is PassageKind.TEXT]
        if shown := await _checked(session, paper, found[:MAX_PASSAGES]):
            return shown
    return []


async def _stems(session: AsyncSession, paper_id: str) -> set[str]:
    query = select(PaperPage.search_text).where(PaperPage.paper_id == paper_id)
    texts = list(await session.scalars(query))
    return await asyncio.to_thread(lambda: {stem(w) for text in texts for w in set(text.split())})


async def _checked(session: AsyncSession, paper: Paper, found: list[Found]) -> list[Cited]:
    sources = Sources([listed(paper)])
    best = [sources.add(passage).first + passage.best for passage in found]
    await sources.check(session, best)
    return [cited for number in best if (cited := sources.sentence(number))]


async def has_text(session: AsyncSession, paper_id: str) -> bool:
    """Whether there is anything to look in: a scan has no text."""
    query = select(PaperPage.page_number).where(
        PaperPage.paper_id == paper_id, PaperPage.search_text != ""
    )
    return (await session.scalar(query.limit(1))) is not None


async def opening_of(session: AsyncSession, paper: Paper, max_chars: int) -> str:
    """How the paper begins, for a claim that no sentence is close to."""
    query = select(PaperPage.text).where(PaperPage.paper_id == paper.id).limit(1)
    text = await session.scalar(query.order_by(PaperPage.page_number))
    return " ".join(opening(text or "", max_chars))


async def whole_sentence(session: AsyncSession, paper_id: str, page: int, quote: str) -> str:
    """Words of a paper with the rest of their sentence, whose citations may come after the part
    that was marked. Only the words when they are not found on the page."""
    query = select(PaperPage.text).where(
        PaperPage.paper_id == paper_id, PaperPage.page_number == page
    )
    text = " ".join(shown_text(await session.scalar(query) or "").split())
    words = " ".join(shown_text(quote).split())
    start = text.find(words)
    if start < 0:
        return words
    end = start + len(words)
    around = [(a, b) for a, b in sentence_spans(text) if a < end and b > start]
    if not around:
        return words
    # A table or a formula can run into a sentence: no further than a claim is long.
    first = max(around[0][0], start - MAX_CLAIM)
    return text[first : min(around[-1][1], end + MAX_CLAIM)]
