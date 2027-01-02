from fastapi import APIRouter, Depends

from app.api.routes import (
    accounts,
    admin,
    ai,
    ai_model,
    annotations,
    assistant,
    citations,
    concepts,
    connections,
    cross_paper,
    discover,
    duplicates,
    evidence,
    google,
    health,
    library,
    library_search,
    list_chat,
    media,
    notebook_chat,
    notebook_comments,
    notebook_history,
    notebook_images,
    notebook_shares,
    notebooks,
    own_assistant,
    paper_code,
    paper_resources,
    reading_maps,
    retractions,
    reviews,
    shared_notebook,
    take,
    team_keys,
    team_lists,
    teams,
    web_links,
    zotero,
)
from app.api.security import check_host, only_for_its_owner, require_viewer

api_router = APIRouter(dependencies=[Depends(check_host)])
api_router.include_router(health.router)
api_router.include_router(accounts.router)
api_router.include_router(admin.router)
api_router.include_router(google.router)
# For those who have a link to one notebook. They are nobody to the rest.
api_router.include_router(shared_notebook.router)

# Everything else is someone's library.
for part in (
    library,
    library_search,
    paper_code,
    paper_resources,
    web_links,
    duplicates,
    annotations,
    ai,
    take,
    concepts,
    discover,
    zotero,
    reading_maps,
    reviews,
    notebooks,
    notebook_history,
    media,
    notebook_images,
    notebook_chat,
    notebook_comments,
    notebook_shares,
    evidence,
    cross_paper,
    citations,
    retractions,
    list_chat,
    assistant,
    own_assistant,
    team_keys,
    team_lists,
    teams,
):
    api_router.include_router(
        part.router, dependencies=[Depends(require_viewer), Depends(connections.note_changes)]
    )
api_router.include_router(connections.router, dependencies=[Depends(require_viewer)])
api_router.include_router(
    ai_model.router, dependencies=[Depends(require_viewer), Depends(only_for_its_owner)]
)
