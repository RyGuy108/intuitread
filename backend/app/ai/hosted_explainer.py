"""The features of IntuitRead on a hosted model: what is asked, of which model, and what is cached.

Claude and ChatGPT differ only in how a request is sent (see ``_request`` in each of them), so a
prompt, a quote rule or a saving made here holds for both.
"""

import asyncio
import json
import time
from abc import ABC, abstractmethod
from collections import Counter
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any

from pydantic import BaseModel, ValidationError
from pydantic_core import from_json

from app.ai.base import (
    AIProviderError,
    AIRefusedError,
    AIUse,
    AnswerWatcher,
    ChangeKind,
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
    ExplainDraft,
    ExplainRequest,
    FindClaimsRequest,
    FolderContext,
    FolderDraft,
    FolderRequest,
    KeyTerm,
    LibraryChatDraft,
    LibraryChatRequest,
    LibraryContext,
    ListChatDraft,
    ListChatRequest,
    ListContext,
    MapPick,
    OrganizeDraft,
    OrganizeRequest,
    PaperContext,
    PaperSuggestion,
    PrereqDraft,
    PrereqRequest,
    ReadingMapDraft,
    ReadingMapRequest,
    Relation,
    ReviewPlanDraft,
    ReviewPlanRequest,
    ScreenDraft,
    ScreenRequest,
    Stance,
    SummaryDraft,
    SummaryPoint,
    SummaryRequest,
    SummarySection,
    TakePoint,
    TakeVerdict,
    Task,
    ThemeDraft,
    ThemeRequest,
    UseLimiter,
    UseRecorder,
)
from app.ai.pricing import Tokens
from app.ai.prompts import (
    CHECK_CLAIMS_SYSTEM_PROMPT,
    CLAIMS_SYSTEM_PROMPT,
    CONCEPT_SYSTEM_PROMPT,
    CONNECT_SYSTEM_PROMPT,
    FOLDER_SYSTEM_PROMPT,
    LIBRARY_SYSTEM_PROMPT,
    LIST_SYSTEM_PROMPT,
    ORGANIZE_SYSTEM_PROMPT,
    READING_MAP_SYSTEM_PROMPT,
    REVIEW_PLAN_SYSTEM_PROMPT,
    SCREEN_SYSTEM_PROMPT,
    SYSTEM_PROMPT,
    THEME_SYSTEM_PROMPT,
    chat_instruction,
    check_claims_instruction,
    cite_instruction,
    claims_instruction,
    compare_instruction,
    concept_instruction,
    connect_instruction,
    digest_instruction,
    draft_prerequisites_instruction,
    draft_summary_instruction,
    explain_instruction,
    folder_block,
    folder_instruction,
    library_block,
    library_chat_instruction,
    list_block,
    list_chat_instruction,
    organize_block,
    organize_instruction,
    paper_block,
    prerequisites_instruction,
    reading_map_instruction,
    record_block,
    review_plan_instruction,
    screen_instruction,
    summary_instruction,
    theme_instruction,
)

LOW, MEDIUM, HIGH = "low", "medium", "high"
# IntuitRead's own choice for each task (see ``_effort_for``), instead of one level for all.
RECOMMENDED = "recommended"
DEEP_EFFORTS = ("xhigh", "max")

