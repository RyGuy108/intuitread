"""Answers from ChatGPT: OpenAI's models, through its Responses API."""

import base64
from collections.abc import Awaitable, Callable, Container
from typing import Any

import openai

from app.ai.base import (
    AIProviderError,
    AIRefusedError,
    AnswerWatcher,
    Kept,
    UseLimiter,
    UseRecorder,
)
from app.ai.chatgpt_plan import plan_problem
from app.ai.hosted_explainer import (
    Block,
    Call,
    HostedExplainer,
    Keep,
    Models,
    MoreKeys,
    Reply,
    Stop,
)
from app.ai.keys import KeyCannotPayError, KeyRefusedError, Keys, Payer
from app.ai.pricing import Tokens
from app.ai.savings import Saving
from app.core.config import SETTINGS_FILE

# Each use of a cached paper keeps it for this long again.
CACHE_SECONDS = 1800.0
# Sent before the model has read the prompt.
NOT_YET_READING = {"response.created", "response.queued", "response.in_progress"}
# https://developers.openai.com/api/docs/guides/error-codes
NO_CREDIT = {"insufficient_quota", "credit_balance_exhausted"}
AT_LIMIT = {
    "organization_spend_limit_exceeded",
    "organization_usage_limit_exceeded",
    "project_spend_limit_exceeded",
    "api_key_spend_limit_exceeded",
}
DECLINED = {"bio_policy", "misalignment_policy_violation", "invalid_prompt"}


class OpenAIExplainer(HostedExplainer):
    name = "openai"
    label = "ChatGPT"
    _least_tokens = 16

    def __init__(
        self,
        client: openai.AsyncOpenAI | Keys,
        models: Models,
        *,
        effort: str,
        max_tokens: int,
        record: UseRecorder | None = None,
        allow: UseLimiter | None = None,
        more_keys: MoreKeys | None = None,
        savings: Container[Saving] = (),
    ) -> None:
        super().__init__(
            models,
            effort=effort,
            max_tokens=max_tokens,
            long_term=CACHE_SECONDS,
            short_term=CACHE_SECONDS,
            keys=client if isinstance(client, Keys) else Keys([Payer(None, "", client)]),
            record=record,
            allow=allow,
            more_keys=more_keys,
            savings=savings,
        )

    def _body(self, call: Call) -> dict[str, Any]:
        return {
            "model": call.model,
            # The instructions go first in the input, not in ``instructions``, which newer models
            # read after the input: the paper could then not be cached.
            "input": [
                {"role": "developer", "content": [_block(block) for block in call.system]},
                {"role": "user", "content": _content(call)},
            ],
            "text": {
                "format": {
                    "type": "json_schema",
                    "name": "reply",
                    "strict": True,
                    "schema": call.schema,
                }
            },
            "reasoning": {"effort": call.effort},
            "max_output_tokens": call.max_tokens,
            # Cache only what is marked: writing to the cache costs extra.
            "prompt_cache_options": {"mode": "explicit", "ttl": "30m"},
            # Keep no copy of the paper and the conversation at OpenAI for later retrieval.
            "store": False,
        }

    def _problem(self, error: openai.OpenAIError) -> AIProviderError:
        return explained(error)

    def _failure(self, code: str | None) -> AIProviderError:
        """An answer that broke off with an error."""
        if code in DECLINED:
            return AIRefusedError("ChatGPT declined to answer this request")
        if (cannot_pay := _cannot_pay(code)) is not None:
            return cannot_pay
        if code == "rate_limit_exceeded":
            return AIProviderError("ChatGPT is rate limited; try again in a moment")
        return AIProviderError(f"ChatGPT request failed ({code or 'no reason given'})")

    async def _request(
        self,
        call: Call,
        on_start: Callable[[], None] | None,
        on_text: AnswerWatcher | None,
    ) -> Reply:
        written, shown = "", ""
        response: Any = None
        client: openai.AsyncOpenAI = call.payer.client
        try:
            stream: Any = await client.responses.create(stream=True, **self._body(call))
            async with stream:
                async for event in stream:
                    if on_start is not None and event.type not in NOT_YET_READING:
                        on_start()  # on every event; only the first one matters
                    if event.type == "response.output_text.delta":
                        written += event.delta
                        if on_text is not None:
                            answer = call.read(written)
                            if answer and answer != shown:
                                shown = answer
                                on_text(answer)
                    elif event.type in (
                        "response.completed",
                        "response.incomplete",
                        "response.failed",
                    ):
                        response = event.response
        except openai.OpenAIError as error:
            raise self._problem(error) from error
        if response is None:
            raise AIProviderError("ChatGPT stopped before it finished; try again")
        if response.status == "failed":
            raise self._failure(response.error.code if response.error else None)
        uses = [(_model(call.model, response.model), _tokens(response.usage))]
        return Reply(_text(response), _stop(response), uses if response.usage else [])


