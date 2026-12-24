"""Talks to a model the reader runs or pays for themselves.

Two kinds of server are understood. Ollama is spoken to in its own API, because its
OpenAI-compatible one has no way to set the context size and quietly cuts off a prompt that is
too long, which for a paper would mean answers about half of it. Everything else (LM Studio,
llama.cpp, vLLM and most hosted services) is spoken to in the OpenAI chat completions API.
"""

import asyncio
import base64
import ipaddress
import json
import re
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field, replace
from enum import StrEnum
from typing import Any
from urllib.parse import urlsplit, urlunsplit

import httpx

from app.ai.base import AIProviderError, AIRefusedError

# A model on a laptop can take minutes to read a paper before its first word.
TIMEOUT = httpx.Timeout(900.0, connect=8.0)
PROBE_TIMEOUT = httpx.Timeout(20.0, connect=8.0)

MIN_CONTEXT = 4_096
MAX_CONTEXT = 200_000
# What Ollama is asked for unless the reader chooses: most papers fit, and a small model still
# fits in the memory of an ordinary laptop.
OLLAMA_CONTEXT = 16_384
UNKNOWN_LOCAL_CONTEXT = 8_192
UNKNOWN_HOSTED_CONTEXT = 32_768

_TOO_LONG = re.compile(r"context (length|size|window)|exceed_context|too long", re.IGNORECASE)
LOOPBACK = {"localhost", "127.0.0.1", "::1", "0.0.0.0", "host.docker.internal"}


class ServerKind(StrEnum):
    OLLAMA = "ollama"
    OPENAI = "openai"


class Location(StrEnum):
    """Where the paper's text goes when this model answers."""

    COMPUTER = "computer"
    NETWORK = "network"
    INTERNET = "internet"


class PromptTooLongError(AIProviderError):
    """The request does not fit in the model's context."""


@dataclass(frozen=True)
class ModelServer:
    """A server that answered, and what it says about the chosen model."""

    kind: ServerKind
    address: str
    model: str
    context_tokens: int
    location: Location
    # None when the server does not say.
    vision: bool | None = None
    thinking: bool = False
    models: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class Prompt:
    system: str
    user: str
    schema: dict[str, Any]
    max_tokens: int
    image_png: bytes | None = None


@dataclass(frozen=True)
class Reply:
    text: str
    # The model ran out of room before it finished.
    cut_off: bool = False


def normalize_address(address: str) -> str:
    """The address as typed or pasted, made into a base URL. Raises ValueError."""
    text = address.strip().rstrip("/")
    if "://" not in text:
        text = f"http://{text}"
    parts = urlsplit(text)
    host = parts.hostname
    _ = parts.port  # raises ValueError for a port that is not a number
    if parts.scheme not in ("http", "https") or not host or re.search(r"\s", text):
        raise ValueError("enter the model's web address, such as http://localhost:11434")
    if parts.username or parts.password:
        raise ValueError("put the key in its own field, not in the address")
    path = re.sub(r"/(chat/completions|models|api/(chat|tags|generate))$", "", parts.path)
    return urlunsplit((parts.scheme, parts.netloc, path.rstrip("/"), "", ""))


def origin(address: str) -> str:
    parts = urlsplit(address)
    return f"{parts.scheme}://{parts.netloc}".lower()


def locate(address: str) -> Location:
    host = (urlsplit(address).hostname or "").lower()
    if host in LOOPBACK or host.endswith(".localhost"):
        return Location.COMPUTER
    try:
        found = ipaddress.ip_address(host)
    except ValueError:
        local = "." not in host or host.endswith((".local", ".internal", ".lan"))
        return Location.NETWORK if local else Location.INTERNET
    if found.is_loopback:
        return Location.COMPUTER
    return Location.NETWORK if found.is_private else Location.INTERNET


