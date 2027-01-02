"""Citations and the reader's library: which cited works they have, what a cited paper itself says,
and the works their papers keep citing that they don't have. Nothing here uses AI."""

import asyncio
from collections.abc import Sequence

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.base import PaperSuggestion
from app.api.deps import CheckerDep, ReferenceListsDep, SessionDep, load_paper
from app.api.routes.library_search import with_subfolders
from app.api.schemas import (
    CitedClaimIn,
    CitedPaperOut,
    CitedPassageOut,
    CitedWorkOut,
    ConnectedPassage,
    KnownReferenceOut,
    OftenCitedOut,
    PaperOut,
    PapersToCiteIn,
    ReferencesIn,
    ReferenceTextIn,
    SentenceIn,
    WantedWorkOut,
)
from app.api.team_notes import TeamNotes
from app.db.models import Paper
from app.services.cited_passage import (
    OPENING_CHARS,
    Claim,
    cited_passages,
    claim_at,
    has_text,
    opening_of,
    whole_sentence,
)
from app.services.cross_paper import Cited
from app.services.library_copies import Record, Shelf, record_of
from app.services.paper_check import CheckedPaper
from app.services.references import (
    Reference,
    cited_in,
    ids_in,
    often_cited,
    parse_reference,
)
from app.services.teams import noted_papers

router = APIRouter(tags=["citations"])

MAX_WANTED = 50


async def _library(session: AsyncSession) -> tuple[dict[str, Paper], list[Record]]:
    papers = list(await session.scalars(select(Paper).order_by(Paper.created_at, Paper.id)))
    return {paper.id: paper for paper in papers}, [record_of(paper) for paper in papers]


@router.post("/papers/to-cite", response_model=list[PaperOut])
async def papers_to_cite(payload: PapersToCiteIn, session: SessionDep) -> list[Paper]:
    """The full details of these papers, in the order asked for, to make a reference list. One that
    is no longer in the library is left out."""
    found: dict[str, Paper] = {}
    # SQLite takes only so many values in one query.
    for start in range(0, len(payload.ids), 500):
        ids = payload.ids[start : start + 500]
        found |= {p.id: p for p in await session.scalars(select(Paper).where(Paper.id.in_(ids)))}
    return [found[paper_id] for paper_id in dict.fromkeys(payload.ids) if paper_id in found]


@router.post("/papers/{paper_id}/references", response_model=list[KnownReferenceOut])
async def known_references(
    paper_id: str, payload: ReferencesIn, session: SessionDep, lists: ReferenceListsDep
) -> list[KnownReferenceOut]:
    """For each entry of the paper's reference list: the library's copy of it, and how many other
    papers in the library cite it."""
    await load_paper(session, paper_id)
    papers, records = await _library(session)
    others = [record for record in records if record.id != paper_id]
    team_notes = TeamNotes(await noted_papers(session))
    read = await lists.of(session, [record.id for record in others])
    shelf = Shelf(others)
    found: list[KnownReferenceOut] = []
    for text in payload.references:
        entry = parse_reference(text)
        copy = shelf.copy_of(text)
        cited_by = [
            name
            for name, each in read.items()
            if (copy is None or name != copy.id) and each.has(entry.squashed_title, entry.surname)
        ]
        paper = papers[copy.id] if copy else None
        found.append(
            KnownReferenceOut(
                paper_id=paper.id if paper else None,
                reading_status=paper.reading_status if paper else None,
                saved_note=paper.saved_note if paper else "",
                cited_by=len(cited_by),
                team_notes=team_notes.on_reference(text),
            )
        )
    return found


@router.post("/papers/{paper_id}/cited-passage", response_model=CitedPassageOut)
async def cited_passage(
    paper_id: str, payload: CitedClaimIn, session: SessionDep, lists: ReferenceListsDep
) -> CitedPassageOut:
    """The sentence that cites a work, beside the sentences of that work closest to it."""
    await load_paper(session, paper_id)
    claim = Claim(payload.claim, "") if payload.claim else claim_at(payload.context, payload.at)
    entry = parse_reference(payload.reference)
    papers, records = await _library(session)
    copy = Shelf([r for r in records if r.id != paper_id]).copy_of(payload.reference)
    answer = CitedPassageOut(
        claim=claim.text, title=entry.title or entry.text, reference=entry.text
    )
    if copy is None:
        return answer
    paper = papers[copy.id]
    passages = await cited_passages(session, paper, claim)
    answer.paper = CitedPaperOut(
        id=paper.id,
        title=paper.title,
        authors=list(paper.authors),
        year=paper.year,
        has_text=bool(passages) or await has_text(session, paper.id),
    )
    if not passages:
        answer.opening = await opening_of(session, paper, OPENING_CHARS)
        return answer
    references = (await lists.of(session, [paper.id]))[paper.id]
    answer.passages = [
        CitedWorkOut(
            passage=_passage(cited, paper),
            cites=_leads(cited_in(cited.quote, references)),
        )
        for cited in passages
    ]
    return answer


