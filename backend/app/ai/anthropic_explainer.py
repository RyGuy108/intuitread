"""Answers from Claude."""

import asyncio
import base64
import hashlib
import json
import logging
import time
from collections.abc import Callable, Container
from dataclasses import replace
from typing import Any

import anthropic
from anthropic.types.beta import BetaMessage

from app.ai.base import AIProviderError, AnswerWatcher, UseLimiter, UseRecorder
from app.ai.hosted_explainer import (
    Block,
    Call,
    HostedExplainer,
    Keep,
    Models,
    MoreKeys,
    Question,
    Reply,
    Stop,
)
from app.ai.keys import KeyCannotPayError, KeyRefusedError, Keys, Payer
from app.ai.overnight import GIVE_UP_AFTER, Overnight, tonight
from app.ai.pricing import Tokens
from app.ai.savings import Saving
from app.core.config import SETTINGS_FILE

logger = logging.getLogger(__name__)

FALLBACK_BETA = "server-side-fallback-2026-07-01"
TURN_EFFORT_BETA = "mid-conversation-output-config-2026-07-01"
# Who is asked next, in this order, when a model's safety check declines. Papers on security,
# biology, codes, number theory and training language models set it off now and then, harmless as
# they are. The last in each row is not among the models that Anthropic lists as having such checks.
# https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/reference/categories
NEXT_TRIES = {
    "claude-fable-5-2": ("claude-opus-5", "claude-opus-4-8"),
    "claude-opus-5-6": ("claude-opus-5-5", "claude-opus-5", "claude-opus-4-8"),
    "claude-opus-5-5": ("claude-opus-5", "claude-opus-4-8"),
    "claude-opus-5": ("claude-opus-4-8",),
    "claude-sonnet-5-6": ("claude-sonnet-5-5", "claude-sonnet-5"),
    "claude-sonnet-5-5": ("claude-sonnet-5",),
    "claude-haiku-5-5": ("claude-sonnet-5-5", "claude-sonnet-5"),
}
# Only cryptanalysis is not among the reasons for which Sonnet 5.5 declines too.
SAME_CHECKS = {"claude-sonnet-5-5"}
# For these Anthropic advises no other model: the request itself is the matter.
NOT_FOR_ANOTHER = {"general_harms", "reasoning_extraction"}
CACHE_SECONDS = {"5m": 300.0, "1h": 3600.0}
STOPS = {
    "refusal": Stop.REFUSED,
    "max_tokens": Stop.CUT_OFF,
    "schema_enforcement_failed": Stop.WRONG_SHAPE,
}


class AnthropicExplainer(HostedExplainer):
    name = "anthropic"
    label = "Claude"
    _turn_effort = True
    can_wait = True

    def __init__(
        self,
        client: anthropic.AsyncAnthropic | Keys,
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
        more_keys: MoreKeys | None = None,
        savings: Container[Saving] = (),
    ) -> None:
        reader = reader_model or model
        super().__init__(
            Models(model, reader, notes_model or reader, screen_model or model, draft_model),
            effort=effort,
            max_tokens=max_tokens,
            long_term=CACHE_SECONDS[cache_ttl],
            short_term=CACHE_SECONDS["5m"],
            keys=client if isinstance(client, Keys) else Keys([Payer(None, "", client)]),
            record=record,
            allow=allow,
            more_keys=more_keys,
            savings=savings,
        )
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
        work = tonight()
        if work is not None:
            reply = await self._later(call, work)
            # A batch has no other model to fall back on when one declines.
            if reply.stop is not Stop.REFUSED or "haiku" in call.model:
                return reply
        response = await self._stream(call, on_start, on_text, first=True)
        reply = _read(response)
        # The small model's work goes to a stronger one in the features themselves.
        if "haiku" in call.model and call.model not in (self._reader_model, self._model):
            return reply
        uses, asked = reply.uses, {call.model, *(model for model, _ in _attempts(response))}
        for other in NEXT_TRIES.get(call.model, ()):
            if reply.stop is not Stop.REFUSED:
                break
            why = _reason(response)
            if why in NOT_FOR_ANOTHER:
                break
            if other in asked or (other in SAME_CHECKS and why not in (None, "cryptanalysis")):
                continue
            logger.info("claude.next_try", extra={"declined": call.model, "why": why, "to": other})
            # The older models know no effort for one message, and have nothing saved to keep.
            again = replace(
                call, model=other, effort=call.turn_effort or call.effort, turn_effort=None
            )
            response = await self._stream(again, on_start, on_text, first=False)
            reply = _read(response)
            uses = [*uses, *reply.uses]
        return replace(reply, uses=uses, stand_in=_stand_in(call.model, response))

    async def _stream(
        self,
        call: Call,
        on_start: Callable[[], None] | None,
        on_text: AnswerWatcher | None,
        *,
        first: bool,
    ) -> BetaMessage:
        params = self._params(call)
        # The API passes a declined request on by itself, as a rule: not from Haiku, and not once a
        # reply in a given format has begun.
        if first and "haiku" not in call.model:
            params["betas"] = [FALLBACK_BETA, *params.get("betas", [])]
            params["fallbacks"] = "default"
        client: anthropic.AsyncAnthropic = call.payer.client
        try:
            async with client.beta.messages.stream(**params) as stream:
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
                return await stream.get_final_message()
        except anthropic.APIError as error:
            raise _explained(error) from error

    def _params(self, call: Call) -> dict[str, Any]:
        messages: list[dict[str, Any]] = [{"role": "user", "content": _content(call.question)}]
        params: dict[str, Any] = {
            "model": call.model,
            "max_tokens": call.max_tokens,
            "system": [self._block(block) for block in call.system],
            "messages": messages,
            "output_config": {
                "effort": call.effort,
                "format": {"type": "json_schema", "schema": call.schema},
            },
        }
        if call.model == "claude-opus-4-8":
            params["thinking"] = {"type": "adaptive"}  # the only one that must be told to think
        if call.turn_effort is not None:
            # Given after the cached part, so that it stays as it is.
            messages.append(
                {
                    "role": "system",
                    "content": [],
                    "output_config": {"effort": call.turn_effort},
                }
            )
            params["betas"] = [TURN_EFFORT_BETA]
        return params

    async def _later(self, call: Call, work: Overnight) -> Reply:
        """The same request, done when Claude has room, at half the price."""
        params = self._params(call)
        betas = params.pop("betas", [])
        mark = hashlib.sha256(json.dumps(params, sort_keys=True).encode()).hexdigest()[:40]
        client: anthropic.AsyncAnthropic = call.payer.client
        batches = client.beta.messages.batches
        batch_id = work.sent(mark)
        picked_up = batch_id is not None
        if batch_id is None:
            try:
                sent = await batches.create(
                    requests=[{"custom_id": mark, "params": params}],  # type: ignore[typeddict-item]
                    betas=betas,
                )
            except anthropic.APIError as error:
                raise _explained(error) from error
            batch_id = sent.id
            work.keep(mark, batch_id)
        started = time.monotonic()
        while True:
            try:
                if (await batches.retrieve(batch_id)).processing_status == "ended":
                    results = [r.result async for r in await batches.results(batch_id)]
                    break
            except (anthropic.APIConnectionError, anthropic.InternalServerError):
                pass  # the night is long: look again later
            except anthropic.APIError as error:
                work.forget(mark)
                if picked_up and isinstance(error, anthropic.NotFoundError):
                    # Sent before the app was closed, with the key of another account.
                    return await self._later(call, work)
                raise _explained(error) from error
            if time.monotonic() - started > GIVE_UP_AFTER:
                raise AIProviderError("Claude did not get to this within a day; try again")
            await asyncio.sleep(work.every)
        result = results[0] if results else None
        if result is None or result.type != "succeeded":
            work.forget(mark)
            why = result.type if result is not None else "no result"
            raise AIProviderError(f"Claude could not do this overnight ({why}); try again")
        reply = _read(result.message, batch=True)
        if reply.stop is Stop.WRONG_SHAPE:
            work.forget(mark)
        return reply