class ModelClient:
    def __init__(
        self,
        http: httpx.AsyncClient,
        *,
        api_key: str | None = None,
        localhost_alias: str | None = None,
    ) -> None:
        self._http = http
        self._headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
        # Inside Docker "localhost" is the container, so the reader's own computer has another name.
        self._alias = localhost_alias
        # What this server turned out not to accept, learned from its first refusal.
        self._no_schema = False
        self._completion_tokens = False
        self._no_effort = False
        # A model on the reader's computer takes one request at a time. They wait here, rather than
        # at the server, so that waiting does not count towards the time limit.
        self._turn = asyncio.Lock()

    def _url(self, address: str, path: str) -> str:
        parts = urlsplit(address)
        if self._alias and (parts.hostname or "") in LOOPBACK:
            port = f":{parts.port}" if parts.port else ""
            parts = parts._replace(netloc=f"{self._alias}{port}")
        return urlunsplit(parts._replace(path=parts.path + path))

    # Finding out what is there ----------------------------------------------------------------

    async def connect(
        self, address: str, model: str | None, context_tokens: int | None
    ) -> ModelServer:
        """Ask the server what it is and what it has. With no ``model``, the first it lists."""
        address = normalize_address(address)
        root = address.removesuffix("/v1")
        if not urlsplit(root).path and await self._is_ollama(root):
            return await self._connect_ollama(root, model, context_tokens)
        base = address if urlsplit(address).path else f"{address}/v1"
        return await self._connect_openai(base, root, model, context_tokens)

    async def _get(self, address: str, path: str) -> httpx.Response:
        try:
            return await self._http.get(
                self._url(address, path), headers=self._headers, timeout=PROBE_TIMEOUT
            )
        except (httpx.HTTPError, httpx.InvalidURL) as error:
            raise _unreachable(address) from error

    async def _is_ollama(self, root: str) -> bool:
        response = await self._get(root, "/api/version")
        found = _json(response)
        return response.is_success and isinstance(found, dict) and "version" in found

    async def _connect_ollama(
        self, root: str, model: str | None, context_tokens: int | None
    ) -> ModelServer:
        listed = _json(await self._get(root, "/api/tags"))
        entries = listed.get("models") if isinstance(listed, dict) else None
        models = [str(m["name"]) for m in entries or [] if isinstance(m, dict) and m.get("name")]
        chosen = model or next((m for m in models if "embed" not in m), None)
        if chosen is None:
            raise AIProviderError(
                "Ollama is running but has no models yet. Download one first, for example with "
                "`ollama pull qwen3:4b`"
            )
        try:
            response = await self._http.post(
                self._url(root, "/api/show"),
                json={"model": chosen},
                headers=self._headers,
                timeout=PROBE_TIMEOUT,
            )
        except httpx.HTTPError as error:
            raise _unreachable(root) from error
        if response.status_code == 404:
            raise AIProviderError(
                f"Ollama does not have {chosen}. Run `ollama pull {chosen}` first"
            )
        shown = _json(response)
        if not response.is_success or not isinstance(shown, dict):
            raise _failed(response.status_code, response.text)
        info = shown.get("model_info") or {}
        largest = next(
            (v for k, v in info.items() if k.endswith(".context_length") and isinstance(v, int)),
            None,
        )
        able = shown.get("capabilities")
        if isinstance(able, list) and able and "completion" not in able:
            raise AIProviderError(f"{chosen} can't write answers; choose a chat model")
        context = context_tokens or OLLAMA_CONTEXT
        return ModelServer(
            kind=ServerKind.OLLAMA,
            address=root,
            model=chosen,
            context_tokens=min(context, largest) if largest else context,
            # Ollama also passes requests on to models hosted elsewhere.
            location=Location.INTERNET if shown.get("remote_host") else locate(root),
            vision="vision" in able if isinstance(able, list) else None,
            thinking=isinstance(able, list) and "thinking" in able,
            models=models,
        )

    async def _connect_openai(
        self, base: str, root: str, model: str | None, context_tokens: int | None
    ) -> ModelServer:
        location = locate(base)
        entries: list[dict[str, Any]] = []
        if location is not Location.INTERNET and not urlsplit(root).path:
            # LM Studio's own list says how much context each model was loaded with.
            entries = _entries(await self._get(root, "/api/v0/models"))
        if not entries:
            response = await self._get(base, "/models")
            if response.status_code in (401, 403):
                raise _failed(response.status_code, response.text)
            entries = _entries(response)
            # Some services list nothing; that is fine as long as the reader names a model.
            if not entries and model is None:
                raise AIProviderError(
                    f"{base} did not list any models. Check the address, or type the model's name"
                )
        models = [str(e["id"]) for e in entries]
        chosen = model or next((m for m in models if "embed" not in m), models[0])
        entry = next((e for e in entries if e["id"] == chosen), {})
        hosted = location is Location.INTERNET
        found = _known_context(entry)
        context = (
            context_tokens or found or (UNKNOWN_HOSTED_CONTEXT if hosted else UNKNOWN_LOCAL_CONTEXT)
        )
        return ModelServer(
            kind=ServerKind.OPENAI,
            address=base,
            model=chosen,
            context_tokens=max(MIN_CONTEXT, min(context, MAX_CONTEXT)),
            location=location,
            vision=entry["type"] == "vlm" if entry.get("type") in ("vlm", "llm") else None,
            models=models,
        )

    # Asking -----------------------------------------------------------------------------------

    async def ask(
        self, server: ModelServer, prompt: Prompt, on_text: Callable[[str], None] | None = None
    ) -> Reply:
        """The model's reply. ``on_text`` hears everything written so far, as it grows."""
        if server.location is Location.COMPUTER:
            async with self._turn:
                return await self._ask(server, prompt, on_text)
        return await self._ask(server, prompt, on_text)

    async def _ask(
        self, server: ModelServer, prompt: Prompt, on_text: Callable[[str], None] | None
    ) -> Reply:
        if server.kind is ServerKind.OLLAMA:
            return await self._read(server, "/api/chat", _ollama_body(server, prompt), on_text)
        for _ in range(4):
            try:
                return await self._read(
                    server, "/chat/completions", self._openai_body(server, prompt), on_text
                )
            except _RefusedRequest as error:
                said = error.said.lower()
                if "max_completion_tokens" in said and not self._completion_tokens:
                    self._completion_tokens = True
                elif not self._no_schema and re.search(r"response_format|schema|grammar", said):
                    self._no_schema = True
                elif not self._no_effort and re.search(r"reasoning|effort", said):
                    self._no_effort = True
                else:
                    raise
        raise AIProviderError("the model's server did not accept the request")

    def _openai_body(self, server: ModelServer, prompt: Prompt) -> dict[str, Any]:
        text = prompt.user
        if self._no_schema:
            text += (
                "\n\nReply with one JSON object and nothing else, in the shape of this JSON "
                f"schema:\n{json.dumps(prompt.schema)}"
            )
        content: Any = text
        if prompt.image_png:
            data = base64.b64encode(prompt.image_png).decode("ascii")
            content = [
                {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{data}"}},
                {"type": "text", "text": text},
            ]
        limit = "max_completion_tokens" if self._completion_tokens else "max_tokens"
        body: dict[str, Any] = {
            "model": server.model,
            "messages": [
                {"role": "system", "content": prompt.system},
                {"role": "user", "content": content},
            ],
            "stream": True,
            limit: prompt.max_tokens,
        }
        if not self._no_schema:
            body["response_format"] = {
                "type": "json_schema",
                "json_schema": {"name": "reply", "strict": True, "schema": prompt.schema},
            }
        # Thinking first makes a model on the reader's own computer many times slower. A hosted
        # one is quick enough to be left to its own default.
        if server.location is not Location.INTERNET and not self._no_effort:
            body["reasoning_effort"] = "none"
        return body

    async def _read(
        self,
        server: ModelServer,
        path: str,
        body: dict[str, Any],
        on_text: Callable[[str], None] | None,
    ) -> Reply:
        reply = Reply("")
        try:
            async with self._http.stream(
                "POST",
                self._url(server.address, path),
                json=body,
                headers=self._headers,
                timeout=TIMEOUT,
            ) as response:
                if not response.is_success:
                    said = (await response.aread()).decode("utf-8", "replace")
                    raise _failed(response.status_code, said, server.model)
                async for event in _events(response):
                    if event.get("error"):
                        raise _failed(500, json.dumps(event), server.model)
                    more, cut_off = _piece(server.kind, event)
                    reply = replace(reply, text=reply.text + more, cut_off=reply.cut_off or cut_off)
                    if on_text is not None:
                        on_text(reply.text)
        except httpx.TimeoutException as error:
            raise AIProviderError(
                f"{server.model} took too long to answer; try a smaller model or context size"
            ) from error
        except httpx.HTTPError as error:
            raise _unreachable(server.address) from error
        return reply


class _RefusedRequest(AIProviderError):
    """The server did not like the request itself, and said why."""

    def __init__(self, message: str, said: str) -> None:
        super().__init__(message)
        self.said = said


def _ollama_body(server: ModelServer, prompt: Prompt) -> dict[str, Any]:
    question: dict[str, Any] = {"role": "user", "content": prompt.user}
    if prompt.image_png:
        question["images"] = [base64.b64encode(prompt.image_png).decode("ascii")]
    body: dict[str, Any] = {
        "model": server.model,
        "messages": [{"role": "system", "content": prompt.system}, question],
        "format": prompt.schema,
        "stream": True,
        # Fail rather than quietly answer from part of the paper.
        "truncate": False,
        # Low temperature: quotes have to be copied exactly.
        "options": {
            "num_ctx": server.context_tokens,
            "num_predict": prompt.max_tokens,
            "temperature": 0.2,
        },
    }
    if server.thinking:
        body["think"] = False
    return body


async def _events(response: httpx.Response) -> AsyncIterator[dict[str, Any]]:
    """The JSON objects of a reply, sent as lines (Ollama) or as server-sent events."""
    async for line in response.aiter_lines():
        text = line.removeprefix("data:").strip()
        if not text.startswith("{"):
            continue  # blank lines, comments, "[DONE]"
        try:
            event = json.loads(text)
        except json.JSONDecodeError:
            continue
        if isinstance(event, dict):
            yield event


def _piece(kind: ServerKind, event: dict[str, Any]) -> tuple[str, bool]:
    if kind is ServerKind.OLLAMA:
        text = (event.get("message") or {}).get("content") or ""
        return text, event.get("done_reason") == "length"
    choice = next(iter(event.get("choices") or []), None) or {}
    # A server that ignores "stream" answers with the whole message at once.
    delta = choice.get("delta") or choice.get("message") or {}
    if delta.get("refusal") or choice.get("finish_reason") == "content_filter":
        raise AIRefusedError("the model declined to answer this request")
    return delta.get("content") or "", choice.get("finish_reason") == "length"


def _json(response: httpx.Response) -> Any:
    try:
        return response.json()
    except ValueError:
        return None


def _entries(response: httpx.Response) -> list[dict[str, Any]]:
    found = _json(response) if response.is_success else None
    listed = found.get("data") if isinstance(found, dict) else None
    if not isinstance(listed, list):
        return []
    return [e for e in listed if isinstance(e, dict) and e.get("id")]


def _known_context(entry: dict[str, Any]) -> int | None:
    if "max_context_length" in entry:
        # LM Studio: a model that is not loaded yet gets LM Studio's own default, not its largest.
        loaded = entry.get("loaded_context_length")
        return loaded if isinstance(loaded, int) else MIN_CONTEXT
    meta = entry.get("meta") if isinstance(entry.get("meta"), dict) else {}
    for value in (
        entry.get("max_model_len"),  # vLLM
        entry.get("context_length"),  # OpenRouter and others
        entry.get("context_window"),
        (meta or {}).get("n_ctx"),  # llama.cpp
    ):
        if isinstance(value, int) and value > 0:
            return value
    return None


def _unreachable(address: str) -> AIProviderError:
    return AIProviderError(
        f"could not reach a model at {address}. Check that it is running and that the address is "
        "right"
    )


def _failed(code: int, body: str, model: str = "") -> AIProviderError:
    said = _message(body)
    if re.search(
        r"context (length|size|window)|exceed_context|too long|maximum context", said, re.I
    ):
        return PromptTooLongError("this is too long for the model's context size")
    if code in (401, 403):
        return AIProviderError("the model's server did not accept the key")
    if code == 429:
        return AIProviderError("the model's server is rate limited; try again in a moment")
    detail = f": {said}" if said else ""
    if code in (400, 422, 501):
        return _RefusedRequest(f"the model's server refused the request{detail}", said)
    if code == 404 and model:
        return AIProviderError(f"the model's server does not have {model}{detail}")
    return AIProviderError(f"the model's server failed ({code}){detail}")


def _message(body: str) -> str:
    try:
        found = json.loads(body)
    except ValueError:
        return " ".join(re.sub(r"<[^>]+>", " ", body).split())[:300]
    while isinstance(found, dict):
        found = found.get("error") or found.get("message") or found.get("detail") or ""
    return " ".join(str(found).split())[:300]
