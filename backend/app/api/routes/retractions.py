"""Which of the works that a notebook can cite were retracted. No AI is used."""

from fastapi import APIRouter, Request
from sqlalchemy import select

from app.api.deps import SessionDep
from app.api.schemas import RetractionOut, RetractionsOut
from app.db.models import OutsideSource, Paper, RetractionCheck
from app.services.retractions import Retractions, doi_to_check

router = APIRouter(tags=["notebooks"])

# As many as SQLite takes in one query, with room to spare.
IN_ONE_QUERY = 500


@router.get("/retractions", response_model=RetractionsOut)
async def retractions(request: Request, session: SessionDep) -> RetractionsOut:
    """One for each paper and outside source. Those never checked are then checked soon."""
    checker: Retractions = request.app.state.retractions
    works: list[tuple[dict[str, str], str | None]] = [
        ({key: row.id}, doi_to_check(row.doi, row.arxiv_id))
        for key, model in (("paper_id", Paper), ("source_id", OutsideSource))
        for row in await session.execute(select(model.id, model.doi, model.arxiv_id))
    ]
    dois = sorted({doi for _, doi in works if doi})
    checks: dict[str, RetractionCheck] = {}
    for start in range(0, len(dois), IN_ONE_QUERY):
        some = dois[start : start + IN_ONE_QUERY]
        rows = await session.scalars(select(RetractionCheck).where(RetractionCheck.doi.in_(some)))
        checks |= {check.doi: check for check in rows}
    unknown = [doi for doi in dois if doi not in checks]
    return RetractionsOut(
        works=[
            RetractionOut(
                **work,
                retracted=check.retracted if check else None,
                checked_at=check.checked_at if check else None,
                can_check=doi is not None,
            )
            for work, doi in works
            for check in [checks.get(doi or "")]
        ],
        checking=bool(unknown) and checker.check_soon(unknown),
    )
