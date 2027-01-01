"""Checks the claims in a researcher's own draft against the papers in their library.

The AI first sorts the sentences into claims that need a source and the rest. A sentence it passes
over is asked about once more, and what is not checked is listed with the reason. The papers are
then searched for each claim, without AI, and the claims are judged a few at a time from the
passages that turned up. The model only says which sentences back a claim or differ from it. What is
shown for a claim follows from that and from what the draft cites (``verdict_of``), and nothing is
said to be supported or different without a sentence that was found word for word in a paper.
"""

import asyncio
import logging
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.ai.base import (
    AILimitError,
    AIProviderError,
    CheckClaimsRequest,
    ClaimCheck,
    ClaimsDraft,
    DraftClaim,
    Excerpt,
    Explainer,
    FindClaimsRequest,
    FoundClaim,
    NoSourceNeeded,
    SourcePaper,
    Stance,
)
from app.db.models import Folder, ManuscriptCheck, Paper
from app.services.cross_paper import Cited, Listed, Sources, listed
from app.services.manuscript import Cite, DraftSentence, is_own_copy, record_of, take_apart
from app.services.passages import Found, PassageSearch

logger = logging.getLogger(__name__)

# A model that reads more at once starts to pass over claims, and parts are read side by side.
SENTENCES_AT_ONCE = 60
CLAIMS_AT_ONCE = 6
AI_CALLS_AT_ONCE = 5
# What one check may cost is bounded by this. What is left out is said.
MAX_CLAIMS = 80
# How much of the papers goes with a claim: of those it cites, and of the others.
CITED_CHARS = 2_600
MIN_CITED_CHARS = 900
OPENING_CHARS = 600
OTHERS_BESIDE_CITED = 900
OTHERS_CHARS = 2_400
MAX_EVIDENCE = 3


class NothingToCheckError(ValueError):
    """The draft has no sentences or the library no papers."""


class Verdict(StrEnum):
    """In the order they are shown: what is most worth a second look comes first."""

    # A paper says something else, or less than the claim does.
    DIFFERS = "differs"
    # The cited paper is in the library, but no sentence of it was found to say this.
    NOT_FOUND = "not_found"
    # Nothing is cited, and the library has a source.
    UNCITED = "uncited"
    # Nothing is cited, and the library has none either.
    NO_SOURCE = "no_source"
    # The cited paper is not in the library or has no text to look in, or the AI failed.
    UNCHECKED = "unchecked"
    SUPPORTED = "supported"


class Reason(StrEnum):
    """Why a cited paper could not be looked into."""

    NOT_IN_LIBRARY = "not_in_library"
    NO_TEXT = "no_text"


class CitedWork(BaseModel):
    # As the draft names it: a key, "[12] A. Bee. ...", or "Bee et al. 2020".
    label: str
    paper_id: str | None = None
    title: str = ""
    unread: Reason | None = None


class Evidence(BaseModel):
    stance: Stance
    # Whether the claim cites this paper.
    cited: bool
    # Null once the paper has been deleted.
    paper_id: str | None
    title: str
    authors: list[str]
    year: int | None
    quote: str
    page_number: int
    page_end: int | None = None


class CheckedClaim(BaseModel):
    # Its place in the draft.
    number: int
    text: str
    section: str = ""
    verdict: Verdict
    # The AI failed on it, so nothing is known about it.
    failed: bool = False
    note: str = ""
    cites: list[CitedWork] = []
    evidence: list[Evidence] = []


class SkippedSentence(BaseModel):
    """A sentence of the draft that was not checked."""

    # Its place in the draft.
    number: int
    text: str
    # None when the AI did not say.
    why: NoSourceNeeded | None = None


@dataclass
class _Claim:
    number: int
    sentence: DraftSentence
    context: str
    look_for: str
    cites: list[CitedWork]
    found: list[Found] = field(default_factory=list)

    @property
    def cited_ids(self) -> list[str]:
        return [c.paper_id for c in self.cites if c.paper_id and c.unread is None]

    def result(self, verdict: Verdict, note: str = "") -> CheckedClaim:
        return CheckedClaim(
            number=self.number,
            text=self.sentence.text,
            section=self.sentence.section,
            verdict=verdict,
            note=note,
            cites=self.cites,
        )


def verdict_of(cites: Sequence[CitedWork], evidence: Sequence[Evidence]) -> Verdict:
    if any(e.stance is Stance.DIFFERS for e in evidence):
        return Verdict.DIFFERS
    if not cites:
        return Verdict.UNCITED if evidence else Verdict.NO_SOURCE
    if any(e.cited for e in evidence):
        return Verdict.SUPPORTED
    # What none of the papers at hand says may well be in the one that is missing.
    return Verdict.UNCHECKED if any(c.unread for c in cites) else Verdict.NOT_FOUND


