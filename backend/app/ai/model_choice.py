"""Which AI answers: Claude or ChatGPT (see hosted_models), or the reader's own model.

The choice is made in the app and can change while it runs, so everything that uses the AI holds
the one ``ModelChoice``, which passes each call on to whichever is chosen now. When that one fails,
the error is shown. Nothing ever falls back to another: someone who picked a model on their own
computer to keep a paper private must be able to rely on that.
"""

import logging
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path

import httpx
from pydantic import BaseModel, ValidationError

from app.ai.base import (
    AIProviderError,
    ChatDraft,
    ChatRequest,
    CheckClaimsRequest,
    CiteDraft,
    CiteRequest,
    ClaimChecksDraft,
    ClaimsDraft,
    CompareDraft,
    CompareRequest,
    ConceptDraft,
    ConceptRequest,
    ConnectDraft,
    ConnectRequest,
    DigestRequest,
    EvidenceDraft,
    EvidenceRequest,
    ExplainDraft,
    Explainer,
    ExplainRequest,
    FindClaimsRequest,
    FolderContext,
    FolderDraft,
    FolderRequest,
    Kept,
    Level,
    ListChatDraft,
    ListChatRequest,
    ListContext,
    OrganizeDraft,
    OrganizeRequest,
    PaperContext,
    PrereqDraft,
    PrereqRequest,
    ReadingMapDraft,
    ReadingMapRequest,
    ReviewPlanDraft,
    ReviewPlanRequest,
    ScreenDraft,
    ScreenRequest,
    SummaryDraft,
    SummaryRequest,
    ThemeDraft,
    ThemeRequest,
)
from app.ai.custom_explainer import CustomExplainer
from app.ai.model_server import Location, ModelClient, ModelServer, ServerKind
from app.ai.private_file import write_private
from app.services.evidence_validator import validate_quotes

logger = logging.getLogger(__name__)


class SavedModel(BaseModel):
    """The reader's own model, as kept in ``<storage>/settings/model.json``."""

    active: bool = False
    address: str
    model: str
    api_key: str | None = None
    # As typed by the reader; None leaves it to IntuitRead.
    context_tokens: int | None = None
    # What the server said when the model was chosen.
    kind: ServerKind
    base: str
    context_used: int
    location: Location
    vision: bool | None = None
    thinking: bool = False

    def server(self) -> ModelServer:
        return ModelServer(
            kind=self.kind,
            address=self.base,
            model=self.model,
            context_tokens=self.context_used,
            location=self.location,
            vision=self.vision,
            thinking=self.thinking,
        )


class Connector:
    """Makes connections to the reader's model."""

    def __init__(
        self, http: httpx.AsyncClient, *, localhost_alias: str | None = None, enabled: bool = True
    ) -> None:
        self._http = http
        self._alias = localhost_alias
        self.enabled = enabled

    def client(self, api_key: str | None) -> ModelClient:
        return ModelClient(self._http, api_key=api_key, localhost_alias=self._alias)


