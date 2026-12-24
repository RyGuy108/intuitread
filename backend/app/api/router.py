from fastapi import APIRouter, Depends

from app.api.routes import (
    ai,
    ai_model,
    annotations,
    assistant,
    concepts,
    cross_paper,
    discover,
    duplicates,
    health,
    library,
    library_search,
    list_chat,
    own_assistant,
    paper_resources,
    reading_maps,
    reviews,
    take,
    web_links,
    zotero,
)
from app.api.security import require_write_access

api_router = APIRouter()
api_router.include_router(health.router)
api_router.include_router(library.router, dependencies=[Depends(require_write_access)])
api_router.include_router(library_search.router, dependencies=[Depends(require_write_access)])
api_router.include_router(paper_resources.router, dependencies=[Depends(require_write_access)])
api_router.include_router(web_links.router, dependencies=[Depends(require_write_access)])
api_router.include_router(duplicates.router, dependencies=[Depends(require_write_access)])
api_router.include_router(annotations.router, dependencies=[Depends(require_write_access)])
api_router.include_router(ai.router, dependencies=[Depends(require_write_access)])
api_router.include_router(take.router, dependencies=[Depends(require_write_access)])
api_router.include_router(concepts.router, dependencies=[Depends(require_write_access)])
api_router.include_router(ai_model.router, dependencies=[Depends(require_write_access)])
api_router.include_router(discover.router, dependencies=[Depends(require_write_access)])
api_router.include_router(zotero.router, dependencies=[Depends(require_write_access)])
api_router.include_router(reading_maps.router, dependencies=[Depends(require_write_access)])
api_router.include_router(reviews.router, dependencies=[Depends(require_write_access)])
api_router.include_router(cross_paper.router, dependencies=[Depends(require_write_access)])
api_router.include_router(list_chat.router, dependencies=[Depends(require_write_access)])
api_router.include_router(assistant.router, dependencies=[Depends(require_write_access)])
api_router.include_router(own_assistant.router, dependencies=[Depends(require_write_access)])
