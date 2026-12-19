from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest
from starlette.responses import Response

from app.ai.base import Explainer
from app.ai.factory import build_explainer
from app.api.router import api_router
from app.core.config import Settings, get_settings
from app.core.observability import RequestObservabilityMiddleware, configure_logging
from app.db.session import create_engine, create_session_factory
from app.providers.arxiv import ArxivProvider
from app.providers.openalex import OpenAlexProvider
from app.providers.zotero import ZoteroClient
from app.services.chat_memory import ChatMemory
from app.services.importer import LinkImporter
from app.services.paper_prep import PaperPrep
from app.services.pdf_fetcher import PdfFetcher
from app.services.storage import PdfStorage

USER_AGENT = "IntuitRead/0.1 (paper import)"


def create_app(
    settings: Settings | None = None,
    *,
    explainer: Explainer | None = None,
    importer: LinkImporter | None = None,
    zotero: ZoteroClient | None = None,
) -> FastAPI:
    """Assemble the API in one place so tests can swap the AI and network pieces."""
    resolved = settings or get_settings()
    configure_logging()
    engine = create_engine(resolved.database_url)
    timeout = httpx.Timeout(resolved.provider_timeout_seconds)
    headers = {"User-Agent": USER_AGENT}
    arxiv_client = httpx.AsyncClient(
        base_url=resolved.arxiv_base_url, timeout=timeout, headers=headers
    )
    openalex_client = httpx.AsyncClient(
        base_url=resolved.openalex_base_url, timeout=timeout, headers=headers
    )
    pdf_client = httpx.AsyncClient(timeout=timeout, headers=headers)
    zotero_client = httpx.AsyncClient(
        base_url=resolved.zotero_base_url, timeout=timeout, headers=headers
    )

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        yield
        await application.state.prep.aclose()
        await arxiv_client.aclose()
        await openalex_client.aclose()
        await pdf_client.aclose()
        await zotero_client.aclose()
        await engine.dispose()

    application = FastAPI(
        title=resolved.app_name,
        description="Read, annotate and understand research papers.",
        version=resolved.app_version,
        lifespan=lifespan,
    )
    application.state.settings = resolved
    application.state.engine = engine
    application.state.session_factory = create_session_factory(engine)
    application.state.storage = PdfStorage(resolved.storage_dir)
    application.state.memory = ChatMemory(resolved.storage_dir)
    application.state.explainer = explainer or build_explainer(resolved)
    application.state.prep = PaperPrep(
        resolved.storage_dir,
        application.state.explainer,
        application.state.session_factory,
        enabled=resolved.prep_on_upload,
    )
    application.state.importer = importer or LinkImporter(
        arxiv=ArxivProvider(arxiv_client),
        openalex=(
            OpenAlexProvider(openalex_client, api_key=resolved.openalex_api_key.get_secret_value())
            if resolved.openalex_api_key
            else None
        ),
        fetcher=PdfFetcher(
            pdf_client,
            max_bytes=resolved.max_pdf_bytes,
            allow_private_hosts=resolved.allow_private_pdf_hosts,
        ),
        arxiv_pdf_base_url=resolved.arxiv_pdf_base_url,
    )
    application.state.zotero = zotero or ZoteroClient(
        zotero_client, max_bytes=resolved.max_pdf_bytes
    )
    application.add_middleware(RequestObservabilityMiddleware)
    application.add_middleware(
        CORSMiddleware,
        allow_origins=resolved.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    application.include_router(api_router, prefix=resolved.api_prefix)

    @application.get("/")
    async def root() -> dict[str, str]:
        return {"name": "IntuitRead API", "docs": "/docs"}

    @application.get("/metrics", include_in_schema=False)
    async def metrics() -> Response:
        return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)

    return application


app = create_app()
