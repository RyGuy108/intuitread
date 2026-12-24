"""Answers from Claude."""

import base64
from collections.abc import Callable
from typing import Any, cast

import anthropic
from anthropic.types.beta import BetaMessage, BetaOutputConfigParam

from app.ai.base import AIProviderError, AnswerWatcher, UseLimiter, UseRecorder
from app.ai.hosted_explainer import (
    Block,
    Call,
    HostedExplainer,
    Keep,
    Models,
    Question,
    Reply,
    Stop,
)
from app.ai.pricing import Tokens

FALLBACK_BETA = "server-side-fallback-2026-07-01"
CACHE_SECONDS = {"5m": 300.0, "1h": 3600.0}
STOPS = {
    "refusal": Stop.REFUSED,
    "max_tokens": Stop.CUT_OFF,
    "schema_enforcement_failed": Stop.WRONG_SHAPE,
}


class AnthropicExplainer(HostedExplainer):
    name = "anthropic"
    label = "Claude"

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
        draft_model: str | None = None,
        record: UseRecorder | None = None,
        allow: UseLimiter | None = None,
    ) -> None:
        reader = reader_model or model
        super().__init__(
            Models(model, reader, notes_model or reader, screen_model or model, draft_model),
            effort=effort,
            max_tokens=max_tokens,
            long_term=CACHE_SECONDS[cache_ttl],
            short_term=CACHE_SECONDS["5m"],
            record=record,
            allow=allow,
        )
        self._client = client
        self._ttl = {Keep.LONG: cache_ttl, Keep.SHORT: "5m"}

    def _block(self, block: Block) -> dict[str, Any]:
        text: dict[str, Any] = {"type": "text", "text": block.text}
        if block.keep is not None:
            text["cache_control"] = {"type": "ephemeral", "ttl": self._ttl[block.keep]}
        return text

    async def _request(
        self,
        call: Call,
        on_start: Callable[[], None] | None,
        on_text: AnswerWatcher | None,
    ) -> Reply:
        # Haiku has no model to fall back on when it declines.
        fallback: dict[str, Any] = (
            {} if "haiku" in call.model else {"betas": [FALLBACK_BETA], "fallbacks": "default"}
        )
        message = {"role": "user", "content": _content(call.question)}
        try:
            async with self._client.beta.messages.stream(
                model=call.model,
                max_tokens=call.max_tokens,
                system=[self._block(block) for block in call.system],  # type: ignore[misc]
                messages=[message],  # type: ignore[list-item]
                output_config=cast(
                    BetaOutputConfigParam,
                    {
                        "effort": call.effort,
                        "format": {"type": "json_schema", "schema": call.schema},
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
                            answer = call.read(_reply(_texts(stream.current_message_snapshot)))
                            if answer and answer != shown:
                                shown = answer
                                on_text(answer)
                response = await stream.get_final_message()
        except anthropic.RateLimitError as error:
            raise AIProviderError("Claude is rate limited; try again in a moment") from error
        except (anthropic.AuthenticationError, anthropic.PermissionDeniedError) as error:
            raise AIProviderError(
                "Claude did not accept the API key; check it under AI model in the library, or "
                "ANTHROPIC_API_KEY in .env"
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
        return Reply(
            _reply(_texts(response)),
            STOPS.get(response.stop_reason or "", Stop.DONE),
            _uses(response),
        )


def _content(question: Question) -> str | list[dict[str, Any]]:
    if question.image_png is None:
        return question.text
    data = base64.b64encode(question.image_png).decode("ascii")
    return [
        {
            "type": "image",
            "source": {"type": "base64", "media_type": "image/png", "data": data},
        },
        {"type": "text", "text": question.text},
    ]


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
