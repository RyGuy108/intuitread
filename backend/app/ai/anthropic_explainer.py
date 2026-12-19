import base64
import json
from typing import Any, cast

import anthropic
from anthropic.types.beta import BetaOutputConfigParam
from pydantic import BaseModel, ValidationError

from app.ai.base import (
    AIProviderError,
    AIRefusedError,
    ChatDraft,
    ChatRequest,
    ExplainDraft,
    ExplainRequest,
    PaperContext,
)
from app.ai.prompts import SYSTEM_PROMPT, chat_instruction, explain_instruction, paper_block

FALLBACK_BETA = "server-side-fallback-2026-07-01"

_QUOTES_SCHEMA: dict[str, Any] = {"type": "array", "items": {"type": "string"}}
EXPLAIN_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "explanation": {"type": "string"},
        "key_terms": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"term": {"type": "string"}, "meaning": {"type": "string"}},
                "required": ["term", "meaning"],
                "additionalProperties": False,
            },
        },
        "quotes": _QUOTES_SCHEMA,
    },
    "required": ["explanation", "key_terms", "quotes"],
    "additionalProperties": False,
}
CHAT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {"answer": {"type": "string"}, "quotes": _QUOTES_SCHEMA},
    "required": ["answer", "quotes"],
    "additionalProperties": False,
}


class AnthropicExplainer:
    name = "anthropic"

    def __init__(
        self,
        client: anthropic.AsyncAnthropic,
        *,
        model: str,
        effort: str,
        max_tokens: int,
    ) -> None:
        self._client = client
        self._model = model
        self._effort = effort
        self._max_tokens = max_tokens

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
        return await self._call(
            paper, [{"role": "user", "content": content}], EXPLAIN_SCHEMA, ExplainDraft
        )

    async def chat(self, paper: PaperContext, request: ChatRequest) -> ChatDraft:
        # Earlier turns come from the memory file inside the instruction, so explanations and
        # chat answers share one history.
        messages: list[dict[str, Any]] = [{"role": "user", "content": chat_instruction(request)}]
        return await self._call(paper, messages, CHAT_SCHEMA, ChatDraft)

    async def _call[ModelT: BaseModel](
        self,
        paper: PaperContext,
        messages: list[dict[str, Any]],
        schema: dict[str, Any],
        model_type: type[ModelT],
    ) -> ModelT:
        # The instructions and the paper text form a stable prefix shared by every explain and
        # chat call on the same paper, so the cache breakpoint sits right after the paper.
        system = [
            {"type": "text", "text": SYSTEM_PROMPT},
            {"type": "text", "text": paper_block(paper), "cache_control": {"type": "ephemeral"}},
        ]
        try:
            async with self._client.beta.messages.stream(
                model=self._model,
                max_tokens=self._max_tokens,
                system=system,  # type: ignore[arg-type]
                messages=messages,  # type: ignore[arg-type]
                output_config=cast(
                    BetaOutputConfigParam,
                    {"effort": self._effort, "format": {"type": "json_schema", "schema": schema}},
                ),
                betas=[FALLBACK_BETA],
                fallbacks="default",
            ) as stream:
                response = await stream.get_final_message()
        except anthropic.RateLimitError as error:
            raise AIProviderError("Claude is rate limited; try again in a moment") from error
        except anthropic.APIStatusError as error:
            raise AIProviderError(f"Claude request failed ({error.status_code})") from error
        except anthropic.APIConnectionError as error:
            raise AIProviderError("could not reach Claude") from error

        if response.stop_reason == "refusal":
            raise AIRefusedError("Claude declined to answer this request")
        if response.stop_reason == "max_tokens":
            raise AIProviderError("the answer was cut off; try a smaller selection")
        text = next((block.text for block in response.content if block.type == "text"), None)
        if text is None:
            raise AIProviderError("Claude returned no answer")
        try:
            return model_type.model_validate(json.loads(text))
        except (json.JSONDecodeError, ValidationError) as error:
            raise AIProviderError("Claude returned an answer in the wrong shape") from error