class ChatGPTPlanExplainer(OpenAIExplainer):
    """The same models, paid for by the reader's own ChatGPT plan (see chatgpt_plan)."""

    name = "chatgpt"
    on_plan = True

    def _body(self, call: Call) -> dict[str, Any]:
        body = super()._body(call)
        # A plan's requests can't set these.
        del body["max_output_tokens"], body["prompt_cache_options"]
        for message in body["input"]:
            for part in message["content"]:
                part.pop("prompt_cache_breakpoint", None)
        return body

    async def keep_ready(self, saved_as: str, load: Callable[[], Awaitable[Kept]]) -> None:
        """Nothing: it would use up the plan in the background, with no cache to keep."""

    def _problem(self, error: openai.OpenAIError) -> AIProviderError:
        code = getattr(error, "code", None)
        if isinstance(error, openai.APIStatusError) and not isinstance(error, openai.NotFoundError):
            return AIProviderError(plan_problem(code, error.status_code))
        # An error sent in the middle of an answer has a code and no status.
        if code and not isinstance(error, openai.APIStatusError):
            return self._failure(code)
        if isinstance(error, openai.NotFoundError):
            return AIProviderError(
                "your ChatGPT plan can't use the chosen model; choose another under AI model"
            )
        return explained(error)

    def _failure(self, code: str | None) -> AIProviderError:
        if code is not None and code.startswith("subscription_sharing_"):
            return AIProviderError(plan_problem(code))
        return super()._failure(code)


def _cannot_pay(code: str | None) -> KeyCannotPayError | None:
    if code in NO_CREDIT:
        return KeyCannotPayError(
            "the OpenAI account for this API key has no credit; add some at platform.openai.com. "
            "A ChatGPT subscription does not include API credit"
        )
    if code in AT_LIMIT:
        return KeyCannotPayError(
            "the OpenAI account for this API key has reached its spending limit; raise it at "
            "platform.openai.com"
        )
    return None


def explained(error: openai.OpenAIError) -> AIProviderError:
    """What went wrong, in words the reader can act on."""
    if (cannot_pay := _cannot_pay(getattr(error, "code", None))) is not None:
        return cannot_pay
    if isinstance(error, openai.RateLimitError):
        return AIProviderError("ChatGPT is rate limited; try again in a moment")
    if isinstance(error, openai.AuthenticationError | openai.PermissionDeniedError):
        return KeyRefusedError(
            "OpenAI did not accept the API key; check it under AI model in the library, or "
            f"OPENAI_API_KEY in {SETTINGS_FILE}"
        )
    if isinstance(error, openai.NotFoundError):
        return AIProviderError(
            "this OpenAI key can't use the chosen model; choose another under AI model"
        )
    if isinstance(error, openai.APIStatusError):
        return AIProviderError(f"ChatGPT request failed ({error.status_code})")
    if isinstance(error, openai.APIConnectionError):
        return AIProviderError("could not reach ChatGPT")
    return AIProviderError("ChatGPT request failed")


def _block(block: Block) -> dict[str, Any]:
    text: dict[str, Any] = {"type": "input_text", "text": block.text}
    if block.keep is not None:
        text["prompt_cache_breakpoint"] = {"mode": "explicit"}
    return text


def _content(call: Call) -> list[dict[str, Any]]:
    earlier = call.question.earlier
    content = [
        _block(Block(turn, Keep.SHORT if n == len(earlier) else None))
        for n, turn in enumerate(earlier, 1)
    ]
    content.append({"type": "input_text", "text": call.question.text})
    if call.question.image_png is not None:
        data = base64.b64encode(call.question.image_png).decode("ascii")
        url = f"data:image/png;base64,{data}"
        content.insert(0, {"type": "input_image", "image_url": url, "detail": "high"})
    return content


def _parts(response: Any) -> list[Any]:
    return [part for item in response.output if item.type == "message" for part in item.content]


def _text(response: Any) -> str:
    return "".join(part.text for part in _parts(response) if part.type == "output_text")


def _stop(response: Any) -> Stop:
    if any(part.type == "refusal" for part in _parts(response)):
        return Stop.REFUSED
    if response.status != "incomplete":
        return Stop.DONE
    reason = response.incomplete_details.reason if response.incomplete_details else None
    return Stop.REFUSED if reason == "content_filter" else Stop.CUT_OFF


def _model(asked: str, answered: str) -> str:
    """The model to price. A reply can name a dated release of the model that was asked for."""
    return asked if answered.startswith(asked) else answered


def _tokens(usage: Any) -> Tokens:
    if usage is None:
        return Tokens()
    details = usage.input_tokens_details
    read = (details.cached_tokens if details else 0) or 0
    written = (getattr(details, "cache_write_tokens", 0) if details else 0) or 0
    return Tokens(
        # OpenAI counts cached tokens in the input; here each kind is counted once.
        input=max(usage.input_tokens - read - written, 0),
        cache_write_5m=written,
        cache_read=read,
        output=usage.output_tokens,
    )
