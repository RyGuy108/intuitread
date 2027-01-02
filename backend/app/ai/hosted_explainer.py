"""The features of IntuitRead on a hosted model: what is asked, of which model, and what is cached.

Claude and ChatGPT differ only in how a request is sent (see ``_request`` in each of them), so a
prompt, a quote rule or a saving made here holds for both.
"""

import asyncio
import hashlib
import json
import logging
import re
import time
from abc import ABC, abstractmethod
from collections import Counter
from collections.abc import Awaitable, Callable, Container
from dataclasses import dataclass, field, replace
from enum import StrEnum
from typing import Any

from pydantic import BaseModel, ConfigDict, ValidationError
from pydantic_core import from_json

from app.ai.base import (
    AILimitError,
    AIProviderError,
    AIRefusedError,
    AIUse,
    Allowance,
    Answered,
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
    EvidenceDraft,
    EvidenceRequest,
    ExplainDraft,
    ExplainRequest,
    FindClaimsRequest,
    FolderContext,
    FolderDraft,
    FolderRequest,
    Kept,
    KeyTerm,
    LibraryContext,
    ListChatDraft,
    ListChatRequest,
    ListContext,
    MapPick,
    NoSourceNeeded,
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
from app.ai.keys import NOBODY, Keys, Payer
from app.ai.overnight import tonight
from app.ai.pricing import Tokens, cost_usd
from app.ai.prompts import (
    CHECK_CLAIMS_SYSTEM_PROMPT,
    CLAIMS_SYSTEM_PROMPT,
    COMPLETE_ANSWER,
    CONCEPT_SYSTEM_PROMPT,
    CONNECT_SYSTEM_PROMPT,
    LIST_SYSTEM_PROMPT,
    NO_THINKING,
    ONLY_IF_SURE,
    ORGANIZE_SYSTEM_PROMPT,
    READING_MAP_SYSTEM_PROMPT,
    REASONS_GIVEN,
    REVIEW_PLAN_SYSTEM_PROMPT,
    RIGHTED_SYSTEM_PROMPT,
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
    evidence_instruction,
    explain_instruction,
    folder_block,
    folder_instruction,
    folder_rules,
    list_block,
    list_chat_instruction,
    organize_block,
    organize_instruction,
    paper_block,
    prerequisites_instruction,
    reading_map_instruction,
    record_block,
    review_plan_instruction,
    right_the_sums,
    screen_instruction,
    summary_instruction,
    theme_instruction,
)
from app.ai.savings import Saving
from app.ai.shorter_paper import shorter
from app.ai.sums import slips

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
    "required": ["answer", "key_terms", "quotes", "papers", "points", "comparison"],
    "additionalProperties": False,
}

# The chat about a list caches the list, not a paper, so it has a format of its own. `searches`
# comes first: whether to look further is decided before a word of the answer is written.
LIST_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "searches": {"type": "array", "items": {"type": "string"}},
        **{name: OUTPUT_SCHEMA["properties"][name] for name in ("answer", "quotes", "papers")},
    },
    "required": ["searches", "answer", "quotes", "papers"],
    "additionalProperties": False,
}

# The same for a question about a folder. What it cites are numbers of sentences it was shown, so
# there is nothing to copy out word by word, which is what takes a model the longest.
FOLDER_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        # First, as it decides whether there is anything to answer.
        "organize": {"type": "boolean"},
        "look_for": {"type": "array", "items": {"type": "string"}},
        "answer": {"type": "string"},
    },
    "required": ["organize", "look_for", "answer"],
    "additionalProperties": False,
}
# Beside a notebook, which has no folder to organize.
NOTEBOOK_SCHEMA = FOLDER_SCHEMA | {
    "properties": {k: v for k, v in FOLDER_SCHEMA["properties"].items() if k != "organize"},
    "required": ["look_for", "answer"],
}


def folder_schema(folder: FolderContext) -> dict[str, Any]:
    return NOTEBOOK_SCHEMA if isinstance(folder, LibraryContext) else FOLDER_SCHEMA


