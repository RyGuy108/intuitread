import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager

import httpx
import httpx2
from fastapi import FastAPI, Request, status
from fastapi.middleware.cors import CORSMiddleware
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest
from starlette.responses import JSONResponse, Response

from app.ai.base import Explainer
from app.ai.factory import build_choice
from app.ai.hosted_models import HostedModels, Provider
from app.api.answer_stream import AnswerStreams
from app.api.router import api_router
from app.api.routes import ai_model
from app.core.clean_text import CleanTextMiddleware
from app.core.config import Settings, get_settings
from app.core.observability import RequestObservabilityMiddleware, configure_logging
from app.db.session import create_engine, create_session_factory
from app.providers.arxiv import ArxivProvider
from app.providers.crossref import CrossrefProvider
from app.providers.datacite import DataCiteProvider
from app.providers.notion import NOTION_URL
from app.providers.openalex import OpenAlexProvider
from app.providers.semantic_scholar import SemanticScholarProvider
from app.providers.zotero import ZoteroClient
from app.services.accounts import Accounts
from app.services.ai_costs import CostLog
from app.services.assisted_review import AssistedReviews
from app.services.bot_check import BotCheck
from app.services.chat_memory import ChatMemory
from app.services.code_shelf import CodeShelf
from app.services.concepts import ConceptStore
from app.services.deleted_items import DeletedItems
from app.services.details_lookup import DetailsLookup
from app.services.google_sign_in import GoogleSignIn
from app.services.importer import LinkImporter
from app.services.literature_review import ReviewRunner
from app.services.literature_search import LiteratureSearch
from app.services.mailer import Mailer
from app.services.manuscript_check import ManuscriptChecker
from app.services.notebook_sharing import VisitorLimits
from app.services.notebook_trash import empty_daily
from app.services.notes_sync import NotesSync
from app.services.paper_check import PaperChecker, TitleSearch
from app.services.paper_extras import GuideExtra, SummaryExtra
from app.services.paper_prep import PaperPrep
from app.services.pdf_fetcher import PdfFetcher, link_transport
from app.services.plans import PlanLimits
from app.services.prerequisites import PrereqStore
from app.services.reading_map import ReadingMapFinder
from app.services.references import ReferenceLists
from app.services.retractions import Lookup, Retractions
from app.services.storage import PdfStorage
from app.services.storage_room import GB, NoRoomError
from app.services.structured_summary import SummaryStore
from app.services.take_comparison import ComparisonStore
from app.services.team_keys import KeyLock, TeamKeys
from app.services.web_page import WebPageReader

USER_AGENT = "IntuitRead/0.1 (paper import)"


