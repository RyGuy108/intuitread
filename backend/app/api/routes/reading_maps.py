"""Reading maps: search the literature on a topic, order the papers, save them as a path."""

from fastapi import APIRouter, HTTPException, Response, status
from sqlalchemy import select

from app.ai.base import AIProviderError, AIRefusedError
from app.api.deps import ExplainerDep, MapFinderDep, SessionDep
from app.api.routes.discover import _library
from app.api.schemas import (
    ReadingMapCreate,
    ReadingMapOut,
    ReadingMapPaperOut,
    ReadingMapPreviewIn,
    ReadingMapPreviewOut,
)
from app.db.models import Folder, Paper, ReadingMap
from app.services.reading_map import NoResultsError, SearchUnavailableError

router = APIRouter(tags=["reading maps"])


@router.post("/reading-maps/preview", response_model=ReadingMapPreviewOut)
async def preview_reading_map(
    payload: ReadingMapPreviewIn,
    session: SessionDep,
    explainer: ExplainerDep,
    finder: MapFinderDep,
) -> ReadingMapPreviewOut:
    """Search Semantic Scholar, OpenAlex and arXiv for the topic, then have the AI pick and order
    papers from what they returned (one AI call). Nothing is saved."""
    try:
        found = await finder.preview(
            explainer, payload.topic, payload.count, payload.level, await _library(session)
        )
    except NoResultsError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(error)) from error
    except SearchUnavailableError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    except AIRefusedError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    return ReadingMapPreviewOut(
        topic=payload.topic, papers=found.papers, sources=found.sources, candidates=found.candidates
    )


async def _out(session: SessionDep, reading_map: ReadingMap) -> ReadingMapOut:
    ids = [item["paper_id"] for item in reading_map.items]
    papers = {p.id: p for p in (await session.scalars(select(Paper).where(Paper.id.in_(ids))))}
    return ReadingMapOut(
        id=reading_map.id,
        topic=reading_map.topic,
        folder_id=reading_map.folder_id,
        created_at=reading_map.created_at,
        papers=[
            ReadingMapPaperOut(
                paper_id=paper.id,
                title=paper.title,
                authors=list(paper.authors),
                year=paper.year,
                reason=str(item.get("reason", "")),
                reading_status=paper.reading_status,
                last_page=paper.last_page,
                page_count=paper.page_count,
            )
            for item in reading_map.items
            if (paper := papers.get(item["paper_id"])) is not None
        ],
    )


async def _load(session: SessionDep, map_id: str) -> ReadingMap:
    reading_map = await session.get(ReadingMap, map_id)
    if reading_map is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "reading map not found")
    return reading_map


@router.get("/reading-maps", response_model=list[ReadingMapOut])
async def list_reading_maps(session: SessionDep) -> list[ReadingMapOut]:
    maps = await session.scalars(select(ReadingMap).order_by(ReadingMap.created_at.desc()))
    return [await _out(session, m) for m in maps.all()]


@router.post("/reading-maps", response_model=ReadingMapOut, status_code=status.HTTP_201_CREATED)
async def create_reading_map(payload: ReadingMapCreate, session: SessionDep) -> ReadingMapOut:
    """Save papers already in the library as a reading map, in the order given."""
    if payload.folder_id is not None and await session.get(Folder, payload.folder_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "folder not found")
    ids = [item.paper_id for item in payload.items]
    if len(set(ids)) != len(ids):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "a paper is listed twice")
    known = set(await session.scalars(select(Paper.id).where(Paper.id.in_(ids))))
    missing = [paper_id for paper_id in ids if paper_id not in known]
    if missing:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"paper not found: {missing[0]}")
    reading_map = ReadingMap(
        topic=payload.topic,
        folder_id=payload.folder_id,
        items=[item.model_dump() for item in payload.items],
    )
    session.add(reading_map)
    await session.commit()
    await session.refresh(reading_map)
    return await _out(session, reading_map)


@router.get("/reading-maps/{map_id}", response_model=ReadingMapOut)
async def get_reading_map(map_id: str, session: SessionDep) -> ReadingMapOut:
    return await _out(session, await _load(session, map_id))


@router.delete("/reading-maps/{map_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_reading_map(map_id: str, session: SessionDep) -> Response:
    """Delete the map. Its papers and folder stay in the library."""
    await session.delete(await _load(session, map_id))
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
