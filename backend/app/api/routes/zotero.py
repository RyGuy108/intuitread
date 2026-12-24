from fastapi import APIRouter, HTTPException, status

from app.api.deps import ImporterDep, PrepDep, SessionDep, StorageDep, ZoteroDep
from app.api.schemas import (
    PaperSummaryOut,
    ZoteroCollectionOut,
    ZoteroCredentials,
    ZoteroImportOut,
    ZoteroImportRequest,
    ZoteroSkipped,
)
from app.providers.base import ProviderResponseError
from app.providers.zotero import ZoteroAuthError
from app.services.zotero_import import import_zotero

router = APIRouter(tags=["zotero"])


@router.post("/import/zotero/collections", response_model=list[ZoteroCollectionOut])
async def zotero_collections(
    payload: ZoteroCredentials, zotero: ZoteroDep
) -> list[ZoteroCollectionOut]:
    try:
        found = await zotero.collections(payload.user_id, payload.api_key)
    except ZoteroAuthError as error:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, str(error)) from error
    except ProviderResponseError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    return [ZoteroCollectionOut(key=c.key, name=c.name, item_count=c.item_count) for c in found]


@router.post("/import/zotero", response_model=ZoteroImportOut)
async def zotero_import(
    payload: ZoteroImportRequest,
    session: SessionDep,
    storage: StorageDep,
    zotero: ZoteroDep,
    links: ImporterDep,
    prep: PrepDep,
) -> ZoteroImportOut:
    """Copy up to `limit` items into a folder named after the collection (or "Zotero").
    Nothing is kept of the API key: it is used for this request only."""
    try:
        result = await import_zotero(
            session,
            storage,
            zotero,
            links,
            user_id=payload.user_id,
            api_key=payload.api_key,
            collection_key=payload.collection_key,
            collection_name=payload.collection_name,
            limit=payload.limit,
        )
    except ZoteroAuthError as error:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, str(error)) from error
    except ProviderResponseError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    for paper in result.imported:
        # A collection can hold many papers that are never opened: their Guide and summary, two
        # more AI calls each, wait until the paper is first opened.
        prep.start(paper.id, extras=False)
    return ZoteroImportOut(
        folder_id=result.folder_id,
        imported=[PaperSummaryOut.model_validate(paper) for paper in result.imported],
        skipped=[ZoteroSkipped(title=t, reason=r) for t, r in result.skipped],
    )