class ModelChoice:
    def __init__(self, default: Explainer, path: Path, connect: Connector) -> None:
        self.default = default
        self.connector = connect
        self._path = path
        self.saved = self._load() if connect.enabled else None
        self._own = self._build()

    @property
    def own(self) -> CustomExplainer | None:
        """The reader's model, when it is the one that answers."""
        return self._own

    @property
    def current(self) -> Explainer:
        return self._own or self.default

    @property
    def name(self) -> str:
        return self.current.name

    def _build(self) -> CustomExplainer | None:
        saved = self.saved
        if saved is None or not saved.active:
            return None
        return CustomExplainer(self.connector.client(saved.api_key), saved.server())

    def _load(self) -> SavedModel | None:
        try:
            return SavedModel.model_validate_json(self._path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None
        except (OSError, ValidationError):
            logger.warning("model_choice.unreadable", exc_info=True)
            return None

    def save(self, saved: SavedModel) -> None:
        write_private(self._path, saved.model_dump_json(indent=2))
        self.saved = saved
        self._own = self._build()

    def use_hosted(self, explainer: Explainer) -> None:
        """Answer with this one from now on, in place of the reader's own model."""
        self.default = explainer
        self.use_default()

    def use_default(self) -> None:
        if self.saved is not None and self.saved.active:
            self.save(self.saved.model_copy(update={"active": False}))

    # Every feature, passed on ------------------------------------------------------------------

    async def explain(self, paper: PaperContext, request: ExplainRequest) -> ExplainDraft:
        return await self.current.explain(paper, request)

    async def chat(self, paper: PaperContext, request: ChatRequest) -> ChatDraft:
        return await self.current.chat(paper, request)

    async def digest(self, paper: PaperContext, request: DigestRequest) -> str:
        return await self.current.digest(paper, request)

    async def keep_ready(self, saved_as: str, load: Callable[[], Awaitable[Kept]]) -> None:
        await self.current.keep_ready(saved_as, load)

    async def cite(self, paper: PaperContext, request: CiteRequest) -> CiteDraft:
        return await self.current.cite(paper, request)

    async def find_evidence(self, paper: PaperContext, request: EvidenceRequest) -> EvidenceDraft:
        return await self.current.find_evidence(paper, request)

    def evidence_cost(self, paper: PaperContext, request: EvidenceRequest) -> float | None:
        return self.current.evidence_cost(paper, request)

    async def structured_summary(
        self, paper: PaperContext, request: SummaryRequest
    ) -> SummaryDraft:
        return await self.current.structured_summary(paper, request)

    async def compare_take(self, paper: PaperContext, request: CompareRequest) -> CompareDraft:
        return await self.current.compare_take(paper, request)

    async def prerequisites(self, paper: PaperContext, request: PrereqRequest) -> PrereqDraft:
        return await self.current.prerequisites(paper, request)

    async def teach(self, paper_id: str, request: ConceptRequest) -> ConceptDraft:
        return await self.current.teach(paper_id, request)

    async def list_chat(self, listed: ListContext, request: ListChatRequest) -> ListChatDraft:
        return await self.current.list_chat(listed, request)

    async def ask_folder(self, folder: FolderContext, request: FolderRequest) -> FolderDraft:
        return await self.current.ask_folder(folder, request)

    async def organize(self, request: OrganizeRequest) -> OrganizeDraft:
        return await self.current.organize(request)

    async def connect(self, paper_id: str, request: ConnectRequest) -> ConnectDraft:
        return await self.current.connect(paper_id, request)

    async def find_claims(self, request: FindClaimsRequest) -> ClaimsDraft:
        return await self.current.find_claims(request)

    async def check_claims(self, request: CheckClaimsRequest) -> ClaimChecksDraft:
        return await self.current.check_claims(request)

    async def reading_map(self, request: ReadingMapRequest) -> ReadingMapDraft:
        return await self.current.reading_map(request)

    async def plan_review(self, request: ReviewPlanRequest) -> ReviewPlanDraft:
        return await self.current.plan_review(request)

    async def screen_papers(self, request: ScreenRequest) -> ScreenDraft:
        return await self.current.screen_papers(request)

    async def map_themes(self, request: ThemeRequest) -> ThemeDraft:
        return await self.current.map_themes(request)


# Trying a model out ----------------------------------------------------------------------------

FORMAT_TRIAL = "Answers in the format IntuitRead needs"
# Made up, so that the answers can only come from the text.
SAMPLE = PaperContext(
    "sample",
    "Night Watering of Rooftop Tomatoes",
    ["R. Okafor"],
    [
        (
            1,
            "Night Watering of Rooftop Tomatoes\nWe grew 48 tomato plants on a flat roof in "
            "Lisbon for one summer. Half were watered at noon and half at night. All plants "
            "received two litres of water a day.",
        ),
        (
            2,
            "Results. Plants watered at night produced 31 percent more fruit by weight than "
            "plants watered at noon. We attribute the difference to lower evaporation, although "
            "we did not measure soil moisture directly.",
        ),
    ],
)


@dataclass(frozen=True)
class Trial:
    name: str
    passed: bool
    detail: str = ""


@dataclass(frozen=True)
class TrialReport:
    trials: list[Trial]
    seconds: float


async def try_out(explainer: Explainer) -> TrialReport:
    """Two short questions on a made-up paper: can the model answer from the text in the right
    format, quote it exactly, and say so when the text has no answer? Passing says the features
    will work, not that explanations of a hard paper will be right."""
    started = time.monotonic()
    question = "How much more fruit did the plants watered at night produce?"
    try:
        known = await explainer.chat(SAMPLE, ChatRequest(question, Level.UNDERGRAD))
        checked = validate_quotes(SAMPLE.pages, known.quotes)
        unknown = await explainer.chat(
            SAMPLE, ChatRequest("Which fertiliser did the authors use?", Level.UNDERGRAD)
        )
    except AIProviderError as error:
        spent = time.monotonic() - started
        return TrialReport(
            [Trial("Answers in the format IntuitRead needs", False, str(error))], spent
        )
    said = " ".join(unknown.answer.split())
    admits = any(
        words in said.lower().replace("\u2019", "'")
        for words in ("n't", " not ", "no mention", "no information", "unspecified", "cannot")
    )
    exact = bool(checked.citations) and not checked.rejected
    return TrialReport(
        [
            Trial(FORMAT_TRIAL, bool(known.answer.strip())),
            Trial("Finds the answer in the text", "31" in known.answer, known.answer.strip()[:300]),
            Trial(
                "Quotes the text word for word",
                exact,
                "" if exact else "IntuitRead drops quotes that are not in the paper.",
            ),
            Trial("Says so when the text has no answer", admits, said[:300]),
        ],
        time.monotonic() - started,
    )