def create_app(
    settings: Settings | None = None,
    *,
    explainer: Explainer | None = None,
    importer: LinkImporter | None = None,
    zotero: ZoteroClient | None = None,
    checker: PaperChecker | None = None,
    map_finder: ReadingMapFinder | None = None,
    literature_search: LiteratureSearch | None = None,
    crossref: CrossrefProvider | None = None,
    hosted_http: httpx2.AsyncClient | None = None,
    web_pages: WebPageReader | None = None,
    notion_http: httpx.AsyncClient | None = None,
    retraction_lookup: Lookup | None = None,
    download_code: Callable[[str, int], Awaitable[bytes]] | None = None,
) -> FastAPI:
    """Assemble the API in one place so tests can swap the AI and network pieces."""
    resolved = settings or get_settings()
    configure_logging()
    if resolved.in_production and (wrong := resolved.unsafe_to_host()):
        raise RuntimeError("Not safe to host yet: " + "; ".join(wrong) + ".")
    engine = create_engine(resolved.database_url)
    timeout = httpx.Timeout(resolved.provider_timeout_seconds)
    headers = {"User-Agent": USER_AGENT}
    arxiv_client = httpx.AsyncClient(
        base_url=resolved.arxiv_base_url, timeout=timeout, headers=headers
    )
    openalex_client = httpx.AsyncClient(
        base_url=resolved.openalex_base_url, timeout=timeout, headers=headers
    )
    crossref_client = httpx.AsyncClient(
        base_url=resolved.crossref_base_url, timeout=timeout, headers=headers
    )
    datacite_client = httpx.AsyncClient(
        base_url=resolved.datacite_base_url, timeout=timeout, headers=headers
    )
    pdf_client = httpx.AsyncClient(
        timeout=timeout,
        headers=headers,
        transport=link_transport(allow_private_hosts=resolved.allow_private_pdf_hosts),
    )
    zotero_client = httpx.AsyncClient(
        base_url=resolved.zotero_base_url, timeout=timeout, headers=headers
    )
    scholar_client = httpx.AsyncClient(
        base_url=resolved.semantic_scholar_base_url, timeout=timeout, headers=headers
    )
    google_client = httpx.AsyncClient(timeout=timeout, headers=headers)
    turnstile_client = httpx.AsyncClient(timeout=timeout, headers=headers)
    notion_client = notion_http or httpx.AsyncClient(
        base_url=NOTION_URL, timeout=timeout, headers=headers
    )
    # The reader's own model. Its address is theirs to choose, so a reply that sends the paper
    # on to somewhere else is not followed.
    model_client = httpx.AsyncClient(headers=headers, follow_redirects=False)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        await application.state.reviews.carry_on()
        await application.state.notes_sync.carry_on()
        clearing = asyncio.create_task(application.state.deleted.clear_out_daily())
        closing = asyncio.Event()
        emptying = asyncio.create_task(
            empty_daily(application.state.session_factory, application.state.storage, closing)
        )
        checking = asyncio.create_task(application.state.retractions.run())
        yield
        clearing.cancel()
        closing.set()
        application.state.retractions.close()
        await asyncio.gather(emptying, checking)
        await application.state.notes_sync.aclose()
        await application.state.answers.aclose()
        await application.state.prep.aclose()
        await application.state.details.aclose()
        await application.state.importer.aclose()
        await application.state.reviews.aclose()
        await application.state.manuscripts.aclose()
        await arxiv_client.aclose()
        await openalex_client.aclose()
        await crossref_client.aclose()
        await datacite_client.aclose()
        await pdf_client.aclose()
        await zotero_client.aclose()
        await scholar_client.aclose()
        await model_client.aclose()
        await google_client.aclose()
        await turnstile_client.aclose()
        await notion_client.aclose()
        await engine.dispose()

    application = FastAPI(
        title=resolved.app_name,
        description="Read, annotate and understand research papers.",
        version=resolved.app_version,
        lifespan=lifespan,
        # A list of every route is no use to visitors of a hosted copy.
        openapi_url=None if resolved.in_production else "/openapi.json",
    )
    application.state.settings = resolved
    application.state.engine = engine
    application.state.session_factory = create_session_factory(engine)
    application.state.notes_sync = NotesSync(
        resolved, application.state.session_factory, notion_client
    )
    application.state.accounts = Accounts(resolved, application.state.session_factory)
    application.state.visitor_limits = VisitorLimits()
    application.state.mailer = Mailer(resolved)
    application.state.google = GoogleSignIn(resolved, google_client)
    application.state.bot_check = BotCheck(resolved, turnstile_client)
    application.state.answers = AnswerStreams()
    application.state.reference_lists = ReferenceLists()
    application.state.storage = PdfStorage(
        resolved.storage_dir,
        per_person=int(resolved.storage_per_person_gb * GB) if resolved.in_production else None,
    )
    application.state.memory = ChatMemory(resolved.storage_dir)
    application.state.deleted = DeletedItems(resolved.storage_dir)
    hosted = HostedModels(
        resolved,
        CostLog(application.state.session_factory, resolved).record,
        PlanLimits(resolved, application.state.session_factory).allow,
        http=hosted_http,
    )
    application.state.hosted = hosted
    application.state.team_keys = None
    if resolved.in_production and resolved.team_keys_secret and hosted.provider is not None:
        team_keys = TeamKeys(
            application.state.session_factory,
            KeyLock(resolved.team_keys_secret),
            hosted.provider,
            hosted.connect,
        )
        hosted.more_keys = team_keys.for_viewer
        application.state.team_keys = team_keys
    choice = build_choice(resolved, model_client, explainer or hosted.explainer())
    application.state.explainer = choice
    arxiv = ArxivProvider(arxiv_client)
    datacite = DataCiteProvider(datacite_client)
    # OpenAlex answers without a key too, on a smaller daily allowance.
    openalex = OpenAlexProvider(
        openalex_client,
        api_key=(
            resolved.openalex_api_key.get_secret_value() if resolved.openalex_api_key else None
        ),
    )
    scholar = SemanticScholarProvider(
        scholar_client,
        api_key=(
            resolved.semantic_scholar_api_key.get_secret_value()
            if resolved.semantic_scholar_api_key
            else None
        ),
    )
    application.state.retractions = Retractions(
        application.state.session_factory, retraction_lookup or openalex.by_dois
    )
    sources: list[tuple[str, TitleSearch]] = [
        ("semantic_scholar", scholar.match_title),
        ("openalex", openalex.search_title),
        ("arxiv", arxiv.search_title),
    ]
    application.state.checker = checker or PaperChecker(sources)
    # Reading maps, literature reviews and the chat about either find papers the same way; the
    # reader of a map or a chat is waiting on the page, so those searches are cut off sooner.
    quick_search = LiteratureSearch(
        openalex=openalex, scholar=scholar, arxiv=arxiv, datacite=datacite, time_limit=15.0
    )
    application.state.map_finder = map_finder or ReadingMapFinder(quick_search)
    application.state.list_search = literature_search or quick_search
    crossref = crossref or CrossrefProvider(
        crossref_client, mailto=resolved.crossref_mailto or None
    )
    review_search = literature_search or LiteratureSearch(
        openalex=openalex, scholar=scholar, arxiv=arxiv, datacite=datacite
    )
    application.state.reviews = ReviewRunner(
        review_search,
        application.state.explainer,
        application.state.session_factory,
        crossref=crossref,
        overnight_dir=resolved.storage_dir / "overnight",
    )
    application.state.manuscripts = ManuscriptChecker(
        application.state.explainer, application.state.session_factory
    )
    application.state.assisted_reviews = AssistedReviews(review_search, application.state.reviews)
    application.state.prereqs = PrereqStore(resolved.storage_dir)
    application.state.summaries = SummaryStore(resolved.storage_dir)
    application.state.comparisons = ComparisonStore(resolved.storage_dir)
    application.state.concepts = ConceptStore(resolved.storage_dir)
    fetcher = PdfFetcher(
        pdf_client,
        max_bytes=resolved.max_pdf_bytes,
        allow_private_hosts=resolved.allow_private_pdf_hosts,
    )
    application.state.web_pages = web_pages or WebPageReader(fetcher.page)
    application.state.code = CodeShelf(resolved.storage_dir / "code", download_code or fetcher.file)
    application.state.importer = importer or LinkImporter(
        arxiv=arxiv,
        openalex=openalex,
        fetcher=fetcher,
        arxiv_pdf_base_url=resolved.arxiv_pdf_base_url,
        crossref=crossref,
    )
    application.state.details = DetailsLookup(
        application.state.importer.identify,
        application.state.storage,
        application.state.session_factory,
    )
    application.state.guides = GuideExtra(
        application.state.explainer,
        application.state.checker,
        application.state.prereqs,
        application.state.session_factory,
        prefetch=application.state.importer.prefetch,
    )
    application.state.prep = PaperPrep(
        resolved.storage_dir,
        application.state.explainer,
        application.state.session_factory,
        # Notes take a laptop's own model many minutes, and use up a ChatGPT plan's limits.
        notes_wanted=lambda: not choice.own and hosted.provider is not Provider.CHATGPT,
        extras=[
            application.state.guides,
            SummaryExtra(application.state.explainer, application.state.summaries),
        ],
    )
    application.state.zotero = zotero or ZoteroClient(
        zotero_client, max_bytes=resolved.max_pdf_bytes
    )
    application.add_middleware(CleanTextMiddleware)
    application.add_middleware(RequestObservabilityMiddleware)
    application.add_middleware(
        CORSMiddleware,
        allow_origins=resolved.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    application.include_router(api_router, prefix=resolved.api_prefix)
    application.include_router(ai_model.callback_router)

    @application.exception_handler(NoRoomError)
    async def no_room(_: Request, error: NoRoomError) -> JSONResponse:
        return JSONResponse({"detail": str(error)}, status.HTTP_413_CONTENT_TOO_LARGE)

    @application.get("/")
    async def root() -> dict[str, str]:
        return {"name": "IntuitRead API", "docs": "/docs"}

    if not resolved.in_production:

        @application.get("/metrics", include_in_schema=False)
        async def metrics() -> Response:
            return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)

    return application


app = create_app()
