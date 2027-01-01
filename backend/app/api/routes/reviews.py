"""Literature reviews: search the literature for a question, screen it, keep what matters."""

from collections.abc import Sequence
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, Response, status
from sqlalchemy import case, delete, func, select

from app.ai.base import AIProviderError
from app.ai.hosted_explainer import HostedExplainer
from app.api.deps import ExplainerDep, ReviewRunnerDep, SessionDep
from app.api.schemas import (
    ReviewCheck,
    ReviewCreate,
    ReviewDecision,
    ReviewOut,
    ReviewPaperOut,
    ReviewSummaryOut,
    ReviewUpdate,
)
from app.api.team_notes import TeamNotes
from app.db.models import Folder, ListMessage, LiteratureReview, RatedPaper, ReviewPaper
from app.domain.paper import PaperMetadata
from app.services.assisted_review import STOPPED, has_stopped, is_assisted
from app.services.literature_review import RELATED, RELEVANT
from app.services.paper_check import LibraryEntry, import_link, library_owner
from app.services.paper_extras import library_entries as _library
from app.services.review_export import bibtex, ris, screening_csv
from app.services.teams import noted_papers
from app.services.wikilinks import safe_filename

router = APIRouter(tags=["literature reviews"])

INTERRUPTED = "The search was interrupted (the app restarted). Run it again."


def paper_out(
    paper_id: str,
    paper: RatedPaper,
    decision: str | None,
    library: Sequence[LibraryEntry],
    team_notes: TeamNotes | None = None,
) -> ReviewPaperOut:
    record = PaperMetadata.model_validate(paper.record)
    return ReviewPaperOut(
        id=paper_id,
        title=record.title,
        authors=list(record.authors),
        year=record.year,
        venue=record.venue,
        abstract=record.abstract,
        doi=record.doi,
        arxiv_id=record.arxiv_id,
        url=(f"https://doi.org/{record.doi}" if record.doi else None)
        or (f"https://arxiv.org/abs/{record.arxiv_id}" if record.arxiv_id else None)
        or record.landing_page_url,
        citation_count=record.citation_count,
        retracted=record.retracted,
        sources=paper.sources,
        found_by=paper.found_by,
        score=paper.score,
        checked=paper.checked,
        reason=paper.reason,
        quote=paper.quote,
        theme=paper.theme,
        decision=decision,
        link=import_link(record),
        library_paper_id=library_owner(library, record),
        team_notes=team_notes.on_record(record) if team_notes else [],
    )


def _paper_out(
    paper: ReviewPaper, library: Sequence[LibraryEntry], team_notes: TeamNotes
) -> ReviewPaperOut:
    return paper_out(paper.id, paper, paper.decision, library, team_notes)


async def _load(session: SessionDep, runner: ReviewRunnerDep, review_id: str) -> LiteratureReview:
    review = await session.get(LiteratureReview, review_id)
    if review is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "review not found")
    if review.status == "running" and not is_assisted(review) and not runner.running(review_id):
        # Nothing is working on it any more. Read it again first: it may have just finished.
        await session.refresh(review)
        if review.status == "running":
            review.status, review.error = "failed", INTERRUPTED
            await session.commit()
    return review


async def _check_folder(session: SessionDep, folder_id: str | None) -> None:
    if folder_id and await session.get(Folder, folder_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "folder not found")


def _summary(review: LiteratureReview, counts: tuple[int, int, int]) -> ReviewSummaryOut:
    status, error = review.status, review.error
    if status == "running" and is_assisted(review) and has_stopped(review):
        status, error = "failed", STOPPED  # not saved, as the assistant can still carry on
    return ReviewSummaryOut(
        id=review.id,
        question=review.question,
        year_from=review.year_from,
        year_to=review.year_to,
        depth=review.depth,
        status=status,
        error=error,
        overnight=review.overnight,
        folder_id=review.folder_id,
        stage=str(review.stats.get("stage", "planning")),
        relevant=counts[0],
        related=counts[1],
        kept=counts[2],
        created_at=review.created_at,
    )