# One output format for every call on a paper. The API renders the format into the prompt, so a
# different schema per call type (as explain and chat once had) throws the cached paper away
# each time the reader switches between them.
OUTPUT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "organize": {"type": "boolean"},
        "answer": {"type": "string"},
        "key_terms": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "term": {"type": "string"},
                    "meaning": {"type": "string"},
                    "example": {"type": "string"},
                    "in_paper": {"type": "string"},
                },
                "required": ["term", "meaning", "example", "in_paper"],
                "additionalProperties": False,
            },
        },
        "quotes": {"type": "array", "items": {"type": "string"}},
        "papers": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "first_author": {"type": "string"},
                    "year": {"type": "string"},
                    "reason": {"type": "string"},
                    "optional": {"type": "boolean"},
                },
                "required": ["title", "first_author", "year", "reason", "optional"],
                "additionalProperties": False,
            },
        },
        "points": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "section": {"type": "string", "enum": [s.value for s in SummarySection]},
                    "text": {"type": "string"},
                    "quotes": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["section", "text", "quotes"],
                "additionalProperties": False,
            },
        },
        "comparison": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "verdict": {"type": "string", "enum": [v.value for v in TakeVerdict]},
                    "claim": {"type": "string"},
                    "text": {"type": "string"},
                    "quotes": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["verdict", "claim", "text", "quotes"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["organize", "answer", "key_terms", "quotes", "papers", "points", "comparison"],
    "additionalProperties": False,
}

# The chat about a list caches the list, not a paper, so it has a format of its own. `searches`
# comes early: whether to look further is decided before a word of the answer is written. So is
# whether this is a question at all (``organize``).
LIST_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "organize": {"type": "boolean"},
        "searches": {"type": "array", "items": {"type": "string"}},
        **{name: OUTPUT_SCHEMA["properties"][name] for name in ("answer", "quotes", "papers")},
    },
    "required": ["organize", "searches", "answer", "quotes", "papers"],
    "additionalProperties": False,
}

# The same for a question about a folder. What it cites are numbers of sentences it was shown, so
# there is nothing to copy out word by word, which is what takes a model the longest.
FOLDER_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "organize": {"type": "boolean"},
        "look_for": {"type": "array", "items": {"type": "string"}},
        "answer": {"type": "string"},
    },
    "required": ["organize", "look_for", "answer"],
    "additionalProperties": False,
}

# The fields with which a reply can put the answer off.
PUTS_OFF = ("organize", "searches", "look_for")


def answer_only(schema: dict[str, Any]) -> dict[str, Any]:
    """The format without the ways to put an answer off (see ``must_answer``). Not used for every
    answer that must be one, as another format loses the cached papers."""
    fields = {k: v for k, v in schema["properties"].items() if k not in PUTS_OFF}
    return schema | {"properties": fields, "required": list(fields)}


# The answer comes last, so that it says what the changes are and not what they might be.
ORGANIZE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "searches": {"type": "array", "items": {"type": "string"}},
        "changes": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "kind": {"type": "string", "enum": [k.value for k in ChangeKind]},
                    "target": {"type": "string"},
                    "into": {"type": "string"},
                    "name": {"type": "string"},
                    "items": {"type": "array", "items": {"type": "string"}},
                    "position": {"type": "integer"},
                    "status": {"type": "string"},
                },
                "required": ["kind", "target", "into", "name", "items", "position", "status"],
                "additionalProperties": False,
            },
        },
        "answer": {"type": "string"},
    },
    "required": ["searches", "changes", "answer"],
    "additionalProperties": False,
}
CONNECT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "connections": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "sentence": {"type": "integer"},
                    # Before the relation, so that the relation is judged from it.
                    "note": {"type": "string"},
                    "relation": {"type": "string", "enum": [r.value for r in Relation]},
                },
                "required": ["sentence", "note", "relation"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["connections"],
    "additionalProperties": False,
}
CLAIMS_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "claims": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "sentence": {"type": "integer"},
                    "cited_in": {"type": "integer"},
                    "look_for": {"type": "string"},
                },
                "required": ["sentence", "cited_in", "look_for"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["claims"],
    "additionalProperties": False,
}
CHECKS_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "checks": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "claim": {"type": "integer"},
                    # Before the evidence, so that each stance is judged from it.
                    "note": {"type": "string"},
                    "evidence": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "sentence": {"type": "integer"},
                                "stance": {"type": "string", "enum": [s.value for s in Stance]},
                            },
                            "required": ["sentence", "stance"],
                            "additionalProperties": False,
                        },
                    },
                },
                "required": ["claim", "note", "evidence"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["checks"],
    "additionalProperties": False,
}
CONCEPT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "answer": {"type": "string"},
        "builds_on": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"term": {"type": "string"}, "meaning": {"type": "string"}},
                "required": ["term", "meaning"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["answer", "builds_on"],
    "additionalProperties": False,
}

