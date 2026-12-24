import asyncio
import base64
import json
import time
from collections import Counter
from collections.abc import Awaitable, Callable
from typing import Any, cast

import anthropic
from anthropic.types.beta import BetaMessage, BetaOutputConfigParam
from pydantic import BaseModel, ValidationError
from pydantic_core import from_json

from app.ai.base import (
    AIProviderError,
    AIRefusedError,
    AIUse,
    AnswerWatcher,
    ChatDraft,
    ChatRequest,
    CiteDraft,
    CiteRequest,
    DigestRequest,
    ExplainDraft,
    ExplainRequest,
    KeyTerm,
    LibraryChatDraft,
    LibraryChatRequest,
    LibraryContext,
    ListChatDraft,
    ListChatRequest,
    ListContext,
    MapPick,
    PaperContext,
    PaperSuggestion,
    PrereqDraft,
    PrereqRequest,
    ReadingMapDraft,
    ReadingMapRequest,
    ReviewPlanDraft,
    ReviewPlanRequest,
    ScreenDraft,
    ScreenRequest,
    SummaryDraft,
    SummaryPoint,
    SummaryRequest,
    SummarySection,
    Task,
    ThemeDraft,
    ThemeRequest,
    UseRecorder,
)
from app.ai.pricing import Tokens
from app.ai.prompts import (
    LIBRARY_SYSTEM_PROMPT,
    LIST_SYSTEM_PROMPT,
    READING_MAP_SYSTEM_PROMPT,
    REVIEW_PLAN_SYSTEM_PROMPT,
    SCREEN_SYSTEM_PROMPT,
    SYSTEM_PROMPT,
    THEME_SYSTEM_PROMPT,
    chat_instruction,
    cite_instruction,
    digest_instruction,
    explain_instruction,
    library_block,
    library_chat_instruction,
    list_block,
    list_chat_instruction,
    paper_block,
    prerequisites_instruction,
    reading_map_instruction,
    record_block,
    review_plan_instruction,
    screen_instruction,
    summary_instruction,
    theme_instruction,
)

FALLBACK_BETA = "server-side-fallback-2026-07-01"
CACHE_SECONDS = {"5m": 300.0, "1h": 3600.0}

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
                "properties": {"term": {"type": "string"}, "meaning": {"type": "string"}},
                "required": ["term", "meaning"],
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
    },
    "required": ["answer", "key_terms", "quotes", "papers", "points"],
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


class _Output(BaseModel):
    answer: str
    key_terms: list[KeyTerm] = []
    quotes: list[str] = []
    papers: list[PaperSuggestion] = []
    points: list[SummaryPoint] = []