async def _papers(session: SessionDep, review_id: str) -> list[ReviewPaper]:
    rows = await session.scalars(
        select(ReviewPaper)
        .where(ReviewPaper.review_id == review_id)
        .order_by(ReviewPaper.score.desc().nulls_last(), ReviewPaper.search_score.desc())
    )
    return list(rows.all())


async def _out(
    request: Request, session: SessionDep, runner: ReviewRunnerDep, review: LiteratureReview
) -> ReviewOut:
    papers = await _papers(session, review.id)
    library = await _library(session, review.folder_id)
    team_notes = TeamNotes(await noted_papers(session))
    scores = [p.score for p in papers]
    counts = (
        sum(s is not None and s >= RELEVANT for s in scores),
        sum(s is not None and RELATED <= s < RELEVANT for s in scores),
        sum(p.decision == "keep" for p in papers),
    )
    return ReviewOut(
        **_summary(review, counts).model_dump(),
        queries=review.queries,
        criteria=review.criteria,
        # A review that is still running also says how far its current stage is.
        stats=review.stats | (runner.live(review.id) if review.status == "running" else {}),
        themes=review.themes,
        papers=[_paper_out(p, library, team_notes) for p in papers],
    )


@router.get("/reviews", response_model=list[ReviewSummaryOut])
async def list_reviews(session: SessionDep, runner: ReviewRunnerDep) -> list[ReviewSummaryOut]:
    reviews = await session.scalars(
        select(LiteratureReview).order_by(LiteratureReview.created_at.desc())
    )
    score = ReviewPaper.score
    rows = await session.execute(
        select(
            ReviewPaper.review_id,
            func.sum(case((score >= RELEVANT, 1), else_=0)),
            func.sum(case(((score >= RELATED) & (score < RELEVANT), 1), else_=0)),
            func.sum(case((ReviewPaper.decision == "keep", 1), else_=0)),
        ).group_by(ReviewPaper.review_id)
    )
    counts = {row[0]: (int(row[1] or 0), int(row[2] or 0), int(row[3] or 0)) for row in rows}
    out: list[ReviewSummaryOut] = []
    for review in reviews.all():
        summary = _summary(review, counts.get(review.id, (0, 0, 0)))
        if review.status == "running" and not is_assisted(review) and not runner.running(review.id):
            summary.status, summary.error = "failed", INTERRUPTED
        out.append(summary)
    return out


@router.post("/reviews", response_model=ReviewOut, status_code=status.HTTP_201_CREATED)
async def start_review(
    payload: ReviewCreate,
    request: Request,
    session: SessionDep,
    runner: ReviewRunnerDep,
    explainer: ExplainerDep,
) -> ReviewOut:
    """Start a review. It runs in the background: read it again until its status is "done".

    A quick review makes about 14 AI calls, a thorough one about 26, most of them small. Give
    ``queries`` and ``criteria`` to repeat an earlier review's search exactly, or to run your own.
    """
    hosted = explainer.default if explainer.own is None else None
    can_wait = isinstance(hosted, HostedExplainer) and hosted.can_wait
    if payload.overnight and not can_wait:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "only Claude, with an API key, works overnight"
        )
    await _check_folder(session, payload.folder_id)
    review = LiteratureReview(
        question=payload.question,
        year_from=payload.year_from,
        year_to=payload.year_to,
        depth=payload.depth,
        overnight=payload.overnight,
        folder_id=payload.folder_id,
        status="running",
        queries=payload.queries,
        criteria=payload.criteria,
        themes=[],
        stats={"stage": "planning"},
    )
    session.add(review)
    await session.commit()
    runner.start(review.id)
    return await _out(request, session, runner, review)


@router.get("/reviews/{review_id}", response_model=ReviewOut)
async def get_review(
    review_id: str, request: Request, session: SessionDep, runner: ReviewRunnerDep
) -> ReviewOut:
    return await _out(request, session, runner, await _load(session, runner, review_id))