# Literature reviews send no paper to cache, so they can use formats of their own.
PLAN_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "queries": {"type": "array", "items": {"type": "string"}},
        "criteria": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["queries", "criteria"],
    "additionalProperties": False,
}
SCREEN_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "ratings": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "number": {"type": "integer"},
                    # The sentence comes first, so that the reason is written from it.
                    "quote": {"type": "string"},
                    "reason": {"type": "string"},
                    "score": {"type": "integer"},
                },
                "required": ["number", "quote", "reason", "score"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["ratings"],
    "additionalProperties": False,
}

THEME_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "themes": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "summary": {"type": "string"},
                    "numbers": {"type": "array", "items": {"type": "integer"}},
                },
                "required": ["name", "summary", "numbers"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["themes"],
    "additionalProperties": False,
}


class Output(BaseModel):
    organize: bool = False
    answer: str
    key_terms: list[KeyTerm] = []
    quotes: list[str] = []
    papers: list[PaperSuggestion] = []
    points: list[SummaryPoint] = []
    comparison: list[TakePoint] = []


class Keep(StrEnum):
    """How long the prompt up to the end of a block should stay in the model's cache."""

    LONG = "long"
    SHORT = "short"


@dataclass(frozen=True)
class Block:
    """A part of the instructions. The same blocks in the same order are read from the cache."""

    text: str
    keep: Keep | None = None


@dataclass(frozen=True)
class Question:
    text: str
    image_png: bytes | None = None


@dataclass(frozen=True)
class Call:
    model: str
    system: list[Block]
    question: Question
    schema: dict[str, Any]
    effort: str
    max_tokens: int
    # What a listener hears of a reply that is still being written: its answer, or something else
    # read from the JSON so far.
    read: Callable[[str], str]


class Stop(StrEnum):
    DONE = "done"
    REFUSED = "refused"
    CUT_OFF = "cut_off"
    WRONG_SHAPE = "wrong_shape"


@dataclass(frozen=True)
class Reply:
    # The JSON the model wrote.
    text: str
    stop: Stop
    # The billed tokens, by model.
    uses: list[tuple[str, Tokens]] = field(default_factory=list)


@dataclass(frozen=True)
class Models:
    """Which model does what."""

    # The strongest: hard questions, reading maps and literature reviews.
    strong: str
    # Everything the reader sees about one paper. It is one model because the prompt cache is
    # kept per model.
    reader: str
    # The background reading notes.
    notes: str
    # The first pass over a review's abstracts. The strongest model then rates the best again.
    screen: str
    # The first version of a paper's Guide and summary. None: the reader model writes them.
    draft: str | None = None