RIGHTED_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {"answer": {"type": "string"}},
    "required": ["answer"],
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
                    "status": {"type": "string"},
                },
                "required": ["kind", "target", "into", "name", "items", "status"],
                "additionalProperties": False,
            },
        },
        "answer": {"type": "string"},
    },
    "required": ["changes", "answer"],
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
        "left_out": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "sentence": {"type": "integer"},
                    "why": {"type": "string", "enum": [w.value for w in NoSourceNeeded]},
                },
                "required": ["sentence", "why"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["claims", "left_out"],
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


class Output(Answered):
    model_config = ConfigDict(extra="ignore")

    answer: str
    key_terms: list[KeyTerm] = []
    quotes: list[str] = []
    papers: list[PaperSuggestion] = []
    points: list[SummaryPoint] = []
    comparison: list[TakePoint] = []


class RightedAnswer(BaseModel):
    answer: str = ""


class FirstCheck(ClaimCheck):
    sure: bool = False


class FirstChecks(BaseModel):
    checks: list[FirstCheck] = []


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


def needs_working_out(request: ChatRequest) -> bool:
    asked = request.question
    return bool(_WORK_OUT.search(asked)) or len(_NUMBER.findall(asked)) > 1


# Asked when the plan is used up: other keys that may pay for the person then, if there are any.
MoreKeys = Callable[[], Awaitable[Keys | None]]
# How often a list or folder is renewed after a question: about half an hour. Every renewal costs a
# twenty-fifth of loading it, so all of them together cost less than loading it once more.
LIST_RENEWALS = 6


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
    # The conversation so far, turn by turn, which goes before the text. The next question sends
    # the same turns and one more, so it reads these from the cache.
    earlier: tuple[str, ...] = ()


_NEXT_TURN = re.compile(r"(?=\n\nReader: )")


def with_turns(asked: str) -> Question:
    """An instruction that begins with a <conversation>, cut where a turn ends. The words sent
    are the same; the cuts are the places up to which a cache can hold them."""
    said, end, rest = asked.partition("\n</conversation>\n")
    if not end or not said.startswith("<conversation>"):
        return Question(asked)
    return Question(end + rest, earlier=tuple(_NEXT_TURN.split(said)))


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
    # Whose key pays, once that is known.
    payer: Payer = NOBODY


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
    # The model that wrote it, when the one that was asked declined.
    stand_in: str | None = None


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


class _CachedElsewhereError(Exception):
    """Another account than the one that would pay now has the paper cached."""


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
    # Whether work can be left for the night, at half the price (app.ai.overnight).
    can_wait = False
    # The fields of what is written on a paper, in the order they are written.
    output_schema = OUTPUT_SCHEMA

    def __init__(
        self,
        models: Models,
        *,
        effort: str,
        max_tokens: int,
        long_term: float,
        short_term: float,
        keys: Keys,
        record: UseRecorder | None = None,
        allow: UseLimiter | None = None,
        more_keys: MoreKeys | None = None,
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
        self.keys = keys
        self._record = record
        self._allow = allow
        self._more_keys = more_keys
        # Those that are switched on now; may change between calls (see app.ai.savings).
        self.savings = savings
        # By model, effort and paper: when the cached paper was last used, and the call loading it
        # now.
        self._used_at: dict[tuple[str, str, str], float] = {}
        self._loading: dict[tuple[str, str, str], asyncio.Event] = {}
        # Whose account has it cached: another one has to load it again.
        self._cached_by: dict[tuple[str, str, str], str | None] = {}
        self._late: set[asyncio.Task[None]] = set()
        # By list or folder: its text when it was last asked about, and how often it was renewed
        # since.
        self._lists: dict[str, tuple[str, int]] = {}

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
            on_text=request.on_text,
        )
        return ExplainDraft(
            explanation=out.answer,
            key_terms=out.key_terms,
            quotes=out.quotes,
            stand_in=out.stand_in,
        )

    async def chat(self, paper: PaperContext, request: ChatRequest) -> ChatDraft:
        draft = await self._chat(paper, request)
        wrong = slips(draft.answer)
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

    async def _chat(self, paper: PaperContext, request: ChatRequest) -> ChatDraft:
        # Earlier turns come from the memory file inside the instruction, so explanations and
        # chat answers share one history.
        everyday = not request.hard and not request.attachments
        asked = chat_instruction(request, plain=self._plain)
        if everyday and (rules := self.answer_rules(request)):
            asked += f"\n\n{rules}"
        at_once = everyday and Saving.AT_ONCE in self.savings and not needs_working_out(request)
        if at_once:
            # After the question, so that the saved copy of the paper stays as it is.
            asked += f"\n\n{REASONS_GIVEN}\n\n{NO_THINKING}"
        out = await self._call(
            paper,
            Question(asked),
            Task.QUESTION,
            hard=request.hard,
            light=at_once,
            on_text=request.on_text,
        )
        return ChatDraft(answer=out.answer, quotes=out.quotes, stand_in=out.stand_in)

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

    async def keep_ready(self, saved_as: str, load: Callable[[], Awaitable[Kept]]) -> None:
        """Use the cached paper once more when it is about to be forgotten. Each use, at a small
        fraction of the price of loading it, keeps it for another full term. The same for a list
        or folder, but only so many times after a question: people go on reading a list long after
        they are done asking about it."""
        model = self._model if saved_as.startswith(("review:", "map:")) else self._reader_model
        text, renewed = self._lists.get(saved_as, ("", 0))
        if renewed >= LIST_RENEWALS:
            return
        key = (model, self._effort_for(model), saved_as)
        term = self._everyday_term
        idle = time.monotonic() - self._used_at.get(key, float("-inf"))
        if not term * 0.7 <= idle < term * 0.97:
            return  # used not long ago, or already forgotten: loading it again is not worth it
        last = self._used_at[key]
        self._used_at[key] = time.monotonic()  # so that a second tab does not do the same
        try:
            # The request must match the others up to the cached part, output format included;
            # that rules out asking for no output at all, so it asks for as little as it may.
            kept = await load()
            if isinstance(kept, PaperContext):
                system, schema = self._paper_system(kept, self._everyday_keep), self.output_schema
            else:
                system, schema = self._list_system(kept)
                if _print_of(system) != text:
                    return  # it has changed since: there is nothing to renew
                self._lists[saved_as] = (text, renewed + 1)
            await self._ask(
                model,
                system,
                Question("Reply with an empty answer."),
                schema,
                Task.KEEP_READY,
                paper_id=kept.paper_id if isinstance(kept, PaperContext) else None,
                saved_as=saved_as,
                max_tokens=self._least_tokens,
            )
        except _CachedElsewhereError:
            return  # keeping it ready would mean loading it again
        except BaseException:
            self._used_at[key] = last
            raise

    async def cite(self, paper: PaperContext, request: CiteRequest) -> CiteDraft:
        out = await self._call(
            paper,
            Question(cite_instruction(request)),
            Task.FIND,
            on_text=quote_watcher(request.on_quotes) if request.on_quotes else None,
            read=str,  # the whole reply: the quotes are picked out of it
        )
        return CiteDraft(quotes=out.quotes, stand_in=out.stand_in)

    async def find_evidence(self, paper: PaperContext, request: EvidenceRequest) -> EvidenceDraft:
        out = await self._call(paper, Question(evidence_instruction(request)), Task.EVIDENCE)
        return EvidenceDraft.read(out.comparison)

    def evidence_cost(self, paper: PaperContext, request: EvidenceRequest) -> float | None:
        if self.on_plan:
            return 0.0
        keep = self._everyday_keep
        saved = round(sum(len(b.text) for b in self._paper_system(paper, keep)) / CHARS_A_TOKEN)
        tokens = Tokens(
            input=round(len(evidence_instruction(request)) / CHARS_A_TOKEN),
            # As if nothing was asked about the paper lately: it is less when something was.
            cache_write_1h=saved if keep is Keep.LONG else 0,
            cache_write_5m=saved if keep is Keep.SHORT else 0,
            output=USUAL_ANSWER,
        )
        return cost_usd(self._reader_model, tokens)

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
        out = await self._call(
            paper,
            question,
            Task.COMPARE,
            on_text=point_watcher(request.on_points, _partial) if request.on_points else None,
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
            points=out.points,
            first_draft=first_draft,
        )

    async def teach(self, paper_id: str, request: ConceptRequest) -> ConceptDraft:
        # A few passages go along and not the paper, which would cost some ten times as much.
        # Most terms are well known, so the first try is a quick one.
        return await self._send_as(
            ConceptDraft,
            CONCEPT_SCHEMA,
            _rules(CONCEPT_SYSTEM_PROMPT),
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

    def _list_system(
        self, listed: ListContext | FolderContext
    ) -> tuple[list[Block], dict[str, Any]]:
        """What stays the same between questions about a list or folder: the papers. What the
        reader has done with them, and the passages found, go with the question."""
        keep = self._everyday_keep
        if isinstance(listed, FolderContext):
            rules, papers, schema = (
                folder_rules(listed),
                folder_block(listed),
                folder_schema(listed),
            )
        else:
            rules, papers, schema = LIST_SYSTEM_PROMPT, list_block(listed), LIST_SCHEMA
        return [Block(rules, keep), Block(papers, keep)], schema

    async def _on_list[Draft: (ListChatDraft, FolderDraft)](
        self,
        shape: type[Draft],
        listed: ListContext | FolderContext,
        question: Question,
        task: Task,
        model: str,
        *,
        must_answer: bool,
        on_text: AnswerWatcher | None,
    ) -> Draft:
        system, schema = self._list_system(listed)
        key = (model, self._effort_for(model), listed.saved_as)
        started = time.monotonic()

        def begun() -> None:
            if listed.saved_as:
                self._used_at[key] = max(started, self._used_at.get(key, started))
                self._lists[listed.saved_as] = (_print_of(system), 0)

        async def ask(schema: dict[str, Any], on_start: Callable[[], None] | None) -> Draft:
            return await self._send_as(
                shape,
                schema,
                system,
                question,
                task,
                model=model,
                saved_as=listed.saved_as or None,
                on_start=on_start,
                on_text=on_text,
            )

        draft = await ask(schema, begun)
        if must_answer and not draft.answer.strip():
            # It put the answer off all the same. A format without the ways to do so can't fail,
            # but it loses the cached papers, so it is only the last resort.
            draft = await ask(answer_only(schema), None)
        return draft

    async def list_chat(self, listed: ListContext, request: ListChatRequest) -> ListChatDraft:
        return await self._on_list(
            ListChatDraft,
            listed,
            with_turns(list_chat_instruction(request)),
            Task.REVIEW if listed.kind == "review" else Task.MAP,
            self._model,
            must_answer=request.must_answer,
            on_text=request.on_text,
        )

    async def ask_folder(self, folder: FolderContext, request: FolderRequest) -> FolderDraft:
        return await self._on_list(
            FolderDraft,
            folder,
            with_turns(folder_instruction(request)),
            Task.NOTEBOOK if request.writing else Task.FOLDER,
            self._reader_model,
            must_answer=request.must_answer,
            on_text=request.on_text,
        )

    async def organize(self, request: OrganizeRequest) -> OrganizeDraft:
        # Several requests tend to come in a row, and the papers stay the same between them.
        system = [
            Block(ORGANIZE_SYSTEM_PROMPT, Keep.SHORT),
            Block(organize_block(request), Keep.SHORT),
        ]
        return await self._send_as(
            OrganizeDraft,
            ORGANIZE_SCHEMA,
            system,
            Question(organize_instruction(request)),
            Task.ORGANIZE,
            model=self._reader_model,
        )

    async def connect(self, paper_id: str, request: ConnectRequest) -> ConnectDraft:
        # A few short judgements on passages that are on screen already, so quickness comes first.
        return await self._send_as(
            ConnectDraft,
            CONNECT_SCHEMA,
            _rules(CONNECT_SYSTEM_PROMPT),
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
                _rules(CHECK_CLAIMS_SYSTEM_PROMPT + ONLY_IF_SURE),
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
            _rules(CHECK_CLAIMS_SYSTEM_PROMPT),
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
        system = _rules(SCREEN_SYSTEM_PROMPT)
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
        return Saving.PLAIN_TERMS in self.savings

    def answer_rules(self, request: ChatRequest) -> str:
        """What a chat answer keeps to, besides its level. On calculations it was more complete
        too, but 9 s slower with the same results, so Ryan left them out."""
        complete = Saving.COMPLETE in self.savings and not needs_working_out(request)
        return COMPLETE_ANSWER if complete else ""

    @property
    def _everyday_keep(self) -> Keep:
        """For the copy of a paper that everyday questions read."""
        return Keep.SHORT if Saving.FIVE_MINUTES in self.savings else Keep.LONG

    @property
    def _everyday_term(self) -> float:
        return self._short_term if self._everyday_keep is Keep.SHORT else self._long_term

    def _paper_system(self, paper: PaperContext, keep: Keep) -> list[Block]:
        # The instructions and the paper text form a stable prefix shared by every call on the
        # same paper, so a cache breakpoint sits right after the paper. The one after the
        # instructions lets the next paper read those from the cache. The Guide and
        # summary written on upload fill it, so the reader's first question reads the paper from
        # cache. The reading notes get a breakpoint too: they change once or twice per paper.
        # All of them get the shorter text, or they could not share that copy.
        if Saving.COMPLETE in self.savings:
            paper = replace(paper, pages=shorter(paper.pages))
        return [
            Block(SYSTEM_PROMPT, keep),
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
        on_start: Callable[[], None] | None = None,
        on_text: AnswerWatcher | None = None,
        read: Callable[[str], str] | None = None,
    ) -> Output:
        """One answer on a paper. ``light``: with little thought."""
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
                self.output_schema,
                self._paper_system(paper, keep),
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
        model: str | None = None,
        paper_id: str | None = None,
        saved_as: str | None = None,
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
                paper_id=paper_id,
                saved_as=saved_as,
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
                "choose another model under AI model in Settings."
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
            draft = shape.model_validate(json.loads(reply.text))
        except (json.JSONDecodeError, ValidationError) as error:
            raise AIProviderError(f"{self.label} returned an answer in the wrong shape") from error
        if isinstance(draft, Answered):
            draft.stand_in = reply.stand_in
        return draft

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
        paper_id: str | None = None,
        saved_as: str | None = None,
        max_tokens: int | None = None,
        on_start: Callable[[], None] | None = None,
        on_text: AnswerWatcher | None = None,
        read: Callable[[str], str] | None = None,
    ) -> Reply:
        """One request, with its tokens recorded whatever came of it."""
        keys, allowance = self.keys, None
        if self._allow is not None:
            try:
                allowance = await self._allow(paper_id)
            except AILimitError:
                more = await self._more_keys() if self._more_keys is not None else None
                if more is None:
                    raise
                keys = more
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
        )
        paper = (model, effort, saved_as or paper_id or "")
        cached = self._is_cached(paper)
        whole = call.max_tokens
        held = 0.0

        async def pay_with(payer: Payer) -> Reply:
            if saved_as or paper_id:
                if self._cached_by.get(paper, payer.key_id) != payer.key_id:
                    self._used_at.pop(paper, None)
                    if task is Task.KEEP_READY:
                        raise _CachedElsewhereError
                self._cached_by[paper] = payer.key_id
            return await self._ask_now(
                replace(call, payer=payer),
                task,
                paper_id,
                on_start,
                on_text,
                cached=self._is_cached(paper),
            )

        if allowance is not None:
            within, held = _within(call, allowance, cached=cached)
            # Work left for the night is sent as it is: asked for again, it has to be the same.
            if tonight() is None:
                call = within
            allowance.hold(held)
        try:
            reply = await keys.pay(pay_with)
        finally:
            if allowance is not None:
                allowance.hold(-held)
        if allowance and reply.stop is Stop.CUT_OFF and call.max_tokens < whole:
            raise AILimitError(allowance.stopped)
        return reply

    def _is_cached(self, paper: tuple[str, str, str]) -> bool:
        return time.monotonic() - self._used_at.get(paper, float("-inf")) < self._short_term

    async def _count_cut_short(
        self, call: Call, task: Task, paper_id: str | None, *, cached: bool
    ) -> None:
        """Someone left, or deleted a review, while its answer was written. It is billed all the
        same, but how much is only said at the end, so an estimate is recorded. Otherwise, starting
        and stopping over and over would use the AI for nothing."""
        night = tonight()
        if self._record is None or (night is not None and not night.dropped):
            return  # an app that closes takes up the night's work again later, and counts it then
        tokens = replace(_prompt(call, cached=cached), output=min(call.max_tokens, USUAL_ANSWER))
        use = AIUse(
            task, call.model, tokens, paper_id, self.on_plan, night is not None, call.payer.key_id
        )

        async def record() -> None:
            if self._record is not None:
                await self._record(use)

        late = asyncio.create_task(record())
        self._late.add(late)
        late.add_done_callback(self._late.discard)
        await asyncio.shield(late)

    async def _ask_now(
        self,
        call: Call,
        task: Task,
        paper_id: str | None,
        on_start: Callable[[], None] | None,
        on_text: AnswerWatcher | None,
        *,
        cached: bool,
    ) -> Reply:
        try:
            return await self._ask_and_count(call, task, paper_id, on_start, on_text)
        except asyncio.CancelledError:
            await self._count_cut_short(call, task, paper_id, cached=cached)
            raise

    async def _ask_and_count(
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
                    AIUse(
                        task,
                        used_model,
                        tokens,
                        paper_id,
                        self.on_plan,
                        reply.batch,
                        call.payer.key_id,
                    )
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


def _prompt(call: Call, *, cached: bool) -> Tokens:
    """About what the call sends."""
    saved = sum(len(block.text) for block in call.system) / CHARS_A_TOKEN
    question = call.question
    asked = (len(question.text) + sum(map(len, question.earlier))) / CHARS_A_TOKEN
    if call.question.image_png is not None:
        asked += PICTURE_TOKENS
    return Tokens(
        input=round(asked),
        cache_read=round(saved) if cached else 0,
        cache_write_5m=0 if cached else round(saved),
    )


def _within(call: Call, allowance: Allowance, *, cached: bool) -> tuple[Call, float]:
    """The call with room to write only what is still paid for, and the dollars to hold for it
    while it runs. The model itself stops there, thinking included. Raises AILimitError when there
    is no room for an answer."""
    each = cost_usd(call.model, Tokens(output=1_000))
    if each is None:  # the price is not known, so nothing is counted either
        return call, 0.0
    reading = cost_usd(call.model, _prompt(call, cached=cached)) or 0.0
    room = int((allowance.left() - reading) / each * 1_000)
    if room < min(call.max_tokens, SHORTEST_ANSWER):
        raise AILimitError(allowance.too_few)
    most = min(call.max_tokens, room)
    return replace(call, max_tokens=most), reading + min(most, USUAL_ANSWER) * each / 1_000


def _rules(text: str) -> list[Block]:
    """Instructions that are the same for whatever is asked, for requests that tend to come several
    at a time. At night all of them are sent at once, so none could read what another wrote."""
    return [Block(text, Keep.SHORT if tonight() is None else None)]


def _print_of(system: list[Block]) -> str:
    return hashlib.sha256("\0".join(block.text for block in system).encode()).hexdigest()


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


def quote_watcher(on_quotes: Callable[[list[str]], None]) -> AnswerWatcher:
    """Hears a reply grow, and passes on its quotes as each is finished."""
    heard = 0

    def on_reply(text: str) -> None:
        nonlocal heard
        try:
            written = from_json(text, allow_partial=True)  # leaves out a string still being written
        except ValueError:
            return
        listed = written.get("quotes") if isinstance(written, dict) else None
        quotes = [q for q in listed if isinstance(q, str)] if isinstance(listed, list) else []
        if len(quotes) < heard:
            heard = 0  # another model took over and began again
        if len(quotes) > heard:
            heard = len(quotes)
            on_quotes(quotes)

    return on_reply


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
