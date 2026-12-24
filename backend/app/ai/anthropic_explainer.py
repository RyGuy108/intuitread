import base64
import json
from collections import Counter
from collections.abc import Callable
from typing import Any, cast

import anthropic
from anthropic.types.beta import BetaOutputConfigParam
from pydantic import BaseModel, ValidationError
from pydantic_core import from_json

from app.ai.base import (
    AIProviderError,
    AIRefusedError,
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
    ThemeDraft,
    ThemeRequest,
)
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
    ) -> None:
        self._client = client
        self._model = model
        # Screening reads many abstracts; a cheaper model can be set for it alone.
        self._screen_model = screen_model or model
        self._effort = effort
        self._max_tokens = max_tokens
        # Tokens used since the app started, by kind.
        self.usage: Counter[str] = Counter()
        self._cache = {"type": "ephemeral", "ttl": cache_ttl}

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
        out = await self._call(paper, messages, on_text=request.on_text)
        return ExplainDraft(explanation=out.answer, key_terms=out.key_terms, quotes=out.quotes)

    async def chat(self, paper: PaperContext, request: ChatRequest) -> ChatDraft:
        # Earlier turns come from the memory file inside the instruction, so explanations and
        # chat answers share one history.
        messages: list[dict[str, Any]] = [{"role": "user", "content": chat_instruction(request)}]
        out = await self._call(paper, messages, on_text=request.on_text)
        return ChatDraft(answer=out.answer, quotes=out.quotes)

    async def digest(self, paper: PaperContext, request: DigestRequest) -> str:
        messages = [{"role": "user", "content": digest_instruction(request)}]
        out = await self._call(paper, messages, on_start=request.on_start)
        return out.answer

    async def cite(self, paper: PaperContext, request: CiteRequest) -> CiteDraft:
        out = await self._call(paper, [{"role": "user", "content": cite_instruction(request)}])
        return CiteDraft(quotes=out.quotes)

    async def structured_summary(
        self, paper: PaperContext, request: SummaryRequest
    ) -> SummaryDraft:
        content = summary_instruction(request)
        out = await self._call(paper, [{"role": "user", "content": content}])
        return SummaryDraft(points=out.points)

    async def prerequisites(self, paper: PaperContext, request: PrereqRequest) -> PrereqDraft:
        content = prerequisites_instruction(request)
        out = await self._call(paper, [{"role": "user", "content": content}])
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
        out = await self._send(system, messages)
        return LibraryChatDraft(answer=out.answer, papers=out.papers)

    async def list_chat(self, listed: ListContext, request: ListChatRequest) -> ListChatDraft:
        # The list stays the same between questions; what the reader has done with it does not,
        # so that goes with the question.
        system: list[dict[str, Any]] = [
            {"type": "text", "text": LIST_SYSTEM_PROMPT},
            {"type": "text", "text": list_block(listed), "cache_control": self._cache},
        ]
        messages = [{"role": "user", "content": list_chat_instruction(request)}]
        out = await self._send_as(
            _Output, OUTPUT_SCHEMA, system, messages, on_text=request.on_text
        )
        return ListChatDraft(answer=out.answer, quotes=out.quotes, papers=out.papers)

    async def reading_map(self, request: ReadingMapRequest) -> ReadingMapDraft:
        system: list[dict[str, Any]] = [{"type": "text", "text": READING_MAP_SYSTEM_PROMPT}]
        messages = [{"role": "user", "content": reading_map_instruction(request)}]
        out = await self._send(system, messages)
        return ReadingMapDraft(picks=picks_from_titles(out.papers, request))

    async def plan_review(self, request: ReviewPlanRequest) -> ReviewPlanDraft:
        system: list[dict[str, Any]] = [{"type": "text", "text": REVIEW_PLAN_SYSTEM_PROMPT}]
        messages = [{"role": "user", "content": review_plan_instruction(request)}]
        return await self._send_as(ReviewPlanDraft, PLAN_SCHEMA, system, messages)

    async def screen_papers(self, request: ScreenRequest) -> ScreenDraft:
        system: list[dict[str, Any]] = [{"type": "text", "text": SCREEN_SYSTEM_PROMPT}]
        messages = [{"role": "user", "content": screen_instruction(request)}]
        # Many short, independent judgements: low effort keeps a review of 100 papers quick.
        return await self._send_as(
            ScreenDraft, SCREEN_SCHEMA, system, messages, effort="low", model=self._screen_model
        )

    async def map_themes(self, request: ThemeRequest) -> ThemeDraft:
        system: list[dict[str, Any]] = [{"type": "text", "text": THEME_SYSTEM_PROMPT}]
        messages = [{"role": "user", "content": theme_instruction(request)}]
        return await self._send_as(ThemeDraft, THEME_SCHEMA, system, messages)

    async def _call(
        self,
        paper: PaperContext,
        messages: list[dict[str, Any]],
        *,
        on_start: Callable[[], None] | None = None,
        on_text: AnswerWatcher | None = None,
    ) -> _Output:
        # The instructions and the paper text form a stable prefix shared by every call on the
        # same paper, so the first cache breakpoint sits right after the paper. The digest call
        # made on upload writes it, so the reader's first question reads the paper from cache.
        # The reading notes get a second breakpoint: they change once or twice per paper.
        record: dict[str, Any] = {"type": "text", "text": record_block(paper)}
        if paper.digest.strip():
            record["cache_control"] = self._cache
        system: list[dict[str, Any]] = [
            {"type": "text", "text": SYSTEM_PROMPT},
            {"type": "text", "text": paper_block(paper), "cache_control": self._cache},
            record,
        ]
        return await self._send_as(
            _Output, OUTPUT_SCHEMA, system, messages, on_start=on_start, on_text=on_text
        )

    async def _send(self, system: list[dict[str, Any]], messages: list[dict[str, Any]]) -> _Output:
        return await self._send_as(_Output, OUTPUT_SCHEMA, system, messages)

    async def _send_as[Draft: BaseModel](
        self,
        shape: type[Draft],
        schema: dict[str, Any],
        system: list[dict[str, Any]],
        messages: list[dict[str, Any]],
        *,
        effort: str | None = None,
        model: str | None = None,
        on_start: Callable[[], None] | None = None,
        on_text: AnswerWatcher | None = None,
    ) -> Draft:
        try:
            async with self._client.beta.messages.stream(
                model=model or self._model,
                max_tokens=self._max_tokens,
                system=system,  # type: ignore[arg-type]
                messages=messages,  # type: ignore[arg-type]
                output_config=cast(
                    BetaOutputConfigParam,
                    {
                        "effort": effort or self._effort,
                        "format": {"type": "json_schema", "schema": schema},
                    },
                ),
                betas=[FALLBACK_BETA],
                fallbacks="default",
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

        used = response.usage
        self.usage["calls"] += 1
        self.usage["input"] += used.input_tokens
        self.usage["cache written"] += used.cache_creation_input_tokens or 0
        self.usage["cache read"] += used.cache_read_input_tokens or 0
        self.usage["output"] += used.output_tokens
        if response.stop_reason == "refusal":
            raise AIRefusedError("Claude declined to answer this request")
        if response.stop_reason == "max_tokens":
            raise AIProviderError("the answer was cut off; try a smaller selection")
        text = _reply(_texts(response))
        if not text:
            raise AIProviderError("Claude returned no answer")
        try:
            return shape.model_validate(json.loads(text))
        except (json.JSONDecodeError, ValidationError) as error:
            raise AIProviderError("Claude returned an answer in the wrong shape") from error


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