class HostedExplainer(ABC):
    name: str
    # What to call it in messages to the reader.
    label: str
    # The fewest tokens a request may ask for.
    _least_tokens = 1
    # Whether the reader's subscription pays, and not an API key.
    on_plan = False

    def __init__(
        self,
        models: Models,
        *,
        effort: str,
        max_tokens: int,
        long_term: float,
        short_term: float,
        record: UseRecorder | None = None,
        allow: UseLimiter | None = None,
    ) -> None:
        self.models = models
        self._model = models.strong
        self._reader_model = models.reader
        self._notes_model = models.notes
        self._screen_model = models.screen
        self._draft_model = models.draft or models.reader
        self.effort = effort
        self._max_tokens = max_tokens
        self._long_term = long_term
        self._short_term = short_term
        # Tokens used since this model was chosen, by kind.
        self.usage: Counter[str] = Counter()
        self._record = record
        self._allow = allow
        # By model, effort and paper: when the cached paper was last used, and the call loading it
        # now.
        self._used_at: dict[tuple[str, str, str], float] = {}
        self._loading: dict[tuple[str, str, str], asyncio.Event] = {}

    async def explain(self, paper: PaperContext, request: ExplainRequest) -> ExplainDraft:
        question = Question(explain_instruction(request), request.image_png)
        out = await self._call(
            paper, question, Task.EXPLAIN, hard=request.hard, on_text=request.on_text
        )
        return ExplainDraft(explanation=out.answer, key_terms=out.key_terms, quotes=out.quotes)

    async def chat(self, paper: PaperContext, request: ChatRequest) -> ChatDraft:
        # Earlier turns come from the memory file inside the instruction, so explanations and
        # chat answers share one history.
        question = Question(chat_instruction(request))
        out = await self._call(
            paper, question, Task.QUESTION, hard=request.hard, on_text=request.on_text
        )
        return ChatDraft(organize=out.organize, answer=out.answer, quotes=out.quotes)

    async def digest(self, paper: PaperContext, request: DigestRequest) -> str:
        question = Question(digest_instruction(request))
        if self._notes_model != self._reader_model and request.on_start is not None:
            request.on_start()  # the notes fill a cache of their own: nothing to wait for
        try:
            out = await self._call(
                paper, question, Task.NOTES, model=self._notes_model, on_start=request.on_start
            )
        except AIRefusedError:
            if self._notes_model == self._reader_model:
                raise
            # The small model has no other to fall back on, and turns some biology papers away.
            out = await self._call(paper, question, Task.NOTES, on_start=request.on_start)
        return out.answer

    async def keep_ready(self, paper_id: str, load: Callable[[], Awaitable[PaperContext]]) -> None:
        """Use the cached paper once more when it is about to be forgotten. Each use, at a small
        fraction of the price of loading it, keeps it for another full term."""
        key = (self._reader_model, self._effort_for(self._reader_model), paper_id)
        term = self._long_term
        idle = time.monotonic() - self._used_at.get(key, float("-inf"))
        if not term * 0.7 <= idle < term * 0.97:
            return  # used not long ago, or already forgotten: loading it again is not worth it
        last = self._used_at[key]
        self._used_at[key] = time.monotonic()  # so that a second tab does not do the same
        try:
            # The request must match the others up to the cached part, output format included;
            # that rules out asking for no output at all, so it asks for as little as it may.
            await self._ask(
                self._reader_model,
                self._paper_system(await load(), Keep.LONG),
                Question("Reply with an empty answer."),
                OUTPUT_SCHEMA,
                Task.KEEP_READY,
                paper_id=paper_id,
                max_tokens=self._least_tokens,
            )
        except BaseException:
            self._used_at[key] = last
            raise

    async def cite(self, paper: PaperContext, request: CiteRequest) -> CiteDraft:
        out = await self._call(paper, Question(cite_instruction(request)), Task.FIND)
        return CiteDraft(quotes=out.quotes)

    async def structured_summary(
        self, paper: PaperContext, request: SummaryRequest
    ) -> SummaryDraft:
        out, first_draft = await self._draft(
            paper,
            Task.SUMMARY,
            request,
            first=draft_summary_instruction(request),
            usual=summary_instruction(request),
        )
        return SummaryDraft(points=out.points, terms=out.key_terms, first_draft=first_draft)

    async def compare_take(self, paper: PaperContext, request: CompareRequest) -> CompareDraft:
        question = Question(compare_instruction(request))
        on_points = request.on_points
        out = await self._call(
            paper,
            question,
            Task.COMPARE,
            on_text=point_watcher(on_points, _partial) if on_points else None,
            read=str,  # the whole reply: the points are picked out of it
        )
        return CompareDraft(points=out.comparison)

    async def prerequisites(self, paper: PaperContext, request: PrereqRequest) -> PrereqDraft:
        out, first_draft = await self._draft(
            paper,
            Task.GUIDE,
            request,
            first=draft_prerequisites_instruction(request),
            usual=prerequisites_instruction(request),
        )
        return PrereqDraft(
            overview=out.answer,
            concepts=out.key_terms,
            papers=out.papers,
            first_draft=first_draft,
        )

    async def teach(self, paper_id: str, request: ConceptRequest) -> ConceptDraft:
        # A few passages go along and not the paper, which would cost some ten times as much.
        # Most terms are well known, so the first try is a quick one.
        return await self._send_as(
            ConceptDraft,
            CONCEPT_SCHEMA,
            [Block(CONCEPT_SYSTEM_PROMPT)],
            Question(concept_instruction(request)),
            Task.CONCEPT,
            effort=self.usual_effort if request.earlier else LOW,
            model=self._reader_model,
            paper_id=paper_id,
            on_text=request.on_text,
        )

    async def _draft(
        self,
        paper: PaperContext,
        task: Task,
        request: SummaryRequest | PrereqRequest,
        *,
        first: str,
        usual: str,
    ) -> tuple[Output, bool]:
        """The Guide or summary, and whether the model for first drafts wrote it. ``first`` is
        what that model is asked, ``usual`` what the reader model is."""
        if not request.deeper and self._draft_model != self._reader_model:
            try:
                out = await self._call(
                    paper,
                    Question(first),
                    task,
                    model=self._draft_model,
                    on_start=request.on_start,
                )
                return out, True
            except AIRefusedError:
                pass  # as with the notes: the small model turns some biology papers away
        return await self._call(paper, Question(usual), task, on_start=request.on_start), False

    async def library_chat(
        self, library: LibraryContext, request: LibraryChatRequest
    ) -> LibraryChatDraft:
        # The library listing changes only when a paper is added or edited, so it is cached
        # between the reader's messages.
        system = [Block(LIBRARY_SYSTEM_PROMPT), Block(library_block(library), Keep.LONG)]
        out = await self._send(system, Question(library_chat_instruction(request)), Task.LIBRARY)
        return LibraryChatDraft(answer=out.answer, papers=out.papers)

    async def list_chat(self, listed: ListContext, request: ListChatRequest) -> ListChatDraft:
        # The list stays the same between questions; what the reader has done with it does not,
        # so that goes with the question.
        system = [Block(LIST_SYSTEM_PROMPT), Block(list_block(listed), Keep.LONG)]
        question = Question(list_chat_instruction(request))
        task = Task.REVIEW if listed.kind == "review" else Task.MAP
        return await self._send_as(
            ListChatDraft,
            answer_only(LIST_SCHEMA) if request.must_answer else LIST_SCHEMA,
            system,
            question,
            task,
            on_text=request.on_text,
        )

    async def ask_folder(self, folder: FolderContext, request: FolderRequest) -> FolderDraft:
        # The papers' openings stay the same between questions; the passages found do not.
        system = [Block(FOLDER_SYSTEM_PROMPT), Block(folder_block(folder), Keep.LONG)]
        return await self._send_as(
            FolderDraft,
            answer_only(FOLDER_SCHEMA) if request.must_answer else FOLDER_SCHEMA,
            system,
            Question(folder_instruction(request)),
            Task.FOLDER,
            model=self._reader_model,
            on_text=request.on_text,
        )

    async def organize(self, request: OrganizeRequest) -> OrganizeDraft:
        # Several requests tend to come in a row, and the papers stay the same between them.
        system = [Block(ORGANIZE_SYSTEM_PROMPT), Block(organize_block(request), Keep.SHORT)]
        return await self._send_as(
            OrganizeDraft,
            ORGANIZE_SCHEMA,
            system,
            Question(organize_instruction(request)),
            Task.ORGANIZE,
            model=self._reader_model,
            paper_id=request.paper_id,
        )

    async def connect(self, paper_id: str, request: ConnectRequest) -> ConnectDraft:
        # A few short judgements on passages that are on screen already, so quickness comes first.
        return await self._send_as(
            ConnectDraft,
            CONNECT_SCHEMA,
            [Block(CONNECT_SYSTEM_PROMPT)],
            Question(connect_instruction(request)),
            Task.CONNECT,
            effort=LOW,
            model=self._reader_model,
            paper_id=paper_id,
        )

    async def find_claims(self, request: FindClaimsRequest) -> ClaimsDraft:
        # Sorting sentences into two heaps takes little thought.
        return await self._send_as(
            ClaimsDraft,
            CLAIMS_SCHEMA,
            [Block(CLAIMS_SYSTEM_PROMPT)],
            Question(claims_instruction(request)),
            Task.DRAFT_CHECK,
            effort=LOW,
            model=self._reader_model,
        )

    async def check_claims(self, request: CheckClaimsRequest) -> ClaimChecksDraft:
        # Telling "says more than the source" from a fair paraphrase does.
        return await self._send_as(
            ClaimChecksDraft,
            CHECKS_SCHEMA,
            [Block(CHECK_CLAIMS_SYSTEM_PROMPT)],
            Question(check_claims_instruction(request)),
            Task.DRAFT_CHECK,
            effort=self.usual_effort,
            model=self._reader_model,
        )

    async def reading_map(self, request: ReadingMapRequest) -> ReadingMapDraft:
        system = [Block(READING_MAP_SYSTEM_PROMPT)]
        out = await self._send(system, Question(reading_map_instruction(request)), Task.MAP)
        return ReadingMapDraft(picks=picks_from_titles(out.papers, request))

    async def plan_review(self, request: ReviewPlanRequest) -> ReviewPlanDraft:
        system = [Block(REVIEW_PLAN_SYSTEM_PROMPT)]
        question = Question(review_plan_instruction(request))
        return await self._send_as(ReviewPlanDraft, PLAN_SCHEMA, system, question, Task.REVIEW)

    async def screen_papers(self, request: ScreenRequest) -> ScreenDraft:
        system = [Block(SCREEN_SYSTEM_PROMPT)]
        question = Question(screen_instruction(request))

        async def rate(model: str) -> ScreenDraft:
            # Many short, independent judgements: low effort keeps a review of 100 papers quick.
            draft = await self._send_as(
                ScreenDraft,
                SCREEN_SCHEMA,
                system,
                question,
                Task.REVIEW,
                effort=LOW,
                model=model,
            )
            return draft.model_copy(update={"first_pass": model != self._model})

        if request.closely:
            return await rate(self._model)
        try:
            return await rate(self._screen_model)
        except AIRefusedError:
            if self._screen_model == self._model:
                raise
            # The small model turns some biology papers away, and with them the whole batch.
            return await rate(self._model)

    async def map_themes(self, request: ThemeRequest) -> ThemeDraft:
        system = [Block(THEME_SYSTEM_PROMPT)]
        question = Question(theme_instruction(request))
        return await self._send_as(ThemeDraft, THEME_SCHEMA, system, question, Task.REVIEW)

    def _paper_system(self, paper: PaperContext, keep: Keep) -> list[Block]:
        # The instructions and the paper text form a stable prefix shared by every call on the
        # same paper, so the first cache breakpoint sits right after the paper. The Guide and
        # summary written on upload fill it, so the reader's first question reads the paper from
        # cache. The reading notes get a second breakpoint: they change once or twice per paper.
        return [
            Block(SYSTEM_PROMPT),
            Block(paper_block(paper), keep),
            Block(record_block(paper), keep if paper.digest.strip() else None),
        ]

    @property
    def usual_effort(self) -> str:
        """For what the reader sees, "Think harder" aside."""
        return self._effort_for(self._reader_model)

    @property
    def hard_effort(self) -> str:
        """For "Think harder"."""
        return self._effort_for(self._model, hard=True)

    def _effort_for(self, model: str, *, hard: bool = False) -> str:
        if self.effort == RECOMMENDED:
            # Medium is where both makers say to start. A question the reader marked as hard is
            # worth the wait for more. (Rating abstracts takes low: see screen_papers.)
            return HIGH if hard else MEDIUM
        # Extra effort is for what the reader sees. The small models' background work is not worth
        # paying more for.
        small = model in (self._notes_model, self._screen_model, self._draft_model)
        if small and model not in (self._reader_model, self._model) and self.effort != LOW:
            return MEDIUM
        return self.effort

    async def _call(
        self,
        paper: PaperContext,
        question: Question,
        task: Task,
        *,
        model: str | None = None,
        hard: bool = False,
        on_start: Callable[[], None] | None = None,
        on_text: AnswerWatcher | None = None,
        read: Callable[[str], str] | None = None,
    ) -> Output:
        model = model or (self._model if hard else self._reader_model)
        effort = self._effort_for(model, hard=hard)
        # Only the copy that everyday questions read is used all through a visit; the calls on the
        # others come close together, so they take the cheaper short term.
        everyday = (model, effort) == (self._reader_model, self.usual_effort)
        # A model caches the paper once for each effort: the level is written into the prompt.
        key = (model, effort, paper.paper_id)
        while (loading := self._loading.get(key)) is not None:
            # Another call is loading this paper: once it begins to answer, this one can read the
            # paper from the cache instead of paying to load it too. (If that call fails, the
            # next in line loads it.)
            await loading.wait()
        started = time.monotonic()
        term = self._long_term if everyday else self._short_term
        loaded: asyncio.Event | None = None
        if started - self._used_at.get(key, float("-inf")) >= term:
            loaded = self._loading[key] = asyncio.Event()

        def finish_loading() -> None:
            if loaded is not None and not loaded.is_set():
                loaded.set()
                del self._loading[key]

        def begun() -> None:
            self._used_at[key] = max(started, self._used_at.get(key, started))
            finish_loading()
            if on_start is not None:
                on_start()

        try:
            return await self._send_as(
                Output,
                OUTPUT_SCHEMA,
                self._paper_system(paper, Keep.LONG if everyday else Keep.SHORT),
                question,
                task,
                model=model,
                effort=effort,
                paper_id=paper.paper_id,
                on_start=begun,
                on_text=on_text,
                read=read,
            )
        finally:
            finish_loading()

    async def _send(self, system: list[Block], question: Question, task: Task) -> Output:
        return await self._send_as(Output, OUTPUT_SCHEMA, system, question, task)

    async def _send_as[Draft: BaseModel](
        self,
        shape: type[Draft],
        schema: dict[str, Any],
        system: list[Block],
        question: Question,
        task: Task,
        *,
        effort: str | None = None,
        model: str | None = None,
        paper_id: str | None = None,
        on_start: Callable[[], None] | None = None,
        on_text: AnswerWatcher | None = None,
        read: Callable[[str], str] | None = None,
    ) -> Draft:
        for retry in (True, False):
            reply = await self._ask(
                model or self._model,
                system,
                question,
                schema,
                task,
                effort=effort,
                paper_id=paper_id,
                on_start=on_start,
                on_text=on_text,
                read=read,
            )
            # Rarely, a reply does not fit the schema; the same request can then succeed.
            if reply.stop is not Stop.WRONG_SHAPE or not retry:
                break
        if reply.stop is Stop.REFUSED:
            raise AIRefusedError(f"{self.label} declined to answer this request")
        if reply.stop is Stop.CUT_OFF:
            raise AIProviderError(
                "the answer was cut off; try a smaller selection, or a lower effort under AI model"
            )
        if reply.stop is Stop.WRONG_SHAPE:
            raise AIProviderError(f"{self.label} returned an answer in the wrong shape")
        if not reply.text:
            raise AIProviderError(f"{self.label} returned no answer")
        try:
            return shape.model_validate(json.loads(reply.text))
        except (json.JSONDecodeError, ValidationError) as error:
            raise AIProviderError(f"{self.label} returned an answer in the wrong shape") from error

    async def _ask(
        self,
        model: str,
        system: list[Block],
        question: Question,
        schema: dict[str, Any],
        task: Task,
        *,
        effort: str | None = None,
        paper_id: str | None = None,
        max_tokens: int | None = None,
        on_start: Callable[[], None] | None = None,
        on_text: AnswerWatcher | None = None,
        read: Callable[[str], str] | None = None,
    ) -> Reply:
        """One request, with its tokens recorded whatever came of it."""
        if self._allow is not None:
            await self._allow(paper_id)
        effort = effort or self._effort_for(model)
        # Thinking counts as output, and the highest efforts think at length.
        room = max(self._max_tokens, 64_000) if effort in DEEP_EFFORTS else self._max_tokens
        reply = await self._request(
            Call(
                model,
                system,
                question,
                schema,
                effort,
                max_tokens or room,
                read or answer_so_far,
            ),
            on_start,
            on_text,
        )
        self.usage["calls"] += 1
        for used_model, tokens in reply.uses:
            self.usage["input"] += tokens.input
            self.usage["cache written"] += tokens.cache_write_5m + tokens.cache_write_1h
            self.usage["cache read"] += tokens.cache_read
            self.usage["output"] += tokens.output
            if self._record is not None:
                await self._record(AIUse(task, used_model, tokens, paper_id, self.on_plan))
        return reply

    @abstractmethod
    async def _request(
        self,
        call: Call,
        on_start: Callable[[], None] | None,
        on_text: AnswerWatcher | None,
    ) -> Reply: ...


