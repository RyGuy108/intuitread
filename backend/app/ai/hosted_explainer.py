"""The features of IntuitRead on a hosted model: what is asked, of which model, and what is cached.

Claude and ChatGPT differ only in how a request is sent (see ``_request`` in each of them), so a
prompt, a quote rule or a saving made here holds for both.
"""

import asyncio
import json
import logging
import re
import time
from abc import ABC, abstractmethod
from collections import Counter
from collections.abc import Awaitable, Callable, Container, Iterable
from dataclasses import dataclass, field, replace
from enum import StrEnum
from typing import Any

from pydantic import BaseModel, ValidationError
from pydantic_core import from_json

from app.ai.base import (
    AILimitError,
    AIProviderError,
    AIRefusedError,
    AIUse,
    Allowance,
    AnswerWatcher,
    ChangeKind,
    ChatDraft,
    ChatRequest,
    CheckClaimsRequest,
    CiteDraft,
    CiteRequest,
    ClaimCheck,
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
from app.ai.overnight import tonight
from app.ai.paper_view import MARK, PaperView, excerpt, view
from app.ai.pricing import Tokens, cost_usd
from app.ai.prompts import (
    APPENDIX_APART,
    CHECK_ANSWER_PROMPT,
    CHECK_CLAIMS_SYSTEM_PROMPT,
    CLAIMS_SYSTEM_PROMPT,
    CLOSEST_ONLY,
    CONCEPT_SYSTEM_PROMPT,
    CONNECT_SYSTEM_PROMPT,
    FOCUSED_ANSWER,
    FOLDER_SYSTEM_PROMPT,
    KEY_SENTENCES,
    LIBRARY_SYSTEM_PROMPT,
    LIST_SYSTEM_PROMPT,
    NO_THINKING,
    NUMBERED_SENTENCES,
    ONLY_IF_SURE,
    ORGANIZE_SYSTEM_PROMPT,
    PASSAGES_ONLY,
    PICK_PASSAGES_PROMPT,
    PICK_WORK_OUT,
    PICKED_PASSAGES,
    PLAN_FIRST,
    READING_MAP_SYSTEM_PROMPT,
    REASONS_GIVEN,
    REVIEW_PLAN_SYSTEM_PROMPT,
    RIGHTED_SYSTEM_PROMPT,
    SCREEN_SYSTEM_PROMPT,
    SETTLE_DOUBTS,
    SHORT_SYSTEM_PROMPT,
    SYSTEM_PROMPT,
    THEME_SYSTEM_PROMPT,
    VISIT_PASSAGES,
    appendix_block,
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
    pick_instruction,
    prerequisites_instruction,
    reading_map_instruction,
    record_block,
    review_plan_instruction,
    right_the_sums,
    screen_instruction,
    summary_instruction,
    texts_block,
    theme_instruction,
)
from app.ai.savings import Saving
from app.ai.sums import slips
from app.services.passages import closest, question_pages

logger = logging.getLogger(__name__)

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


def _asking_first(schema: dict[str, Any], name: str, kind: dict[str, Any]) -> dict[str, Any]:
    """The format with one more field before the others: whether something is missing is decided
    before a word of the answer is written."""
    return schema | {
        "properties": {name: kind, **schema["properties"]},
        "required": [name, *schema["required"]],
    }


# Formats that only savings use. The model asks for what it was not given.
APPENDIX_SCHEMA = _asking_first(OUTPUT_SCHEMA, "need_appendix", {"type": "boolean"})
CLOSEST_SCHEMA = _asking_first(LIST_SCHEMA, "read", {"type": "array", "items": {"type": "integer"}})
PASSAGE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "need_paper": {"type": "boolean"},
        **{name: OUTPUT_SCHEMA["properties"][name] for name in ("organize", "answer", "quotes")},
    },
    "required": ["need_paper", "organize", "answer", "quotes"],
    "additionalProperties": False,
}

PICK_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "passages": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"first": {"type": "integer"}, "last": {"type": "integer"}},
                "required": ["first", "last"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["passages"],
    "additionalProperties": False,
}
RIGHTED_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {"answer": {"type": "string"}},
    "required": ["answer"],
    "additionalProperties": False,
}


def _rows_of(name: str, *texts: str) -> dict[str, Any]:
    row = {
        "type": "object",
        "properties": {text: {"type": "string"} for text in texts},
        "required": list(texts),
        "additionalProperties": False,
    }
    return {
        "type": "object",
        "properties": {name: {"type": "array", "items": row}},
        "required": [name],
        "additionalProperties": False,
    }