class AnthropicExplainer:
    name = "anthropic"

    def __init__(
        self,
        client: anthropic.AsyncAnthropic,
        *,
        model: str,
        effort: str,
        max_tokens: int,
        cache_ttl: str = "1h",
        screen_model: str | None = None,
        reader_model: str | None = None,
        notes_model: str | None = None,
        record: UseRecorder | None = None,
    ) -> None:
        self._client = client
        # The strongest model: hard questions, reading maps and literature reviews.
        self._model = model
        # Everything the reader sees about one paper. It is one model because the prompt cache is
        # kept per model.
        self._reader_model = reader_model or model
        # The background reading notes.
        self._notes_model = notes_model or self._reader_model
        # The first pass over a review's abstracts. The strongest model then rates the best again.
        self._screen_model = screen_model or model
        self._effort = effort
        self._max_tokens = max_tokens
        # Tokens used since the app started, by kind.
        self.usage: Counter[str] = Counter()
        self._record = record
        self._ttl = cache_ttl
        self._cache = {"type": "ephemeral", "ttl": cache_ttl}
        # By model and paper: when the cached paper was last used, and the call loading it now.
        self._used_at: dict[tuple[str, str], float] = {}
        self._loading: dict[tuple[str, str], asyncio.Event] = {}

    async def explain(self, paper: PaperContext, request: ExplainRequest) -> ExplainDraft:
        content: list[dict[str, Any]] = []
        if request.image_png:
            content.append(
                {
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": "image/png",
                        "data": base64.b64encode(request.image_png).decode("ascii"),
                    },
                }
            )
        content.append({"type": "text", "text": explain_instruction(request)})
        messages = [{"role": "user", "content": content}]
        out = await self._call(
            paper, messages, Task.EXPLAIN, model=self._for(request), on_text=request.on_text
        )
        return ExplainDraft(explanation=out.answer, key_terms=out.key_terms, quotes=out.quotes)

    async def chat(self, paper: PaperContext, request: ChatRequest) -> ChatDraft:
        # Earlier turns come from the memory file inside the instruction, so explanations and
        # chat answers share one history.
        messages: list[dict[str, Any]] = [{"role": "user", "content": chat_instruction(request)}]
        out = await self._call(
            paper, messages, Task.QUESTION, model=self._for(request), on_text=request.on_text
        )
        return ChatDraft(answer=out.answer, quotes=out.quotes)

    async def digest(self, paper: PaperContext, request: DigestRequest) -> str:
        messages = [{"role": "user", "content": digest_instruction(request)}]
        if self._notes_model != self._reader_model and request.on_start is not None:
            request.on_start()  # the notes fill a cache of their own: nothing to wait for
        try:
            out = await self._call(
                paper, messages, Task.NOTES, model=self._notes_model, on_start=request.on_start
            )
        except AIRefusedError:
            if self._notes_model == self._reader_model:
                raise
            # The small model has no other to fall back on, and turns some biology papers away.
            out = await self._call(paper, messages, Task.NOTES, on_start=request.on_start)
        return out.answer

    async def keep_ready(self, paper_id: str, load: Callable[[], Awaitable[PaperContext]]) -> None:
        """Use the cached paper once more when it is about to be forgotten. Each use, at a small
        fraction of the price of loading it, keeps it for another full term."""
        key = (self._reader_model, paper_id)
        term = CACHE_SECONDS[self._ttl]
        idle = time.monotonic() - self._used_at.get(key, float("-inf"))
        if not term * 0.7 <= idle < term * 0.97:
            return  # used not long ago, or already forgotten: loading it again is not worth it
        last = self._used_at[key]
        self._used_at[key] = time.monotonic()  # so that a second tab does not do the same
        try:
            # The request must match the others up to the cached part, output format included;
            # that rules out asking for no output at all, so it asks for one token.
            await self._stream(
                self._reader_model,
                self._paper_system(await load(), self._reader_model),
                [{"role": "user", "content": "Reply with an empty answer."}],
                OUTPUT_SCHEMA,
                Task.KEEP_READY,
                paper_id=paper_id,
                max_tokens=1,
            )
        except BaseException:
            self._used_at[key] = last
            raise

    async def cite(self, paper: PaperContext, request: CiteRequest) -> CiteDraft:
        out = await self._call(
            paper, [{"role": "user", "content": cite_instruction(request)}], Task.FIND
        )
        return CiteDraft(quotes=out.quotes)

    async def structured_summary(
        self, paper: PaperContext, request: SummaryRequest
    ) -> SummaryDraft:
        content = summary_instruction(request)
        out = await self._call(paper, [{"role": "user", "content": content}], Task.SUMMARY)
        return SummaryDraft(points=out.points)

    async def prerequisites(self, paper: PaperContext, request: PrereqRequest) -> PrereqDraft:
        content = prerequisites_instruction(request)
        out = await self._call(paper, [{"role": "user", "content": content}], Task.GUIDE)
        return PrereqDraft(overview=out.answer, concepts=out.key_terms, papers=out.papers)

    async def library_chat(
        self, library: LibraryContext, request: LibraryChatRequest
    ) -> LibraryChatDraft:
        # The library listing changes only when a paper is added or edited, so it is cached
        # between the reader's messages.
        system: list[dict[str, Any]] = [
            {"type": "text", "text": LIBRARY_SYSTEM_PROMPT},
            {"type": "text", "text": library_block(library), "cache_control": self._cache},
        ]
        messages = [{"role": "user", "content": library_chat_instruction(request)}]
        out = await self._send(system, messages, Task.LIBRARY)
        return LibraryChatDraft(answer=out.answer, papers=out.papers)

    async def list_chat(self, listed: ListContext, request: ListChatRequest) -> ListChatDraft:
        # The list stays the same between questions; what the reader has done with it does not,
        # so that goes with the question.
        system: list[dict[str, Any]] = [
            {"type": "text", "text": LIST_SYSTEM_PROMPT},
            {"type": "text", "text": list_block(listed), "cache_control": self._cache},
        ]
        messages = [{"role": "user", "content": list_chat_instruction(request)}]
        task = Task.REVIEW if listed.kind == "review" else Task.MAP
        out = await self._send_as(
            _Output, OUTPUT_SCHEMA, system, messages, task, on_text=request.on_text
        )
        return ListChatDraft(answer=out.answer, quotes=out.quotes, papers=out.papers)

    async def reading_map(self, request: ReadingMapRequest) -> ReadingMapDraft:
        system: list[dict[str, Any]] = [{"type": "text", "text": READING_MAP_SYSTEM_PROMPT}]
        messages = [{"role": "user", "content": reading_map_instruction(request)}]
        out = await self._send(system, messages, Task.MAP)
        return ReadingMapDraft(picks=picks_from_titles(out.papers, request))

    async def plan_review(self, request: ReviewPlanRequest) -> ReviewPlanDraft:
        system: list[dict[str, Any]] = [{"type": "text", "text": REVIEW_PLAN_SYSTEM_PROMPT}]
        messages = [{"role": "user", "content": review_plan_instruction(request)}]
        return await self._send_as(ReviewPlanDraft, PLAN_SCHEMA, system, messages, Task.REVIEW)

    async def screen_papers(self, request: ScreenRequest) -> ScreenDraft:
        system: list[dict[str, Any]] = [{"type": "text", "text": SCREEN_SYSTEM_PROMPT}]
        messages = [{"role": "user", "content": screen_instruction(request)}]

        async def rate(model: str) -> ScreenDraft:
            # Many short, independent judgements: low effort keeps a review of 100 papers quick.
            draft = await self._send_as(
                ScreenDraft,
                SCREEN_SCHEMA,
                system,
                messages,
                Task.REVIEW,
                effort="low",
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
        system: list[dict[str, Any]] = [{"type": "text", "text": THEME_SYSTEM_PROMPT}]
        messages = [{"role": "user", "content": theme_instruction(request)}]
        return await self._send_as(ThemeDraft, THEME_SCHEMA, system, messages, Task.REVIEW)

    def _for(self, request: ChatRequest | ExplainRequest) -> str:
        return self._model if request.hard else self._reader_model

    def _paper_system(self, paper: PaperContext, model: str) -> list[dict[str, Any]]:
        # The instructions and the paper text form a stable prefix shared by every call on the
        # same paper, so the first cache breakpoint sits right after the paper. The Guide and
        # summary written on upload fill it, so the reader's first question reads the paper from
        # cache. The reading notes get a second breakpoint: they change once or twice per paper.
        # Only the reader model's copy is used all through a visit; the others' calls come close
        # together, so they take the cheaper five minutes.
        ttl = self._ttl if model == self._reader_model else "5m"
        cache = {"type": "ephemeral", "ttl": ttl}
        record: dict[str, Any] = {"type": "text", "text": record_block(paper)}
        if paper.digest.strip():
            record["cache_control"] = cache
        return [
            {"type": "text", "text": SYSTEM_PROMPT},
            {"type": "text", "text": paper_block(paper), "cache_control": cache},
            record,
        ]

    async def _call(
        self,
        paper: PaperContext,
        messages: list[dict[str, Any]],
        task: Task,
        *,
        model: str | None = None,
        on_start: Callable[[], None] | None = None,
        on_text: AnswerWatcher | None = None,
    ) -> _Output:
        model = model or self._reader_model
        key = (model, paper.paper_id)
        while (loading := self._loading.get(key)) is not None:
            # Another call is loading this paper: once it begins to answer, this one can read the
            # paper from the cache instead of paying to load it too. (If that call fails, the
            # next in line loads it.)
            await loading.wait()
        started = time.monotonic()
        term = CACHE_SECONDS[self._ttl if model == self._reader_model else "5m"]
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
                _Output,
                OUTPUT_SCHEMA,
                self._paper_system(paper, model),
                messages,
                task,
                model=model,
                paper_id=paper.paper_id,
                on_start=begun,
                on_text=on_text,
            )
        finally:
            finish_loading()

    async def _send(
        self, system: list[dict[str, Any]], messages: list[dict[str, Any]], task: Task
    ) -> _Output:
        return await self._send_as(_Output, OUTPUT_SCHEMA, system, messages, task)

    async def _send_as[Draft: BaseModel](
        self,
        shape: type[Draft],
        schema: dict[str, Any],
        system: list[dict[str, Any]],
        messages: list[dict[str, Any]],
        task: Task,
        *,
        effort: str | None = None,
        model: str | None = None,
        paper_id: str | None = None,
        on_start: Callable[[], None] | None = None,
        on_text: AnswerWatcher | None = None,
    ) -> Draft:
        for retry in (True, False):
            response = await self._stream(
                model or self._model,
                system,
                messages,
                schema,
                task,
                effort=effort,
                paper_id=paper_id,
                on_start=on_start,
                on_text=on_text,
            )
            # Rarely, Claude's reply does not fit the schema; the same request can then succeed.
            if response.stop_reason != "schema_enforcement_failed" or not retry:
                break
        if response.stop_reason == "refusal":
            raise AIRefusedError("Claude declined to answer this request")
        if response.stop_reason == "max_tokens":
            raise AIProviderError("the answer was cut off; try a smaller selection")
        if response.stop_reason == "schema_enforcement_failed":
            raise AIProviderError("Claude returned an answer in the wrong shape")
        text = _reply(_texts(response))
        if not text:
            raise AIProviderError("Claude returned no answer")
        try:
            return shape.model_validate(json.loads(text))
        except (json.JSONDecodeError, ValidationError) as error:
            raise AIProviderError("Claude returned an answer in the wrong shape") from error

    async def _stream(
        self,
        model: str,
        system: list[dict[str, Any]],
        messages: list[dict[str, Any]],
        schema: dict[str, Any],
        task: Task,
        *,
        effort: str | None = None,
        paper_id: str | None = None,
        max_tokens: int | None = None,
        on_start: Callable[[], None] | None = None,
        on_text: AnswerWatcher | None = None,
    ) -> BetaMessage:
        """One request, with its tokens recorded whatever came of it."""
        # Haiku has no model to fall back on when it declines.
        fallback: dict[str, Any] = (
            {} if "haiku" in model else {"betas": [FALLBACK_BETA], "fallbacks": "default"}
        )
        try:
            async with self._client.beta.messages.stream(
                model=model,
                max_tokens=max_tokens or self._max_tokens,
                system=system,  # type: ignore[arg-type]
                messages=messages,  # type: ignore[arg-type]
                output_config=cast(
                    BetaOutputConfigParam,
                    {
                        "effort": effort or self._effort,
                        "format": {"type": "json_schema", "schema": schema},
                    },
                ),
                **fallback,
            ) as stream:
                if on_start is not None or on_text is not None:
                    shown = ""
                    async for event in stream:
                        if on_start is not None:
                            on_start()  # on every event; only the first one matters
                        if on_text is not None and event.type == "text":
                            answer = _answer_so_far(_texts(stream.current_message_snapshot))
                            if answer and answer != shown:
                                shown = answer
                                on_text(answer)
                response = await stream.get_final_message()
        except anthropic.RateLimitError as error:
            raise AIProviderError("Claude is rate limited; try again in a moment") from error
        except (anthropic.AuthenticationError, anthropic.PermissionDeniedError) as error:
            raise AIProviderError(
                "Claude did not accept the API key; check ANTHROPIC_API_KEY in .env, then restart "
                "the app"
            ) from error
        except anthropic.APIStatusError as error:
            if "credit balance" in str(error).lower():
                raise AIProviderError(
                    "the Claude account for this API key is out of credit; add some at "
                    "platform.claude.com"
                ) from error
            raise AIProviderError(f"Claude request failed ({error.status_code})") from error
        except anthropic.APIConnectionError as error:
            raise AIProviderError("could not reach Claude") from error

        self.usage["calls"] += 1
        for used_model, tokens in _uses(response):
            self.usage["input"] += tokens.input
            self.usage["cache written"] += tokens.cache_write_5m + tokens.cache_write_1h
            self.usage["cache read"] += tokens.cache_read
            self.usage["output"] += tokens.output
            if self._record is not None:
                await self._record(AIUse(task, used_model, tokens, paper_id))
        return response