def _partial(text: str) -> dict[str, Any] | None:
    """The JSON of a reply that is still being written."""
    try:
        written = from_json(text, allow_partial="trailing-strings")
    except ValueError:
        return None
    return written if isinstance(written, dict) else None


def answer_so_far(text: str) -> str:
    """The answer in a reply that is still being written."""
    written = _partial(text)
    answer = written.get("answer") if written else None
    return answer if isinstance(answer, str) else ""


def point_watcher(
    on_points: Callable[[list[TakePoint]], None],
    parse: Callable[[str], dict[str, Any] | None],
) -> AnswerWatcher:
    """Hears a reply grow, and passes on the points of a comparison as each is finished."""
    heard = 0

    def on_reply(text: str) -> None:
        nonlocal heard
        listed = (parse(text) or {}).get("comparison")
        # The last one may still be growing. It is complete once the next begins, or at the end.
        finished = listed[:-1] if isinstance(listed, list) else []
        if len(finished) == heard:
            return
        try:
            points = [TakePoint.model_validate(item) for item in finished]
        except ValidationError:
            return  # not in the right shape: the finished reply is dealt with as a whole
        heard = len(finished)
        on_points(points)

    return on_reply


def picks_from_titles(papers: list[PaperSuggestion], request: ReadingMapRequest) -> list[MapPick]:
    """The model's picks as candidate numbers. A pick counts only when it names a candidate, by
    its number or its exact title, so a paper the model made up can never reach the map."""
    by_title = {_plain(c.title): n for n, c in enumerate(request.candidates, 1)}
    picks: list[MapPick] = []
    seen: set[int] = set()
    for paper in papers:
        number = by_title.get(_plain(paper.title))
        if number is None and paper.year.strip().isdigit():
            listed = int(paper.year.strip())
            candidate = (
                request.candidates[listed - 1] if 1 <= listed <= len(request.candidates) else None
            )
            # The number alone is not enough: the title must still be close to that candidate's.
            if candidate is not None and _plain(candidate.title)[:40] == _plain(paper.title)[:40]:
                number = listed
        if number is not None and number not in seen:
            seen.add(number)
            picks.append(MapPick(number=number, reason=paper.reason))
    return picks[: request.count]


def _plain(title: str) -> str:
    return " ".join("".join(c.lower() if c.isalnum() else " " for c in title).split())