@router.patch("/reviews/{review_id}", status_code=status.HTTP_204_NO_CONTENT)
async def move_review(
    review_id: str, payload: ReviewUpdate, session: SessionDep, runner: ReviewRunnerDep
) -> Response:
    """Put the review in another folder, or in none."""
    review = await _load(session, runner, review_id)
    await _check_folder(session, payload.folder_id)
    review.folder_id = payload.folder_id
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/reviews/{review_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_review(review_id: str, session: SessionDep, runner: ReviewRunnerDep) -> Response:
    """Delete the review and its screening. Papers added to the library stay there."""
    review = await _load(session, runner, review_id)
    runner.cancel(review_id)
    await session.execute(delete(ListMessage).where(ListMessage.review_id == review_id))
    for paper in await _papers(session, review_id):
        await session.delete(paper)
    await session.delete(review)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.patch("/reviews/{review_id}/papers/{paper_id}", response_model=ReviewPaperOut)
async def decide(
    review_id: str,
    paper_id: str,
    payload: ReviewDecision,
    request: Request,
    session: SessionDep,
) -> ReviewPaperOut:
    """Record the reader's own call on a paper: keep it, skip it, or undecided (null)."""
    paper = await session.get(ReviewPaper, paper_id)
    review = await session.get(LiteratureReview, review_id)
    if paper is None or review is None or paper.review_id != review_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "paper not found in this review")
    paper.decision = payload.decision
    await session.commit()
    return _paper_out(
        paper, await _library(session, review.folder_id), TeamNotes(await noted_papers(session))
    )


@router.post("/reviews/{review_id}/check", response_model=list[ReviewPaperOut])
async def check_papers(
    review_id: str, payload: ReviewCheck, session: SessionDep, runner: ReviewRunnerDep
) -> list[ReviewPaperOut]:
    """Have the strongest model rate papers that only have a quick first rating (one AI call for
    every ten). Papers it has rated already are returned as they are."""
    review = await _load(session, runner, review_id)
    if review.status != "done":
        raise HTTPException(status.HTTP_409_CONFLICT, "the search has not finished yet")
    wanted = set(payload.paper_ids)
    papers = [p for p in await _papers(session, review_id) if p.id in wanted]
    first_only = [p for p in papers if not p.checked]
    if first_only:
        await session.commit()  # hold no database connection while waiting for the AI
        try:
            await runner.check_papers(review, first_only)
        except AIProviderError as error:
            raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
        await session.commit()
    library = await _library(session, review.folder_id)
    team_notes = TeamNotes(await noted_papers(session))
    return [_paper_out(p, library, team_notes) for p in papers]


EXPORTS = {
    "bib": ("application/x-bibtex", bibtex),
    "ris": ("application/x-research-info-systems", ris),
}


def download(
    question: str, kind: Literal["bib", "ris", "csv"], papers: Sequence[tuple[RatedPaper, str]]
) -> Response:
    """A review's papers as a file, each with what was decided on it."""
    if kind == "csv":
        media, body = (
            "text/csv",
            screening_csv(
                [
                    {
                        "record": p.record,
                        "score": p.score,
                        "checked": p.checked,
                        "theme": p.theme,
                        "decision": decision,
                        "found_by": p.found_by,
                        "reason": p.reason,
                        "quote": p.quote,
                    }
                    for p, decision in papers
                ]
            ),
        )
    else:
        media, render = EXPORTS[kind]
        body = render([p.record for p, _ in papers])
    name = safe_filename(question)[:60] or "review"
    return Response(
        body,
        media_type=f"{media}; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{name}.{kind}"'},
    )


@router.get("/reviews/{review_id}/export.{kind}")
async def export_review(
    review_id: str,
    kind: Literal["bib", "ris", "csv"],
    session: SessionDep,
    runner: ReviewRunnerDep,
    papers: Literal["kept", "relevant", "all"] = "kept",
) -> Response:
    """Download the review's papers. ``kept`` falls back to the relevant ones when nothing has
    been kept yet; ``all`` is everything screened, for a record of the screening."""
    review = await _load(session, runner, review_id)
    rows = await _papers(session, review_id)
    kept = [p for p in rows if p.decision == "keep"]
    if papers == "all":
        chosen = rows
    elif papers == "kept" and kept:
        chosen = kept
    else:
        chosen = [
            p for p in rows if p.score is not None and p.score >= RELEVANT and p.decision != "skip"
        ]
    return download(review.question, kind, [(p, p.decision or "") for p in chosen])