def _uses(response: BetaMessage) -> list[tuple[str, Tokens]]:
    """The billed tokens of a reply by model. There is more than one entry when a model declined
    part way and another took over: the reply's own usage then covers only the last."""
    attempts = response.usage.iterations or []
    if len(attempts) < 2:
        return [(response.model, _tokens(response.usage))]
    # An attempt declined before it wrote anything is listed too, but as a rule not billed.
    return [
        (getattr(attempt, "model", None) or response.model, _tokens(attempt))
        for attempt in attempts
        if attempt.output_tokens
    ]


def _tokens(usage: Any) -> Tokens:
    written = usage.cache_creation_input_tokens or 0
    # How much of it was written for an hour, which costs more than for five minutes.
    hour = usage.cache_creation.ephemeral_1h_input_tokens if usage.cache_creation else 0
    return Tokens(
        input=usage.input_tokens,
        cache_write_5m=written - hour,
        cache_write_1h=hour,
        cache_read=usage.cache_read_input_tokens or 0,
        output=usage.output_tokens,
    )


def _texts(message: Any) -> list[str]:
    return [block.text for block in message.content if block.type == "text"]


def _reply(texts: list[str]) -> str:
    """The JSON of a reply. It is one block of text, unless the model declined part way and another
    took over: that one either carries on from the first or starts the JSON again."""
    start = next((i for i in reversed(range(len(texts))) if texts[i].lstrip()[:1] == "{"), 0)
    return "".join(texts[start:])


def _answer_so_far(texts: list[str]) -> str:
    try:
        written = from_json(_reply(texts), allow_partial="trailing-strings")
    except ValueError:
        return ""
    answer = written.get("answer") if isinstance(written, dict) else None
    return answer if isinstance(answer, str) else ""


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