DOUBTS_SCHEMA = _rows_of("claims", "words", "paper", "doubt")
_FIX = re.compile(r"<was>(.*?)</was>\s*<now>(.*?)</now>", re.DOTALL)
PICK_WORK_SCHEMA: dict[str, Any] = PICK_SCHEMA | {
    "properties": {
        **PICK_SCHEMA["properties"],
        "key": {"type": "array", "items": {"type": "integer"}},
        "work_out": {"type": "boolean"},
    },
    "required": ["passages", "key", "work_out"],
}
PICKED_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "missing": {"type": "string"},
        **{name: OUTPUT_SCHEMA["properties"][name] for name in ("organize", "answer", "quotes")},
    },
    "required": ["missing", "organize", "answer", "quotes"],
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
_CHECK: dict[str, Any] = CHECKS_SCHEMA["properties"]["checks"]["items"]
# The same for the small model that goes first (Saving.DRAFT_CHECK).
FIRST_CHECKS_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "checks": {
            "type": "array",
            "items": _CHECK
            | {
                "properties": _CHECK["properties"] | {"sure": {"type": "boolean"}},
                "required": [*_CHECK["required"], "sure"],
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
    need_appendix: bool = False
    organize: bool = False
    answer: str
    key_terms: list[KeyTerm] = []
    quotes: list[str] = []
    papers: list[PaperSuggestion] = []
    points: list[SummaryPoint] = []
    comparison: list[TakePoint] = []


class PassageDraft(ChatDraft):
    need_paper: bool = False


class PickedDraft(ChatDraft):
    missing: str = ""


class RightedAnswer(BaseModel):
    answer: str = ""


# What a model writes where it was told to write nothing.
NO_DOUBT = ("", "none", "no", "n/a", "holds", "empty")


class Doubt(BaseModel):
    words: str
    # What the paper has on it. Written down first, so that each claim is really looked up.
    paper: str = ""
    doubt: str = ""


class LookedUp(BaseModel):
    claims: list[Doubt] = []

    @property
    def doubts(self) -> list[Doubt]:
        return [claim for claim in self.claims if claim.doubt.strip(" .-").lower() not in NO_DOUBT]


class Picked(BaseModel):
    first: int
    last: int


class Picks(BaseModel):
    passages: list[Picked] = []
    # The sentences that a complete answer can't leave out (Saving.QUICK).
    key: list[int] = []
    # The answer takes a calculation, a derivation or a proof (Saving.QUICK).
    work_out: bool = False


class ClosestDraft(ListChatDraft):
    read: list[int] = []


class FirstCheck(ClaimCheck):
    sure: bool = False


class FirstChecks(BaseModel):
    checks: list[FirstCheck] = []


# Saving.AFTER_BREAK: how much of the paper goes along instead of all of it, and for how long after
# such an answer the next question gets the whole paper.
PASSAGE_CHARS = 14_000
OPENING_CHARS = 2_500
SECOND_QUESTION = 600.0
# Saving.PAGE_PICKS: how much of the paper's beginning always goes along, and how much of what the
# small model picked, the first time and when something was missing. A shorter paper goes whole.
BEGINS_CHARS = 1_800
PICKED_CHARS = (12_000, 26_000)
# Saving.AT_ONCE: what makes a question one to work out before answering. When in doubt it is, as a
# rushed calculation can be wrong and one more moment of thought never is.
_WORK_OUT = re.compile(
    r"\b(calculat|comput|deriv|pro(?:ve|of)\b|solve|factori[sz]?|work(?:ed|ing)? (?:it |this )?out|"
    r"step[- ]by[- ]step|(?<!paper )(?<!they )(?<!authors )show (?:that|how|why|me)\b|"
    r"verif|double[- ]check|"
    r"check (?:the|that|whether|if)\b|what (?:would|will) happen)",
    re.IGNORECASE,
)
_NUMBER = re.compile(r"\d+(?:[.,]\d+)*")


def put_right(answer: str, fixes: str) -> str:
    """The answer with the fixes of ``SETTLE_DOUBTS`` in it."""
    for was, now in _FIX.findall(fixes):
        was = was.strip()
        # A stretch that is not there word for word, or is there twice, can't be placed.
        if was and now.strip() and answer.count(was) == 1:
            answer = answer.replace(was, now.strip())
    return answer


def needs_working_out(request: ChatRequest) -> bool:
    asked = request.question
    return bool(_WORK_OUT.search(asked)) or len(_NUMBER.findall(asked)) > 1


# Saving.QUICK: more the first time, as asking again costs more time than reading a little more.
QUICK_CHARS = (18_000, 36_000)
# Saving.VISIT: how much is new in the first question of a visit, in a later one, and when something
# was missing.
VISIT_CHARS, NEXT_CHARS, MISSING_CHARS = 18_000, 10_000, 18_000
# Saving.LIST_CHAT: papers whose text goes along with a question, and the most asked for by number.
CLOSEST_PAPERS = 12
READ_MORE = 30
_NAMED = re.compile(r"\[?\bP(\d+)")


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
    # For this answer only, more or less thinking than ``effort``, which the cached prompt has.
    turn_effort: str | None = None
    # False: without thinking first, for the models that allow it.
    think: bool = True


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
    # Done overnight, at half the price.
    batch: bool = False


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


@dataclass(frozen=True)
class Visit:
    """What the reading model was given of a paper in the questions so far (Saving.VISIT)."""

    record: str
    sentences: dict[int, str]
    # The numbers of the sentences in ``parts``, and the parts as they were sent.
    given: frozenset[int] = frozenset()
    parts: tuple[str, ...] = ()
    used_at: float = 0.0


class HostedExplainer(ABC):
    name: str
    # What to call it in messages to the reader.
    label: str
    # The fewest tokens a request may ask for.
    _least_tokens = 1
    # Whether the reader's subscription pays, and not an API key.
    on_plan = False
    # Whether the effort can change for one answer without losing the cached paper.
    _turn_effort = False
    # How much thought goes into an answer from picked passages (Saving.PAGE_PICKS).
    picked_effort = LOW
    # With Saving.QUICK, a model that can answer without any thinking, to be asked in place of the
    # reading model, whose thinking can only be kept short.
    quick_model: str | None = None
    # Whether that model leaves thinking out altogether.
    quick_thinks = False
    # Whether an answer that starts at once may first list what it rests on (Saving.AT_ONCE).
    plans = False
    # Whether the sums in an answer are checked (app.ai.sums). Off only to see what that changes.
    checks_sums = True
    # Whether work can be left for the night, at half the price (app.ai.overnight).
    can_wait = False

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
        savings: Container[Saving] = (),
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
        # Those that are switched on now; may change between calls (see app.ai.savings).
        self.savings = savings
        # By model, effort and paper: when the cached paper was last used, and the call loading it
        # now.
        self._used_at: dict[tuple[str, str, str], float] = {}
        self._loading: dict[tuple[str, str, str], asyncio.Event] = {}
        # When a question about a paper was last answered from passages of it.
        self._from_passages: dict[str, float] = {}
        # By paper, while the parts are still saved.
        self._visits: dict[str, Visit] = {}

    async def explain(self, paper: PaperContext, request: ExplainRequest) -> ExplainDraft:
        question = Question(
            explain_instruction(request, plain=self._plain),
            request.image_png,
        )
        out = await self._call(
            paper,
            question,
            Task.EXPLAIN,
            hard=request.hard,
            page=request.page_number,
            on_text=request.on_text,
        )
        return ExplainDraft(explanation=out.answer, key_terms=out.key_terms, quotes=out.quotes)

    async def chat(self, paper: PaperContext, request: ChatRequest) -> ChatDraft:
        draft = await self._chat(paper, request)
        if Saving.ANSWER_CHECK in self.savings and draft.answer.strip():
            if request.on_check is not None:
                request.on_check()
            try:
                answer, _ = await self.check_answer(paper, request.question, draft.answer)
                draft = draft.model_copy(update={"answer": answer})
            except AIProviderError:
                logger.info("answer.not_checked")
        wrong = slips(draft.answer) if self.checks_sums else []
        if not wrong:
            return draft
        try:
            righted = await self._send_as(
                RightedAnswer,
                RIGHTED_SCHEMA,
                [Block(RIGHTED_SYSTEM_PROMPT)],
                Question(right_the_sums(request.question, draft.answer, wrong)),
                Task.QUESTION,
                model=self._reader_model,
                paper_id=paper.paper_id,
            )
        except AIProviderError:
            logger.info("answer.sums_not_righted")
            return draft
        if not righted.answer.strip() or len(slips(righted.answer)) >= len(wrong):
            return draft
        return draft.model_copy(update={"answer": righted.answer})

    async def check_answer(
        self, paper: PaperContext, question: str, answer: str
    ) -> tuple[str, list[Doubt]]:
        """The answer with what the paper contradicts put right, and what the small model doubted
        (Saving.ANSWER_CHECK)."""
        found = await self._send_as(
            LookedUp,
            DOUBTS_SCHEMA,
            [Block(CHECK_ANSWER_PROMPT), Block(paper_block(paper), Keep.LONG)],
            Question(
                f"<question>\n{question}\n</question>\n\n<answer>\n{answer}\n</answer>\n\nCheck it."
            ),
            Task.QUESTION,
            model=self._notes_model,
            effort=MEDIUM if self.effort == RECOMMENDED else None,
            paper_id=paper.paper_id,
        )
        if not found.doubts:
            return answer, []
        doubts = "\n".join(
            f"- {d.words}\n  Doubt: {d.doubt}\n  Paper: {d.paper}" for d in found.doubts
        )
        asked = SETTLE_DOUBTS.format(question=question, answer=answer, doubts=doubts)
        # In the shape of any answer, so that it reads the saved copy of the paper.
        out = await self._call(paper, Question(asked), Task.QUESTION)
        return put_right(answer, out.answer), found.doubts

    async def _chat(self, paper: PaperContext, request: ChatRequest) -> ChatDraft:
        # Earlier turns come from the memory file inside the instruction, so explanations and
        # chat answers share one history.
        # An answer about attached documents can't be asked for again at length: they are not kept.
        may_shorten = not request.hard and not request.attachments
        short = may_shorten and Saving.SHORT_ANSWERS in self.savings
        brief = may_shorten and (Saving.PLAIN_BRIEF in self.savings or self._from_picks)
        question = Question(chat_instruction(request, short=short, plain=self._plain, brief=brief))
        if may_shorten and not request.detail and Saving.FOCUSED in self.savings:
            question = Question(f"{question.text}\n\n{FOCUSED_ANSWER}")
        if may_shorten and self._from_picks:
            picked = await self._chat_from_picks(paper, request, question)
            if picked is not None:
                return picked
        elif may_shorten and Saving.VISIT in self.savings:
            visited = await self._chat_in_visit(paper, request, question)
            if visited is not None:
                return visited
        elif Saving.AFTER_BREAK in self.savings:
            quick = await self._chat_from_passages(paper, request, question)
            if quick is not None:
                return quick
        at_once = may_shorten and Saving.AT_ONCE in self.savings and not needs_working_out(request)
        light = not request.detail and (at_once or (brief and self._from_picks))
        if light and (at_once or Saving.QUICK in self.savings):
            # After the question, so that the saved copy of the paper stays as it is.
            pace = PLAN_FIRST if self.plans else NO_THINKING
            told = f"{REASONS_GIVEN}\n\n{pace}" if at_once else pace
            question = Question(f"{question.text}\n\n{told}")
        out = await self._call(
            paper,
            question,
            Task.QUESTION,
            hard=request.hard,
            light=light,
            on_text=request.on_text,
        )
        return ChatDraft(organize=out.organize, answer=out.answer, quotes=out.quotes)

    def _at_hand(self, paper_id: str) -> bool:
        """Whether the copy of the paper that everyday questions read is saved at the moment."""
        key = (self._reader_model, self.usual_effort, paper_id)
        used = self._used_at.get(key, float("-inf"))
        return key in self._loading or time.monotonic() - used < self._everyday_term

    async def _chat_from_picks(
        self, paper: PaperContext, request: ChatRequest, question: Question
    ) -> ChatDraft | None:
        """The answer from the passages that the small model picks out of the whole paper. None:
        the whole paper is needed, or reading it costs less because its copy is at hand."""
        if self._notes_model == self._reader_model or self._at_hand(paper.paper_id):
            return None
        seen = view(paper.pages, appendix_apart=False, numbered=True)
        quick = Saving.QUICK in self.savings and not request.detail
        amounts = QUICK_CHARS if Saving.QUICK in self.savings else PICKED_CHARS
        if sum(len(text) for _, text in seen.pages) < 2 * amounts[0]:
            return None
        wanted: set[int] = set()
        _take(range(1, len(seen.sentences) + 1), seen, wanted, BEGINS_CHARS)
        rules = f"{self._rules}\n\n{NUMBERED_SENTENCES}\n\n{PICKED_PASSAGES}"
        work_out = False
        heard = request.on_text
        missing = ""
        for most in amounts:
            picks = await self._pick(paper, request, seen, missing, quick=quick)
            if picks is None:
                return None
            key = [number for number in picks.key[:8] if number in seen.sentences]
            left = most - _take(key, seen, wanted, most)
            for passage in picks.passages:
                # With the sentence on either side, as a pick can end right before the exception.
                numbers = range(passage.first - 1, passage.last + 2)
                left -= _take(numbers, seen, wanted, left)
            part = replace(paper, pages=excerpt(seen.pages, wanted))
            work_out = work_out or picks.work_out
            at_once = quick and not work_out
            # A model that doesn't think at all is not told so.
            other = self.quick_model if at_once else None
            effort = None
            if self.effort == RECOMMENDED:
                more = request.detail or work_out or other is not None
                effort = MEDIUM if more else LOW if at_once else self.picked_effort
            asked = question
            if key:
                listed = ", ".join(f"{MARK}{number}" for number in key)
                asked = Question(f"{question.text}\n\n{KEY_SENTENCES.format(numbers=listed)}")
            try:
                draft = await self._send_as(
                    PickedDraft,
                    PICKED_SCHEMA,
                    [
                        # The same for every paper and question.
                        Block(rules, Keep.SHORT),
                        Block(paper_block(part)),
                        Block(record_block(paper)),
                        *([Block(NO_THINKING)] if at_once and other is None else []),
                    ],
                    asked,
                    Task.QUESTION,
                    model=other or self._reader_model,
                    effort=effort,
                    think=other is None or self.quick_thinks,
                    paper_id=paper.paper_id,
                    on_text=None if heard is None else lambda text: heard(seen.answer(text)),
                )
            except AIRefusedError:
                if other is None:
                    raise
                return None  # the reading model may still answer
            missing = draft.missing.strip()
            if draft.organize or (draft.answer.strip() and not missing):
                return ChatDraft(
                    organize=draft.organize,
                    answer=seen.answer(draft.answer),
                    quotes=seen.quotes(draft.quotes),
                )
        return None

    async def _pick(
        self,
        paper: PaperContext,
        request: ChatRequest,
        seen: PaperView,
        missing: str,
        *,
        quick: bool,
    ) -> Picks | None:
        """The passages that the small model picks for a question. None: it turned the paper away,
        as it does with some in biology."""
        picker = f"{PICK_PASSAGES_PROMPT}\n\n{PICK_WORK_OUT}" if quick else PICK_PASSAGES_PROMPT
        try:
            return await self._send_as(
                Picks,
                PICK_WORK_SCHEMA if quick else PICK_SCHEMA,
                # Its copy is so cheap that keeping it for an hour costs less than loading it
                # again for a question ten minutes later.
                [
                    Block(picker),
                    Block(paper_block(replace(paper, pages=seen.pages)), Keep.LONG),
                ],
                Question(pick_instruction(request, missing)),
                Task.QUESTION,
                model=self._notes_model,
                effort=LOW if self.effort == RECOMMENDED else None,
                think=not quick,
                paper_id=paper.paper_id,
            )
        except AIRefusedError:
            return None

    async def _chat_in_visit(
        self, paper: PaperContext, request: ChatRequest, question: Question
    ) -> ChatDraft | None:
        """The answer from the passages picked for this question and for the earlier ones, which
        are read from the cache (Saving.VISIT). None: the whole paper is needed, or its copy is at
        hand and costs less."""
        if self._notes_model == self._reader_model or self._at_hand(paper.paper_id):
            return None
        seen = view(paper.pages, appendix_apart=False, numbered=True)
        if sum(len(text) for _, text in seen.pages) < 2 * VISIT_CHARS:
            return None
        now = time.monotonic()
        self._visits = {
            name: one for name, one in self._visits.items() if now - one.used_at < self._short_term
        }
        record = record_block(paper)
        visit = self._visits.get(paper.paper_id)
        if visit is None or (visit.record, visit.sentences) != (record, seen.sentences):
            visit = Visit(record, seen.sentences)
        room = NEXT_CHARS if visit.parts else VISIT_CHARS
        work_out = needs_working_out(request)
        heard = request.on_text
        rules = f"{self._rules}\n\n{NUMBERED_SENTENCES}\n\n{VISIT_PASSAGES}"
        missing = ""
        for most in (room, MISSING_CHARS):
            picks = await self._pick(paper, request, seen, missing, quick=True)
            if picks is None:
                return None
            given = set(visit.given)
            if not visit.parts:
                _take(range(1, len(seen.sentences) + 1), seen, given, BEGINS_CHARS)
            key = [number for number in picks.key[:8] if number in seen.sentences]
            left = most - _take(key, seen, given, most)
            for passage in picks.passages:
                numbers = range(passage.first - 1, passage.last + 2)
                left -= _take(numbers, seen, given, left)
            if new := given - visit.given:
                part = paper_block(replace(paper, pages=excerpt(seen.pages, new)))
                visit = replace(visit, given=frozenset(given), parts=(*visit.parts, part))
            work_out = work_out or picks.work_out
            at_once = not work_out and not request.detail
            asked = question.text
            if key:
                listed = ", ".join(f"{MARK}{number}" for number in key)
                asked += f"\n\n{KEY_SENTENCES.format(numbers=listed)}"
            if at_once:
                asked += f"\n\n{REASONS_GIVEN}\n\n{NO_THINKING}"
            less = LOW if at_once and self.effort == RECOMMENDED else None
            # The parts are saved for one effort, so less thought is asked for after them.
            effort, turn_effort = (None, less) if self._turn_effort else (less, None)
            draft = await self._send_as(
                PickedDraft,
                PICKED_SCHEMA,
                [
                    # The same for every paper.
                    Block(rules, Keep.SHORT),
                    Block(record),
                    *(Block(text) for text in visit.parts[:-1]),
                    Block(visit.parts[-1], Keep.SHORT),
                ],
                Question(asked, question.image_png),
                Task.QUESTION,
                model=self._reader_model,
                effort=effort,
                turn_effort=turn_effort,
                paper_id=paper.paper_id,
                on_text=None if heard is None else lambda text: heard(seen.answer(text)),
            )
            visit = replace(visit, used_at=time.monotonic())
            self._visits[paper.paper_id] = visit
            missing = draft.missing.strip()
            if draft.organize or (draft.answer.strip() and not missing):
                return ChatDraft(
                    organize=draft.organize,
                    answer=seen.answer(draft.answer),
                    quotes=seen.quotes(draft.quotes),
                )
        return None

    async def _chat_from_passages(
        self, paper: PaperContext, request: ChatRequest, question: Question
    ) -> ChatDraft | None:
        """The answer from the passages that match the question, when the paper would have to be
        loaded again for it. None: the whole paper is needed, or is at hand."""
        now = time.monotonic()
        at_hand = self._at_hand(paper.paper_id)
        going_on = now - self._from_passages.get(paper.paper_id, float("-inf")) < SECOND_QUESTION
        first = not (request.memory or "").strip()
        special = request.hard or request.outside or request.detail or bool(request.attachments)
        if at_hand or going_on or first or special:
            return None
        if sum(len(text) for _, text in paper.pages) < 3 * PASSAGE_CHARS:
            return None
        asked = f"{request.question} {(request.focus_text or '')[:1000]}"
        found = question_pages(paper.pages, asked, max_chars=PASSAGE_CHARS)
        if not found:
            return None  # "why?" shares no words with anything
        start, opening = paper.pages[0]
        part = replace(paper, pages=[(start, f"{opening[:OPENING_CHARS]} [...]"), *found])
        self._from_passages[paper.paper_id] = now
        draft = await self._send_as(
            PassageDraft,
            PASSAGE_SCHEMA,
            [
                Block(self._rules),
                Block(PASSAGES_ONLY),
                Block(paper_block(part)),
                Block(record_block(paper)),
            ],
            question,
            Task.QUESTION,
            model=self._reader_model,
            paper_id=paper.paper_id,
            on_text=request.on_text,
        )
        if draft.need_paper or not (draft.organize or draft.answer.strip()):
            return None
        return ChatDraft(organize=draft.organize, answer=draft.answer, quotes=draft.quotes)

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
        term = self._everyday_term
        idle = time.monotonic() - self._used_at.get(key, float("-inf"))
        if not term * 0.7 <= idle < term * 0.97:
            return  # used not long ago, or already forgotten: loading it again is not worth it
        last = self._used_at[key]
        self._used_at[key] = time.monotonic()  # so that a second tab does not do the same
        try:
            # The request must match the others up to the cached part, output format included;
            # that rules out asking for no output at all, so it asks for as little as it may.
            paper = await load()
            seen = self._view(paper)
            await self._ask(
                self._reader_model,
                self._paper_system(paper, seen, self._everyday_keep),
                Question("Reply with an empty answer."),
                APPENDIX_SCHEMA if seen.appendix else OUTPUT_SCHEMA,
                Task.KEEP_READY,
                paper_id=paper_id,
                max_tokens=self._least_tokens,
            )
        except BaseException:
            self._used_at[key] = last
            raise

    async def cite(self, paper: PaperContext, request: CiteRequest) -> CiteDraft:
        # A search has to look everywhere.
        question = Question(cite_instruction(request))
        out = await self._call(paper, question, Task.FIND, with_appendix=True)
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
        seen = self._view(paper)

        def finished(points: list[TakePoint]) -> None:
            if on_points is not None:
                on_points([_with_quotes(point, seen) for point in points])

        out = await self._call(
            paper,
            question,
            Task.COMPARE,
            on_text=point_watcher(finished, _partial) if on_points else None,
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
        # "Go deeper" asks for more than the first try had, never for less. The Guide always gets
        # the usual thought: with less it left out terms and a key paper.
        summary = isinstance(request, SummaryRequest)
        light = summary and Saving.LOW_EFFORT in self.savings and not request.deeper
        out = await self._call(paper, Question(usual), task, light=light, on_start=request.on_start)
        return out, False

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
        if Saving.LIST_CHAT in self.savings:
            return await self._list_chat_closest(listed, request, task)
        return await self._send_as(
            ListChatDraft,
            answer_only(LIST_SCHEMA) if request.must_answer else LIST_SCHEMA,
            system,
            question,
            task,
            on_text=request.on_text,
        )

    async def _list_chat_closest(
        self, listed: ListContext, request: ListChatRequest, task: Task
    ) -> ListChatDraft:
        """As ``list_chat``, by the reader model, with the text of the papers that fit."""
        instruction = list_chat_instruction(request)
        if len(listed.papers) > CLOSEST_PAPERS and not request.must_answer:
            titles = replace(listed, papers=[replace(p, brief=True) for p in listed.papers])
            system = [
                Block(LIST_SYSTEM_PROMPT),
                Block(CLOSEST_ONLY),
                Block(list_block(titles), Keep.LONG),
            ]
            shown = closest_papers(listed, request)
            for again in (False, True):
                draft = await self._send_as(
                    ClosestDraft,
                    CLOSEST_SCHEMA,
                    system,
                    Question(texts_block(listed, shown) + instruction),
                    task,
                    model=self._reader_model,
                    on_text=request.on_text,
                )
                more = [n for n in draft.read if 1 <= n <= len(listed.papers) and n not in shown]
                if draft.answer.strip() or draft.organize or draft.searches:
                    return ListChatDraft(**draft.model_dump(exclude={"read"}))
                if again or not more:
                    break
                shown = [*shown, *more[:READ_MORE]]
        return await self._send_as(
            ListChatDraft,
            answer_only(LIST_SCHEMA) if request.must_answer else LIST_SCHEMA,
            [Block(LIST_SYSTEM_PROMPT), Block(list_block(listed), Keep.LONG)],
            Question(instruction),
            task,
            model=self._reader_model,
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
        if Saving.DRAFT_CHECK not in self.savings or self._screen_model == self._reader_model:
            return await self._check_claims(request)
        sure = await self._sure_claims(request)
        left = [n for n in range(1, len(request.claims) + 1) if n not in sure]
        if not left:
            return ClaimChecksDraft(checks=list(sure.values()))
        rest = await self._check_claims(
            replace(request, claims=[request.claims[n - 1] for n in left])
        )
        # The claims left over were numbered anew.
        checked = [
            check.model_copy(update={"claim": left[check.claim - 1]})
            for check in rest.checks
            if 1 <= check.claim <= len(left)
        ]
        return ClaimChecksDraft(checks=[*sure.values(), *checked])

    async def _sure_claims(self, request: CheckClaimsRequest) -> dict[int, ClaimCheck]:
        """The claims that the small model is sure are simply supported. It has the last word on
        nothing else: not on a claim that differs, and not on one it found nothing for."""
        try:
            first = await self._send_as(
                FirstChecks,
                FIRST_CHECKS_SCHEMA,
                [Block(CHECK_CLAIMS_SYSTEM_PROMPT + ONLY_IF_SURE)],
                Question(check_claims_instruction(request)),
                Task.DRAFT_CHECK,
                effort=MEDIUM,
                model=self._screen_model,
            )
        except AIProviderError:
            return {}  # the usual check goes over them all
        return {
            check.claim: ClaimCheck(claim=check.claim, evidence=check.evidence)
            for check in first.checks
            if check.sure
            and 1 <= check.claim <= len(request.claims)
            and not check.note.strip()
            and check.evidence
            and all(found.stance is Stance.SUPPORTS for found in check.evidence)
        }

    async def _check_claims(self, request: CheckClaimsRequest) -> ClaimChecksDraft:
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
        out = await self._send_as(
            Output,
            OUTPUT_SCHEMA,
            system,
            Question(reading_map_instruction(request)),
            Task.MAP,
            model=self._sorting_model,
        )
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
            return draft.model_copy(update={"first_pass": model not in (self._model, close)})

        close = self._reader_model if Saving.CLOSE_RATINGS in self.savings else self._model
        if request.closely:
            return await rate(close)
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
        return await self._send_as(
            ThemeDraft, THEME_SCHEMA, system, question, Task.REVIEW, model=self._sorting_model
        )

    @property
    def _sorting_model(self) -> str:
        """Picks the papers of a map and groups those of a review."""
        return self._reader_model if Saving.MAP_PICKS in self.savings else self._model

    @property
    def _plain(self) -> bool:
        """Whether every term is explained, at every level."""
        plain = (Saving.PLAIN_TERMS, Saving.PLAIN_BRIEF)
        return self._from_picks or any(saving in self.savings for saving in plain)

    @property
    def _from_picks(self) -> bool:
        """Whether the small model picks the passages that a question is answered from."""
        return Saving.PAGE_PICKS in self.savings or Saving.QUICK in self.savings

    @property
    def _rules(self) -> str:
        return SHORT_SYSTEM_PROMPT if Saving.SHORT_RULES in self.savings else SYSTEM_PROMPT

    @property
    def _everyday_keep(self) -> Keep:
        """For the copy of a paper that everyday questions read."""
        return Keep.SHORT if Saving.FIVE_MINUTES in self.savings else Keep.LONG

    @property
    def _everyday_term(self) -> float:
        return self._short_term if self._everyday_keep is Keep.SHORT else self._long_term

    def _view(self, paper: PaperContext) -> PaperView:
        return view(
            paper.pages,
            appendix_apart=Saving.APPENDIX in self.savings,
            numbered=Saving.SENTENCE_NUMBERS in self.savings,
        )

    def _paper_system(self, paper: PaperContext, seen: PaperView, keep: Keep) -> list[Block]:
        # The instructions and the paper text form a stable prefix shared by every call on the
        # same paper, so the first cache breakpoint sits right after the paper. The Guide and
        # summary written on upload fill it, so the reader's first question reads the paper from
        # cache. The reading notes get a second breakpoint: they change once or twice per paper.
        rules = [self._rules]
        text = paper_block(replace(paper, pages=seen.pages))
        if seen.appendix:
            rules.append(APPENDIX_APART)
            text += f"\n<appendix_contents>\n{seen.contents}\n</appendix_contents>"
        if seen.sentences:
            rules.append(NUMBERED_SENTENCES)
        return [
            Block("\n\n".join(rules)),
            Block(text, keep),
            Block(record_block(paper), keep if paper.digest.strip() else None),
        ]

    @property
    def usual_effort(self) -> str:
        """For what the reader sees, "Think harder" aside."""
        return self._effort_for(self._reader_model)

    @property
    def hard_effort(self) -> str:
        """For "Think harder"."""
        return self._effort_for(self.hard_model, hard=True)

    @property
    def hard_model(self) -> str:
        """For "Think harder"."""
        return self._reader_model if Saving.THINK_HARDER in self.savings else self._model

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
        light: bool = False,
        page: int | None = None,
        with_appendix: bool = False,
        on_start: Callable[[], None] | None = None,
        on_text: AnswerWatcher | None = None,
        read: Callable[[str], str] | None = None,
    ) -> Output:
        """One answer on a paper. ``light``: with little thought. ``page``: the one it is about.
        ``with_appendix``: it can't do without, should the appendix be kept apart."""
        # The small models' copies are cheap, and used once or twice.
        reads_all = model is not None and model != self._reader_model
        seen = PaperView(list(paper.pages)) if reads_all else self._view(paper)
        watcher = on_text
        if on_text is not None and seen.sentences and read is None:
            heard = on_text

            def watcher(text: str) -> None:
                heard(seen.answer(text))

        async def ask(asked: Question) -> Output:
            return await self._ask_paper(
                paper,
                seen,
                asked,
                task,
                model=model,
                hard=hard,
                light=light,
                on_start=on_start,
                on_text=watcher,
                read=read,
            )

        added = Question(f"{appendix_block(seen.appendix)}\n\n{question.text}", question.image_png)
        if seen.appendix and (with_appendix or (page or 0) >= seen.appendix[0][0]):
            out = await ask(added)
        else:
            out = await ask(question)
            if seen.appendix and out.need_appendix:
                out = await ask(added)
        return _with_words(out, seen)

    async def _ask_paper(
        self,
        paper: PaperContext,
        seen: PaperView,
        question: Question,
        task: Task,
        *,
        model: str | None,
        hard: bool,
        light: bool,
        on_start: Callable[[], None] | None,
        on_text: AnswerWatcher | None,
        read: Callable[[str], str] | None,
    ) -> Output:
        model = model or (self.hard_model if hard else self._reader_model)
        effort, turn_effort = self._effort_for(model, hard=hard), None
        if model == self._reader_model and self._turn_effort:
            # Reading the copy everyone reads, with more or less thought for this answer alone.
            if light and self.effort == RECOMMENDED:
                turn_effort = LOW
            elif hard and Saving.THINK_HARDER in self.savings and effort != self.usual_effort:
                effort, turn_effort = self.usual_effort, effort
        # Only the copy that everyday questions read is used all through a visit; the calls on the
        # others come close together, so they take the cheaper short term.
        everyday = (model, effort) == (self._reader_model, self.usual_effort)
        keep = self._everyday_keep if everyday else Keep.SHORT
        # A model caches the paper once for each effort: the level is written into the prompt.
        key = (model, effort, paper.paper_id)
        while (loading := self._loading.get(key)) is not None:
            # Another call is loading this paper: once it begins to answer, this one can read the
            # paper from the cache instead of paying to load it too. (If that call fails, the
            # next in line loads it.)
            await loading.wait()
        started = time.monotonic()
        term = self._everyday_term if everyday else self._short_term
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
                APPENDIX_SCHEMA if seen.appendix else OUTPUT_SCHEMA,
                self._paper_system(paper, seen, keep),
                question,
                task,
                model=model,
                effort=effort,
                turn_effort=turn_effort,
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
        turn_effort: str | None = None,
        think: bool = True,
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
                turn_effort=turn_effort,
                think=think,
                paper_id=paper_id,
                on_start=on_start,
                on_text=on_text,
                read=read,
            )
            # Rarely, a reply does not fit the schema; the same request can then succeed.
            if reply.stop is not Stop.WRONG_SHAPE or not retry:
                break
        if reply.stop is Stop.REFUSED:
            raise AIRefusedError(
                f"{self.label} declined to answer this. Its safety check sometimes stops harmless "
                "questions, mostly about code-breaking, security or biology. You can ask again, or "
                "choose another model under AI model in the library."
            )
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
        turn_effort: str | None = None,
        think: bool = True,
        paper_id: str | None = None,
        max_tokens: int | None = None,
        on_start: Callable[[], None] | None = None,
        on_text: AnswerWatcher | None = None,
        read: Callable[[str], str] | None = None,
    ) -> Reply:
        """One request, with its tokens recorded whatever came of it."""
        allowance = await self._allow(paper_id) if self._allow is not None else None
        effort = effort or self._effort_for(model)
        # Thinking counts as output, and the highest efforts think at length.
        room = (
            max(self._max_tokens, 64_000)
            if (turn_effort or effort) in DEEP_EFFORTS
            else self._max_tokens
        )
        call = Call(
            model,
            system,
            question,
            schema,
            effort,
            max_tokens or room,
            read or answer_so_far,
            turn_effort,
            think,
        )
        if allowance is None:
            return await self._ask_now(call, task, paper_id, on_start, on_text)
        loaded = self._used_at.get((model, effort, paper_id or ""), float("-inf"))
        cached = time.monotonic() - loaded < self._short_term
        whole = call.max_tokens
        within, held = _within(call, allowance, cached=cached)
        # Work left for the night is sent as it is: asked for again, it has to be the same.
        if tonight() is None:
            call = within
        allowance.hold(held)
        try:
            reply = await self._ask_now(call, task, paper_id, on_start, on_text)
        finally:
            allowance.hold(-held)
        if reply.stop is Stop.CUT_OFF and call.max_tokens < whole:
            raise AILimitError(allowance.stopped)
        return reply

    async def _ask_now(
        self,
        call: Call,
        task: Task,
        paper_id: str | None,
        on_start: Callable[[], None] | None,
        on_text: AnswerWatcher | None,
    ) -> Reply:
        reply = await self._request(call, on_start, on_text)
        self.usage["calls"] += 1
        for used_model, tokens in reply.uses:
            self.usage["input"] += tokens.input
            self.usage["cache written"] += tokens.cache_write_5m + tokens.cache_write_1h
            self.usage["cache read"] += tokens.cache_read
            self.usage["output"] += tokens.output
            if self._record is not None:
                await self._record(
                    AIUse(task, used_model, tokens, paper_id, self.on_plan, reply.batch)
                )
        return reply

    @abstractmethod
    async def _request(
        self,
        call: Call,
        on_start: Callable[[], None] | None,
        on_text: AnswerWatcher | None,
    ) -> Reply: ...


# About how many characters make a token, on the low side, so that a prompt is not taken for less
# than it is; what a picture counts for; what an answer usually takes; and the shortest one that is
# worth beginning.
CHARS_A_TOKEN = 3.5
PICTURE_TOKENS = 1_600
USUAL_ANSWER = 1_500
SHORTEST_ANSWER = 300


def _within(call: Call, allowance: Allowance, *, cached: bool) -> tuple[Call, float]:
    """The call with room to write only what is still paid for, and the dollars to hold for it
    while it runs. The model itself stops there, thinking included. Raises AILimitError when there
    is no room for an answer."""
    each = cost_usd(call.model, Tokens(output=1_000))
    if each is None:  # the price is not known, so nothing is counted either
        return call, 0.0
    saved = sum(len(block.text) for block in call.system) / CHARS_A_TOKEN
    asked = len(call.question.text) / CHARS_A_TOKEN
    if call.question.image_png is not None:
        asked += PICTURE_TOKENS
    prompt = Tokens(
        input=round(asked),
        cache_read=round(saved) if cached else 0,
        cache_write_5m=0 if cached else round(saved),
    )
    reading = cost_usd(call.model, prompt) or 0.0
    room = int((allowance.left() - reading) / each * 1_000)
    if room < min(call.max_tokens, SHORTEST_ANSWER):
        raise AILimitError(allowance.too_few)
    most = min(call.max_tokens, room)
    return replace(call, max_tokens=most), reading + min(most, USUAL_ANSWER) * each / 1_000


def _with_quotes[Point: (SummaryPoint, TakePoint)](point: Point, seen: PaperView) -> Point:
    return point.model_copy(
        update={"quotes": seen.quotes(point.quotes), "text": seen.answer(point.text)}
    )


def _with_words(out: Output, seen: PaperView) -> Output:
    """What the model wrote, with the paper's sentences in place of their numbers."""
    if not seen.sentences:
        return out
    return out.model_copy(
        update={
            "answer": seen.answer(out.answer),
            "quotes": seen.quotes(out.quotes),
            "points": [_with_quotes(point, seen) for point in out.points],
            "comparison": [_with_quotes(point, seen) for point in out.comparison],
            "key_terms": [
                term.model_copy(
                    update={
                        name: seen.answer(getattr(term, name))
                        for name in ("meaning", "example", "in_paper")
                    }
                )
                for term in out.key_terms
            ],
        }
    )


def closest_papers(listed: ListContext, request: ListChatRequest) -> list[int]:
    """The numbers of the papers whose text goes along with a question: those it names, those that
    share the most words with it, and then the first of the list, which has the best first."""
    named = [int(n) for n in _NAMED.findall(f"{request.question} {request.conversation[-1500:]}")]
    texts = [
        " ".join([p.title, *p.authors, p.text, p.summary, p.notes[:2000]]) for p in listed.papers
    ]
    matching = [n + 1 for n in closest(texts, request.question, CLOSEST_PAPERS - 4)]
    everyone = range(1, len(listed.papers) + 1)
    wanted = [n for n in named if n in everyone][:CLOSEST_PAPERS] + matching
    return list(dict.fromkeys([*wanted, *everyone]))[: max(CLOSEST_PAPERS, len(set(wanted)))]


def _take(numbers: Iterable[int], seen: PaperView, wanted: set[int], most: int) -> int:
    """Add these sentences to ``wanted`` while they fit. Returns how many characters that took."""
    taken = 0
    for number in numbers:
        words = seen.sentences.get(number)
        if words is None or number in wanted:
            continue
        if taken + len(words) > most:
            break
        wanted.add(number)
        taken += len(words)
    return taken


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