class ManuscriptChecker:
    """Runs checks in the background, as they take a minute or so."""

    def __init__(
        self, explainer: Explainer, session_factory: async_sessionmaker[AsyncSession]
    ) -> None:
        self._explainer = explainer
        self._sessions = session_factory
        self._slots = asyncio.Semaphore(AI_CALLS_AT_ONCE)
        self._tasks: dict[str, asyncio.Task[None]] = {}
        # How far each has got. Only worth knowing while it runs, so it is not saved.
        self._live: dict[str, dict[str, Any]] = {}

    def start(self, check_id: str) -> None:
        self._live[check_id] = {"stage": "reading"}
        task = asyncio.get_running_loop().create_task(self._run(check_id))
        self._tasks[check_id] = task

        def finished(_: asyncio.Task[None]) -> None:
            self._tasks.pop(check_id, None)
            self._live.pop(check_id, None)

        task.add_done_callback(finished)

    def running(self, check_id: str) -> bool:
        return check_id in self._tasks

    def live(self, check_id: str) -> dict[str, Any]:
        """The ``stage``, then ``checked`` of ``to_check`` claims and the finished ``claims``."""
        return dict(self._live.get(check_id, {}))

    async def wait(self, check_id: str) -> None:
        if task := self._tasks.get(check_id):
            await asyncio.shield(task)

    def cancel(self, check_id: str) -> None:
        if task := self._tasks.pop(check_id, None):
            task.cancel()

    async def aclose(self) -> None:
        tasks = list(self._tasks.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    async def _run(self, check_id: str) -> None:
        try:
            await self._check(check_id)
        except asyncio.CancelledError:
            raise
        except (NothingToCheckError, AIProviderError) as error:
            await self._save(check_id, status="failed", error=str(error))
        except Exception:  # noqa: BLE001 - a failed check must not take the app down
            logger.warning("manuscript_check.failed", extra={"check_id": check_id}, exc_info=True)
            message = "Something went wrong while checking. Try again."
            await self._save(check_id, status="failed", error=message)

    async def _save(self, check_id: str, **changes: Any) -> None:
        async with self._sessions() as session:
            check = await session.get(ManuscriptCheck, check_id)
            if check is None:
                return  # deleted meanwhile
            for name, value in changes.items():
                setattr(check, name, value)
            await session.commit()

    async def _check(self, check_id: str) -> None:
        live = self._live.setdefault(check_id, {})
        async with self._sessions() as session:
            check = await session.get(ManuscriptCheck, check_id)
            if check is None:
                return
            text = check.text
            papers = list(await session.scalars(select(Paper).order_by(Paper.created_at, Paper.id)))
            inside = await _inside(session, check.folder_id)
            search = await PassageSearch.load(session)
        records = [record_of(paper) for paper in papers]
        # A copy of the draft itself would back every claim in it.
        own = {record.id for record in records if is_own_copy(record, text)}
        library = {paper.id: listed(paper) for paper in papers if paper.id not in own}
        draft = await asyncio.to_thread(
            take_apart, text, [record for record in records if record.id in library]
        )
        if not draft.sentences:
            raise NothingToCheckError("No whole sentences were found in this draft.")
        stats: dict[str, Any] = {
            "sentences": len(draft.sentences),
            "papers": len(library.keys() & search.readable),
            "own": [papers[n].title for n, r in enumerate(records) if r.id in own],
            "list_missing": draft.list_missing,
        }

        live["stage"] = "claims"
        chosen, skipped = await self._find_claims(draft.sentences)
        stats["left_out"] = max(0, len(chosen) - MAX_CLAIMS)
        stats["skipped"] = [s.model_dump(mode="json") for s in skipped]
        claims = [
            _claim(found, draft.sentences, library, search.readable)
            for found in chosen[:MAX_CLAIMS]
        ]

        done: dict[int, CheckedClaim] = {}

        def finish(results: Iterable[CheckedClaim]) -> None:
            done.update((claim.number, claim) for claim in results)
            live["checked"] = len(done)
            live["claims"] = [done[n].model_dump(mode="json") for n in sorted(done)]

        live.update(stage="checking", to_check=len(claims))
        finish([])
        # No AI for a claim whose sources are all missing: there is nothing to hold it against.
        for claim in claims:
            if claim.cites and not claim.cited_ids:
                finish([claim.result(Verdict.UNCHECKED)])
        others = [p for p in library if inside is None or library[p].id in inside]
        waiting = [claim for claim in claims if claim.number not in done]
        stats |= await self._judge_all(waiting, library, others, search, finish)
        await self._save(
            check_id,
            status="done",
            error=None,
            stats=stats,
            claims=[done[n].model_dump(mode="json") for n in sorted(done)],
        )

    async def _find_claims(
        self, sentences: Sequence[DraftSentence]
    ) -> tuple[list[FoundClaim], list[SkippedSentence]]:
        """The claims, and the sentences that are not checked, both in the order of the draft."""
        numbered = [(n, sentence.text) for n, sentence in enumerate(sentences, 1)]

        async def read(part: list[tuple[int, str]]) -> ClaimsDraft:
            async with self._slots:
                return await self._explainer.find_claims(FindClaimsRequest(part))

        async def sort(wanted: list[tuple[int, str]]) -> None:
            parts = [
                wanted[at : at + SENTENCES_AT_ONCE]
                for at in range(0, len(wanted), SENTENCES_AT_ONCE)
            ]
            shown = {number for number, _ in wanted}
            for draft in await asyncio.gather(*map(read, parts)):
                found.update((c.sentence, c) for c in draft.claims if c.sentence in shown)
                reasons.update((s.sentence, s.why) for s in draft.left_out if s.sentence in shown)

        found: dict[int, FoundClaim] = {}
        reasons: dict[int, NoSourceNeeded] = {}
        await sort(numbered)
        if passed_over := [(n, text) for n, text in numbered if n not in found | reasons]:
            try:
                await sort(passed_over)
            except AIProviderError:
                logger.warning("draft_check.second_look_failed", exc_info=True)
        skipped = [
            SkippedSentence(number=n, text=text, why=reasons.get(n))
            for n, text in numbered
            if n not in found
        ]
        return [found[number] for number in sorted(found)], skipped

    async def _judge_all(
        self,
        claims: Sequence[_Claim],
        library: dict[str, Listed],
        others: Sequence[str],
        search: PassageSearch,
        finish: Callable[[Iterable[CheckedClaim]], None],
    ) -> dict[str, Any]:
        """Finds the passages near each claim and has them judged, a few claims at a time. Returns
        how many could not be, because the AI failed on them, and why it stopped if the credits
        ran out."""
        errors: list[AIProviderError] = []

        async def judge(batch: list[_Claim]) -> int:
            try:
                async with self._slots:
                    finish(await self._judge(batch, library))
            except AIProviderError as error:
                errors.append(error)
                finish(_unjudged(claim) for claim in batch)
                return len(batch)
            return 0

        async with asyncio.TaskGroup() as group:
            tasks: list[asyncio.Task[int]] = []
            batch: list[_Claim] = []
            async with self._sessions() as session:
                for claim in claims:
                    claim.found = await _passages(session, claim, others, search)
                    if not claim.found:
                        finish([claim.result(verdict_of(claim.cites, []))])
                        continue
                    batch.append(claim)
                    if len(batch) == CLAIMS_AT_ONCE:
                        tasks.append(group.create_task(judge(batch)))
                        batch = []
            if batch:
                tasks.append(group.create_task(judge(batch)))
        if errors and len(errors) == len(tasks):
            raise errors[0]
        stats: dict[str, Any] = {"failed": sum(task.result() for task in tasks)}
        if limits := [str(error) for error in errors if isinstance(error, AILimitError)]:
            stats["stopped"] = limits[0]
        return stats

    async def _judge(
        self, claims: Sequence[_Claim], library: dict[str, Listed]
    ) -> list[CheckedClaim]:
        ids = dict.fromkeys(f.paper_id for claim in claims for f in claim.found)
        sources = Sources([library[paper_id] for paper_id in ids])
        place = {paper_id: n for n, paper_id in enumerate(ids, 1)}
        asked: list[DraftClaim] = []
        shown: list[set[int]] = []
        for claim in claims:
            excerpts = [sources.add(found) for found in claim.found]
            shown.append(_numbers(excerpts))
            asked.append(
                DraftClaim(
                    text=claim.sentence.text,
                    cites=[place[i] for i in claim.cited_ids if i in place],
                    excerpts=excerpts,
                    context=claim.context,
                )
            )
        papers = [SourcePaper(p.title, p.authors, p.year) for p in sources.papers]
        draft = await self._explainer.check_claims(CheckClaimsRequest(papers, asked))
        checks = {check.claim: check for check in draft.checks}
        async with self._sessions() as session:
            wanted = {e.sentence for check in draft.checks for e in check.evidence}
            await sources.check(session, sorted(wanted))
        results: list[CheckedClaim] = []
        for number, (claim, numbers) in enumerate(zip(claims, shown, strict=True), 1):
            check = checks.get(number)
            results.append(
                _judged(claim, check, numbers, sources, library) if check else _unjudged(claim)
            )
        return results


async def _inside(session: AsyncSession, folder_id: str | None) -> set[str] | None:
    """The papers of a folder and those inside it. None for the whole library."""
    if folder_id is None:
        return None
    children: dict[str | None, list[str]] = {}
    for row in await session.execute(select(Folder.id, Folder.parent_id)):
        children.setdefault(row.parent_id, []).append(row.id)
    folders, waiting = set[str](), [folder_id]
    while waiting:
        folders.add(at := waiting.pop())
        waiting += [child for child in children.get(at, []) if child not in folders]
    return set(await session.scalars(select(Paper.id).where(Paper.folder_id.in_(folders))))


def _claim(
    found: FoundClaim,
    sentences: Sequence[DraftSentence],
    library: dict[str, Listed],
    readable: set[str],
) -> _Claim:
    sentence = sentences[found.sentence - 1]
    before = sentences[found.sentence - 2] if found.sentence > 1 else None
    cites = sentence.cites
    if not cites and 0 < found.cited_in < found.sentence:
        before = sentences[found.cited_in - 1]
        cites = before.cites
    if before and before.section != sentence.section:
        before = None
    return _Claim(
        number=found.sentence,
        sentence=sentence,
        context=before.text if before else "",
        look_for=" ".join(found.look_for.split())[:200],
        cites=[_work(cite, library, readable) for cite in cites],
    )


def _work(cite: Cite, library: dict[str, Listed], readable: set[str]) -> CitedWork:
    paper = library.get(cite.paper_id or "")
    if paper is None:
        return CitedWork(label=cite.label, unread=Reason.NOT_IN_LIBRARY)
    unread = None if paper.id in readable else Reason.NO_TEXT
    return CitedWork(label=cite.label, paper_id=paper.id, title=paper.title, unread=unread)


async def _passages(
    session: AsyncSession, claim: _Claim, others: Sequence[str], search: PassageSearch
) -> list[Found]:
    """What the cited papers and the others say near the claim, those it cites first."""
    query = f"{claim.sentence.text} {claim.look_for}"
    cited = claim.cited_ids
    found: list[Found] = []
    for paper_id in cited:
        room = max(MIN_CITED_CHARS, CITED_CHARS // len(cited))
        # How a paper begins says what it is about, whatever words the claim has for that.
        start = await search.opening(session, paper_id, min(OPENING_CHARS, room // 2))
        near = await search.find(session, query, [paper_id], max_chars=room)
        shown = set(start.sentences) if start else set()
        found += [start] if start else []
        found += [f for f in near if not shown.issuperset(f.sentences)]
    rest = [paper_id for paper_id in others if paper_id not in cited]
    room = OTHERS_BESIDE_CITED if cited else OTHERS_CHARS
    return [*found, *await search.find(session, query, rest, max_chars=room)]


def _numbers(excerpts: Sequence[Excerpt]) -> set[int]:
    return {n for e in excerpts for n in range(e.first, e.first + len(e.sentences))}


def _judged(
    claim: _Claim,
    check: ClaimCheck,
    shown: set[int],
    sources: Sources,
    library: dict[str, Listed],
) -> CheckedClaim:
    evidence: dict[tuple[str, str], Evidence] = {}
    for item in check.evidence:
        cited = sources.sentence(item.sentence) if item.sentence in shown else None
        if cited is not None:
            evidence.setdefault(
                (cited.paper_id, cited.quote), _evidence(cited, item.stance, claim, library)
            )
    # What differs is the news, and the paper that is cited comes before the others.
    ordered = sorted(evidence.values(), key=lambda e: (e.stance is not Stance.DIFFERS, not e.cited))
    verdict = verdict_of(claim.cites, ordered)
    note = " ".join(check.note.split())
    if verdict is Verdict.NO_SOURCE:
        note = ""  # nothing was found, and there is no paper to say more about
    result = claim.result(verdict, note)
    return result.model_copy(update={"evidence": ordered[:MAX_EVIDENCE]})


def _evidence(cited: Cited, stance: Stance, claim: _Claim, library: dict[str, Listed]) -> Evidence:
    paper = library[cited.paper_id]
    return Evidence(
        stance=stance,
        cited=paper.id in claim.cited_ids,
        paper_id=paper.id,
        title=paper.title,
        authors=list(paper.authors),
        year=paper.year,
        quote=cited.quote,
        page_number=cited.page_number or 1,
        page_end=cited.page_end,
    )


def _unjudged(claim: _Claim) -> CheckedClaim:
    return claim.result(Verdict.UNCHECKED).model_copy(update={"failed": True})