@router.post("/papers/{paper_id}/sentence-cites", response_model=list[WantedWorkOut])
async def sentence_cites(
    paper_id: str, payload: SentenceIn, session: SessionDep, lists: ReferenceListsDep
) -> list[WantedWorkOut]:
    """The works that a sentence of the paper takes its claim from, as its reference list has
    them."""
    await load_paper(session, paper_id)
    sentence = await whole_sentence(session, paper_id, payload.page, payload.quote)
    references = (await lists.of(session, [paper_id]))[paper_id]
    return _leads(cited_in(sentence, references))


def _leads(cites: Sequence[Reference]) -> list[WantedWorkOut]:
    return [_work(reference, []) for reference in cites]


def _work(reference: Reference, cited_by: Sequence[str]) -> WantedWorkOut:
    return WantedWorkOut(
        title=reference.title,
        byline=reference.byline,
        year=reference.year,
        reference=reference.text,
        cited_by=list(cited_by),
    )


def _passage(cited: Cited, paper: Paper) -> ConnectedPassage:
    return ConnectedPassage(
        paper_id=paper.id,
        title=paper.title,
        authors=list(paper.authors),
        year=paper.year,
        page_number=cited.page_number,
        page_end=cited.page_end,
        quote=cited.quote,
        kind=cited.kind,
        note=cited.note,
    )


@router.get("/often-cited", response_model=OftenCitedOut)
async def often_cited_works(
    session: SessionDep, lists: ReferenceListsDep, folder_id: str | None = None
) -> OftenCitedOut:
    """The works that two or more of the papers cite and the library does not have, most cited
    first. Of a folder and the folders inside it, or of the whole library."""
    papers, records = await _library(session)
    chosen = list(papers)
    if folder_id:
        inside = set(await with_subfolders(session, folder_id))
        chosen = [paper.id for paper in papers.values() if paper.folder_id in inside]
    read = await lists.of(session, chosen)
    # Counting in a large library takes a while: other requests go on meanwhile.
    works = await asyncio.to_thread(often_cited, read, Shelf(records))
    return OftenCitedOut(
        papers=len(chosen),
        with_references=sum(1 for each in read.values() if each.entries),
        total=len(works),
        works=[_work(work.reference, work.cited_by) for work in works[:MAX_WANTED]],
    )


@router.post("/references/find", response_model=CheckedPaper | None)
async def find_reference(
    payload: ReferenceTextIn, session: SessionDep, checker: CheckerDep
) -> CheckedPaper | None:
    """A real record of the work that a reference names, with a link to add it by. Null when no
    paper database has it."""
    entry = parse_reference(payload.reference)
    arxiv_id, doi = ids_in(payload.reference)
    if arxiv_id or doi:
        # The paper that cites it says where it is, so there is nothing to look up.
        return CheckedPaper(
            title=entry.title or entry.text,
            year=entry.year,
            arxiv_id=arxiv_id,
            doi=doi,
            url=f"https://arxiv.org/abs/{arxiv_id}" if arxiv_id else f"https://doi.org/{doi}",
            source="arxiv" if arxiv_id else "doi",
            link=arxiv_id or f"https://doi.org/{doi}",
        )
    if not entry.title:
        return None
    await session.commit()  # hold no database connection while the databases answer
    wanted = PaperSuggestion(
        title=entry.title, first_author=entry.surname, year=str(entry.year or ""), reason=""
    )
    checked = await checker.check([wanted], [])
    if checked.unchecked:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY,
            "the paper databases could not be reached. Try again in a minute",
        )
    return checked.papers[0] if checked.papers else None