def _explained(error: anthropic.APIError) -> AIProviderError:
    """What went wrong, in words the reader can act on."""
    if _at_spending_limit(error):
        return KeyCannotPayError(
            "the Claude account for this API key has reached its spending limit; raise it at "
            "platform.claude.com"
        )
    if isinstance(error, anthropic.RateLimitError):
        return AIProviderError("Claude is rate limited; try again in a moment")
    if isinstance(error, anthropic.AuthenticationError | anthropic.PermissionDeniedError):
        return KeyRefusedError(
            "Claude did not accept the API key; check it under AI model in Settings, or "
            f"ANTHROPIC_API_KEY in {SETTINGS_FILE}"
        )
    if isinstance(error, anthropic.APIStatusError):
        if error.status_code == 402 or "credit balance" in str(error).lower():
            return KeyCannotPayError(
                "the Claude account for this API key is out of credit; add some at "
                "platform.claude.com"
            )
        return AIProviderError(f"Claude request failed ({error.status_code})")
    if isinstance(error, anthropic.APIConnectionError):
        return AIProviderError("could not reach Claude")
    return AIProviderError("Claude request failed")


def _at_spending_limit(error: anthropic.APIError) -> bool:
    """A limit of Claude's comes as a rate limit with a code of its own, and one that the account's
    owner set as a bad request that only its message tells apart."""
    if isinstance(error, anthropic.BadRequestError):
        return "api usage limits" in str(error).lower()
    return isinstance(error, anthropic.RateLimitError) and "enforced_spend_limit" in str(error.body)


def _reason(declined: BetaMessage) -> str | None:
    details = declined.stop_details
    return details.category if details is not None and details.type == "refusal" else None


def _attempts(response: BetaMessage) -> list[tuple[str, Any]]:
    """The models the API itself asked for this reply, when it was more than one."""
    tried = [(getattr(a, "model", None), a) for a in response.usage.iterations or []]
    return [(model, attempt) for model, attempt in tried if model is not None]


def _stand_in(asked: str, response: BetaMessage) -> str | None:
    """The model that wrote the reply, when it is not the one asked. A model may answer under its
    name with a date after it."""
    uses = _uses(response)
    model = uses[-1][0] if uses else response.model
    return None if model == asked or model.startswith(f"{asked}-20") else model


def _read(response: BetaMessage, *, batch: bool = False) -> Reply:
    return Reply(
        _reply(_texts(response)),
        STOPS.get(response.stop_reason or "", Stop.DONE),
        _uses(response),
        batch,
    )


def _content(question: Question) -> str | list[dict[str, Any]]:
    if question.earlier:
        turns: list[dict[str, Any]] = [{"type": "text", "text": t} for t in question.earlier]
        turns[-1]["cache_control"] = {"type": "ephemeral", "ttl": "5m"}
        return [*turns, {"type": "text", "text": question.text}]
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
