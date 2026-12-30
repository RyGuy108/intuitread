from functools import partial
from typing import Annotated

from fastapi import Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.model_choice import ModelChoice
from app.api.answer_stream import AnswerStreams
from app.api.discard import discard_paper
from app.db.models import Paper
from app.db.session import get_session
from app.providers.zotero import ZoteroClient
from app.services.assisted_review import AssistedReviews
from app.services.chat_memory import ChatMemory
from app.services.code_shelf import CodeShelf
from app.services.concepts import ConceptStore
from app.services.details_lookup import DetailsLookup
from app.services.importer import LinkImporter
from app.services.literature_review import ReviewRunner
from app.services.literature_search import LiteratureSearch
from app.services.manuscript_check import ManuscriptChecker
from app.services.organizer import Organizer
from app.services.paper_check import PaperChecker
from app.services.paper_extras import GuideExtra
from app.services.paper_prep import PaperPrep
from app.services.prerequisites import PrereqStore
from app.services.reading_map import ReadingMapFinder
from app.services.references import ReferenceLists
from app.services.storage import PdfStorage
from app.services.structured_summary import SummaryStore
from app.services.take_comparison import ComparisonStore
from app.services.web_page import WebPageReader

SessionDep = Annotated[AsyncSession, Depends(get_session)]


def get_storage(request: Request) -> PdfStorage:
    storage: PdfStorage = request.app.state.storage
    return storage


def get_memory(request: Request) -> ChatMemory:
    memory: ChatMemory = request.app.state.memory
    return memory


def get_explainer(request: Request) -> ModelChoice:
    explainer: ModelChoice = request.app.state.explainer
    return explainer


def get_prep(request: Request) -> PaperPrep:
    prep: PaperPrep = request.app.state.prep
    return prep


def get_details(request: Request) -> DetailsLookup:
    details: DetailsLookup = request.app.state.details
    return details


def get_importer(request: Request) -> LinkImporter:
    importer: LinkImporter = request.app.state.importer
    return importer


def get_web_pages(request: Request) -> WebPageReader:
    pages: WebPageReader = request.app.state.web_pages
    return pages


def get_code(request: Request) -> CodeShelf:
    code: CodeShelf = request.app.state.code
    return code


def get_zotero(request: Request) -> ZoteroClient:
    zotero: ZoteroClient = request.app.state.zotero
    return zotero


def get_checker(request: Request) -> PaperChecker:
    checker: PaperChecker = request.app.state.checker
    return checker


def get_prereqs(request: Request) -> PrereqStore:
    prereqs: PrereqStore = request.app.state.prereqs
    return prereqs


def get_summaries(request: Request) -> SummaryStore:
    summaries: SummaryStore = request.app.state.summaries
    return summaries


def get_comparisons(request: Request) -> ComparisonStore:
    comparisons: ComparisonStore = request.app.state.comparisons
    return comparisons


def get_concepts(request: Request) -> ConceptStore:
    concepts: ConceptStore = request.app.state.concepts
    return concepts


def get_map_finder(request: Request) -> ReadingMapFinder:
    finder: ReadingMapFinder = request.app.state.map_finder
    return finder


def get_list_search(request: Request) -> LiteratureSearch:
    search: LiteratureSearch = request.app.state.list_search
    return search


def get_review_runner(request: Request) -> ReviewRunner:
    runner: ReviewRunner = request.app.state.reviews
    return runner


def get_manuscripts(request: Request) -> ManuscriptChecker:
    manuscripts: ManuscriptChecker = request.app.state.manuscripts
    return manuscripts


def get_assisted_reviews(request: Request) -> AssistedReviews:
    reviews: AssistedReviews = request.app.state.assisted_reviews
    return reviews


def get_guides(request: Request) -> GuideExtra:
    guides: GuideExtra = request.app.state.guides
    return guides


def get_answers(request: Request) -> AnswerStreams:
    answers: AnswerStreams = request.app.state.answers
    return answers


def get_reference_lists(request: Request) -> ReferenceLists:
    lists: ReferenceLists = request.app.state.reference_lists
    return lists


def get_organizer(request: Request) -> Organizer:
    state = request.app.state
    return Organizer(
        state.explainer,
        state.list_search,
        state.importer,
        state.storage,
        state.details,
        state.deleted,
        partial(discard_paper, state),
    )


OrganizerDep = Annotated[Organizer, Depends(get_organizer)]
AnswersDep = Annotated[AnswerStreams, Depends(get_answers)]
ReviewRunnerDep = Annotated[ReviewRunner, Depends(get_review_runner)]
ManuscriptsDep = Annotated[ManuscriptChecker, Depends(get_manuscripts)]
AssistedReviewsDep = Annotated[AssistedReviews, Depends(get_assisted_reviews)]
GuideDep = Annotated[GuideExtra, Depends(get_guides)]
MapFinderDep = Annotated[ReadingMapFinder, Depends(get_map_finder)]
ListSearchDep = Annotated[LiteratureSearch, Depends(get_list_search)]
ReferenceListsDep = Annotated[ReferenceLists, Depends(get_reference_lists)]
CheckerDep = Annotated[PaperChecker, Depends(get_checker)]
PrereqDep = Annotated[PrereqStore, Depends(get_prereqs)]
SummaryDep = Annotated[SummaryStore, Depends(get_summaries)]
ComparisonDep = Annotated[ComparisonStore, Depends(get_comparisons)]
ConceptDep = Annotated[ConceptStore, Depends(get_concepts)]
CodeDep = Annotated[CodeShelf, Depends(get_code)]
StorageDep = Annotated[PdfStorage, Depends(get_storage)]
MemoryDep = Annotated[ChatMemory, Depends(get_memory)]
ExplainerDep = Annotated[ModelChoice, Depends(get_explainer)]
PrepDep = Annotated[PaperPrep, Depends(get_prep)]
DetailsDep = Annotated[DetailsLookup, Depends(get_details)]
ImporterDep = Annotated[LinkImporter, Depends(get_importer)]
WebPagesDep = Annotated[WebPageReader, Depends(get_web_pages)]
ZoteroDep = Annotated[ZoteroClient, Depends(get_zotero)]


async def load_paper(session: AsyncSession, paper_id: str) -> Paper:
    paper = await session.get(Paper, paper_id)
    if paper is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="paper not found")
    return paper
