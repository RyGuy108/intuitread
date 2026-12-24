"""The reader's own model: connecting to it, fitting papers into it, reading its replies."""

import asyncio
import json
import stat
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.ai.anthropic_explainer import OUTPUT_SCHEMA
from app.ai.base import (
    AIProviderError,
    ChatRequest,
    CiteRequest,
    DigestRequest,
    DigestStage,
    ExplainRequest,
    Level,
    LibraryChatRequest,
    LibraryContext,
    LibraryPaper,
    ListChatRequest,
    ListContext,
    ListedPaper,
    MapCandidate,
    PaperContext,
    ReadingMapRequest,
    ScreenRequest,
    Target,
)
from app.ai.custom_explainer import (
    CustomExplainer,
    Focus,
    choose_pages,
    conform,
    parse_reply,
)
from app.ai.model_choice import ModelChoice
from app.ai.model_server import (
    Location,
    ModelClient,
    ModelServer,
    ServerKind,
    locate,
    normalize_address,
)

LONG = PaperContext(
    "p1",
    "A Long Paper",
    ["Ada"],
    [(n, f"Page {n} says things. " + "word " * 900) for n in range(1, 13)],
)


class FakeServer:
    """A model server. ``answer`` turns a request's body into the model's reply."""

    def __init__(self, kind: str, answer: Callable[[dict[str, Any]], str] | None = None) -> None:
        self.kind = kind
        self.answer = answer or (lambda _: json.dumps({"answer": "Yes.", "quotes": []}))
        self.requests: list[httpx.Request] = []
        self.bodies: list[dict[str, Any]] = []
        # Refusals to give first, as (status, message).
        self.refusals: list[tuple[int, str]] = []
        self.show: dict[str, Any] = {
            "capabilities": ["completion", "thinking"],
            "model_info": {"qwen3.context_length": 40_960},
        }
        self.listed: list[dict[str, Any]] = [{"id": "local-model"}]
        self.finish = "stop"

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path
        if path in ("/api/chat", "/v1/chat/completions"):
            return self._chat(json.loads(request.content))
        if self.kind == "ollama":
            if path == "/api/version":
                return httpx.Response(200, json={"version": "0.40.0"})
            if path == "/api/tags":
                return httpx.Response(200, json={"models": [{"name": "qwen3:4b"}]})
            if path == "/api/show":
                known = json.loads(request.content)["model"] == "qwen3:4b"
                return httpx.Response(200 if known else 404, json=self.show)
        elif path == "/v1/models":
            return httpx.Response(200, json={"data": self.listed})
        return httpx.Response(404, json={"error": "not found"})

    def _chat(self, body: dict[str, Any]) -> httpx.Response:
        self.bodies.append(body)
        if self.refusals:
            status, message = self.refusals.pop(0)
            return httpx.Response(status, json={"error": {"message": message}})
        text = self.answer(body)
        pieces = [text[i : i + 7] for i in range(0, len(text), 7)]
        if self.kind == "ollama":
            lines = [json.dumps({"message": {"content": p}, "done": False}) for p in pieces]
            lines.append(json.dumps({"message": {"content": ""}, "done_reason": self.finish}))
            return httpx.Response(200, text="\n".join(lines))
        events = [json.dumps({"choices": [{"delta": {"content": p}}]}) for p in pieces]
        events.append(json.dumps({"choices": [{"delta": {}, "finish_reason": self.finish}]}))
        return httpx.Response(200, text="".join(f"data: {e}\n\n" for e in [*events, "[DONE]"]))


def explainer(server: FakeServer, context_tokens: int = 8_192, **known: Any) -> CustomExplainer:
    http = httpx.AsyncClient(transport=httpx.MockTransport(server))
    ollama = server.kind == "ollama"
    found = ModelServer(
        ServerKind(server.kind),
        "http://localhost:11434" if ollama else "http://localhost:1234/v1",
        "m",
        context_tokens,
        Location.COMPUTER,
        **known,
    )
    return CustomExplainer(ModelClient(http), found)


def connect(server: FakeServer, address: str, model: str | None = None, **more: Any) -> ModelServer:
    http = httpx.AsyncClient(transport=httpx.MockTransport(server))
    client = ModelClient(http, api_key=more.get("key"), localhost_alias=more.get("alias"))
    return asyncio.run(client.connect(address, model, more.get("context")))


# Connecting ------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("typed", "address"),
    [
        ("localhost:11434", "http://localhost:11434"),
        (" http://localhost:1234/v1/ ", "http://localhost:1234/v1"),
        ("https://api.example.com/v1/chat/completions", "https://api.example.com/v1"),
        ("http://localhost:11434/api/chat", "http://localhost:11434"),
    ],
)
def test_addresses_are_taken_as_people_paste_them(typed: str, address: str) -> None:
    assert normalize_address(typed) == address


@pytest.mark.parametrize("typed", ["", "file:///etc/passwd", "http://a b", "https://me:pw@x.com"])
def test_bad_addresses_are_refused(typed: str) -> None:
    with pytest.raises(ValueError):
        normalize_address(typed)


@pytest.mark.parametrize(
    ("address", "location"),
    [
        ("http://localhost:11434", Location.COMPUTER),
        ("http://127.0.0.1:1", Location.COMPUTER),
        ("http://192.168.1.20:11434", Location.NETWORK),
        ("http://lab-server:8000", Location.NETWORK),
        ("https://api.example.com/v1", Location.INTERNET),
        ("http://8.8.8.8", Location.INTERNET),
    ],
)
def test_says_where_paper_text_goes(address: str, location: Location) -> None:
    assert locate(address) is location


def test_ollama_is_recognised_and_asked_about_the_model() -> None:
    found = connect(FakeServer("ollama"), "localhost:11434/v1")
    assert (found.kind, found.model, found.models) == (ServerKind.OLLAMA, "qwen3:4b", ["qwen3:4b"])
    assert found.context_tokens == 16_384 and found.vision is False and found.thinking
    assert (
        connect(FakeServer("ollama"), "localhost:11434", context=100_000).context_tokens == 40_960
    )


def test_an_ollama_model_hosted_elsewhere_is_not_called_local() -> None:
    server = FakeServer("ollama")
    server.show["remote_host"] = "https://ollama.com:443"
    assert connect(server, "localhost:11434").location is Location.INTERNET


def test_a_missing_ollama_model_says_how_to_get_it() -> None:
    with pytest.raises(AIProviderError, match="ollama pull llama9"):
        connect(FakeServer("ollama"), "localhost:11434", "llama9")


def test_openai_compatible_servers_say_how_much_they_hold() -> None:
    server = FakeServer("openai")
    server.listed = [{"id": "embedder-embed"}, {"id": "big", "max_model_len": 32_000}]
    found = connect(server, "localhost:8000", key="k")
    assert (found.kind, found.model, found.context_tokens) == (ServerKind.OPENAI, "big", 32_000)
    assert found.address == "http://localhost:8000/v1"
    assert server.requests[-1].headers["authorization"] == "Bearer k"


def test_localhost_is_the_readers_computer_inside_docker() -> None:
    server = FakeServer("ollama")
    found = connect(server, "http://localhost:11434", alias="host.docker.internal")
    assert {r.url.host for r in server.requests} == {"host.docker.internal"}
    assert found.address == "http://localhost:11434" and found.location is Location.COMPUTER


def test_an_unreachable_model_is_named() -> None:
    def down(_: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    client = ModelClient(httpx.AsyncClient(transport=httpx.MockTransport(down)))
    with pytest.raises(AIProviderError, match="could not reach a model at http://localhost:1"):
        asyncio.run(client.connect("localhost:1", None, None))


# Asking ----------------------------------------------------------------------------------------


@pytest.mark.parametrize("kind", ["ollama", "openai"])
def test_an_answer_is_streamed_and_read(kind: str) -> None:
    server = FakeServer(kind, lambda _: json.dumps({"answer": "It halves cost.", "quotes": ["Q."]}))
    seen: list[str] = []
    draft = asyncio.run(
        explainer(server).chat(LONG, ChatRequest("Why?", Level.GRAD, on_text=seen.append))
    )
    assert draft.answer == "It halves cost." and draft.quotes == ["Q."]
    assert seen[-1] == draft.answer and len(seen) > 1
    assert all(draft.answer.startswith(text) for text in seen)


def test_ollama_gets_its_context_size_and_never_cuts_the_paper_quietly() -> None:
    server = FakeServer("ollama")
    asyncio.run(explainer(server, thinking=True).chat(LONG, ChatRequest("Why?", Level.GRAD)))
    body = server.bodies[0]
    assert body["options"]["num_ctx"] == 8_192 and body["truncate"] is False
    assert body["think"] is False
    # Only the fields this feature uses, so a small model is not led astray.
    assert list(body["format"]["properties"]) == ["answer", "quotes"]


def test_a_server_without_json_schemas_is_told_the_format_in_words() -> None:
    server = FakeServer("openai", lambda _: '```json\n{"answer": "Yes."}\n```')
    server.refusals = [(400, "response_format is not supported")]
    model = explainer(server)
    for _ in range(2):
        assert asyncio.run(model.chat(LONG, ChatRequest("q", Level.GRAD))).answer == "Yes."
    first, second, third = server.bodies
    assert "response_format" in first
    assert "response_format" not in second and "JSON schema" in second["messages"][1]["content"]
    assert "response_format" not in third  # learned, not asked again


def test_newer_hosted_models_take_the_other_length_limit() -> None:
    server = FakeServer("openai")
    server.refusals = [(400, "Unsupported 'max_tokens'. Use 'max_completion_tokens' instead.")]
    asyncio.run(explainer(server).chat(LONG, ChatRequest("q", Level.GRAD)))
    assert "max_completion_tokens" in server.bodies[1] and "max_tokens" not in server.bodies[1]


def test_a_local_model_answers_without_thinking_first_where_the_server_allows_it() -> None:
    server = FakeServer("openai")
    server.refusals = [(400, "reasoning_effort: 'none' is not supported")]
    model = explainer(server)
    for _ in range(2):
        asyncio.run(model.chat(LONG, ChatRequest("q", Level.GRAD)))
    assert [b.get("reasoning_effort") for b in server.bodies] == ["none", None, None]


def test_a_prompt_that_turns_out_too_long_is_tried_again_smaller() -> None:
    server = FakeServer("ollama")
    server.refusals = [(400, "the input length exceeds the context length")]
    asyncio.run(explainer(server).chat(LONG, ChatRequest("q", Level.GRAD)))
    sizes = [len(b["messages"][0]["content"]) for b in server.bodies]
    assert sizes[1] < sizes[0]
    server.refusals = [(400, "exceeds the context length")] * 4
    with pytest.raises(AIProviderError, match="Raise the context size"):
        asyncio.run(explainer(server).chat(LONG, ChatRequest("q", Level.GRAD)))


@pytest.mark.parametrize(
    ("status", "message", "expected"),
    [
        (401, "bad key", "did not accept the key"),
        (404, "model gone", "does not have m"),
        (500, "out of memory", "out of memory"),
    ],
)
def test_failures_say_what_the_server_said(status: int, message: str, expected: str) -> None:
    server = FakeServer("openai")
    server.refusals = [(status, message)]
    with pytest.raises(AIProviderError, match=expected):
        asyncio.run(explainer(server).chat(LONG, ChatRequest("q", Level.GRAD)))


def test_an_image_goes_only_to_a_model_that_can_see() -> None:
    request = ExplainRequest(Target.SNIP, Level.GRAD, page_number=2, image_png=b"\x89PNG")
    server = FakeServer("ollama")
    with pytest.raises(AIProviderError, match="can't read images"):
        asyncio.run(explainer(server, vision=False).explain(LONG, request))
    assert not server.bodies
    asyncio.run(explainer(server, vision=True).explain(LONG, request))
    assert server.bodies[0]["messages"][1]["images"] == ["iVBORw=="]


def test_notes_that_run_out_of_room_are_kept_but_an_answer_is_not() -> None:
    server = FakeServer("ollama", lambda _: '{"answer": "## Overview\\nHalf the no')
    server.finish = "length"
    model = explainer(server)
    notes = asyncio.run(model.digest(LONG, DigestRequest(DigestStage.MAP)))
    assert notes == "## Overview\nHalf the no"
    with pytest.raises(AIProviderError, match="ran out of room"):
        asyncio.run(model.chat(LONG, ChatRequest("q", Level.GRAD)))


# Fitting ---------------------------------------------------------------------------------------


def test_a_long_paper_is_cut_to_the_pages_that_matter_and_says_so() -> None:
    pages = [*LONG.pages[:8], (9, "Dropout was set to 0.1. " + "word " * 900), *LONG.pages[9:]]
    paper = PaperContext("p1", "T", [], pages)
    server = FakeServer("ollama")
    model = explainer(server)
    asyncio.run(model.chat(paper, ChatRequest("What dropout was used?", Level.GRAD)))
    system = server.bodies[0]["messages"][0]["content"]
    assert "Dropout was set to 0.1" in system and "[Page 1]" in system
    assert "The paper has 12 pages. Only these fit above" in system
    assert model.pages_read(paper) < 12
    assert explainer(server, 65_536).pages_read(paper) == 12


def test_the_page_in_question_comes_first() -> None:
    assert [n for n, _ in choose_pages(LONG.pages, 5_000)] == [1]
    assert [n for n, _ in choose_pages(LONG.pages, 5_000, Focus(7))] == [7]


def test_find_reads_every_page_of_a_long_paper() -> None:
    def quote_first_page(body: dict[str, Any]) -> str:
        first = body["messages"][0]["content"].split("<paper>\n[Page ")[1].split("]")[0]
        return json.dumps({"quotes": [f"Page {first} says things."]})

    server = FakeServer("ollama", quote_first_page)
    draft = asyncio.run(explainer(server).cite(LONG, CiteRequest("things?")))
    read = "".join(b["messages"][0]["content"] for b in server.bodies)
    assert all(f"[Page {n}]\n" in read for n in range(1, 13))
    assert len(draft.quotes) == len(server.bodies) > 1


def test_too_much_attached_is_refused_rather_than_answered_without_the_paper() -> None:
    request = ChatRequest("q", Level.GRAD, attachments=[("a.pdf", "x" * 40_000)])
    with pytest.raises(AIProviderError, match="too long for your model"):
        asyncio.run(explainer(FakeServer("ollama")).chat(LONG, request))


def test_long_lists_are_shortened_to_fit() -> None:
    server = FakeServer("ollama", lambda _: json.dumps({"answer": "A", "papers": []}))
    model = explainer(server)
    text = "abstract " * 200
    library = LibraryContext([LibraryPaper(str(n), f"T{n}", [], 2020, text) for n in range(80)])
    asyncio.run(model.library_chat(library, LibraryChatRequest("q", Level.GRAD)))
    listed = ListContext(
        "map", "x", [ListedPaper(str(n), f"T{n}", [], 1, text=text) for n in range(60)]
    )
    asyncio.run(model.list_chat(listed, ListChatRequest("q", Level.GRAD)))
    candidates = [MapCandidate(f"T{n}", [], 2020, text) for n in range(60)]
    asyncio.run(model.reading_map(ReadingMapRequest("t", candidates, 5, Level.GRAD)))
    for body in server.bodies:
        assert sum(len(m["content"]) for m in body["messages"]) < 8_192 * 4
        assert "T59" in "".join(m["content"] for m in body["messages"])


def test_papers_are_rated_a_few_at_a_time_and_keep_their_numbers() -> None:
    def rate(body: dict[str, Any]) -> str:
        shown = body["messages"][1]["content"].count("Abstract:")
        if "T7 " in body["messages"][1]["content"]:
            return "no idea"
        return json.dumps({"ratings": [{"number": n, "score": 5} for n in range(1, shown + 2)]})

    candidates = [MapCandidate(f"T{n}", [], 2020, "Text.") for n in range(1, 15)]
    request = ScreenRequest("q", [], candidates)
    draft = asyncio.run(explainer(FakeServer("ollama", rate)).screen_papers(request))
    # The second batch failed, so its papers stay unrated; an invented seventh paper is dropped.
    assert [r.number for r in draft.ratings] == [1, 2, 3, 4, 5, 6, 13, 14]


# Reading replies -------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("reply", "answer"),
    [
        (r'{"answer": "$\\alpha$"}', r"$\alpha$"),
        (r'{"answer": "$\alpha + \sum_i \\beta$"}', r"$\alpha + \sum_i \beta$"),
        (
            r'{"answer": "$\frac{a}{b} \times \theta \beta \rho \nabla f$"}',
            r"$\frac{a}{b} \times \theta \beta \rho \nabla f$",
        ),
        (r'{"answer": "one\ntwo\n\tthree"}', "one\ntwo\n\tthree"),
        ('<think>Hm {"answer": "no"}</think>Sure!\n```json\n{"answer": "yes"}\n```', "yes"),
    ],
)
def test_replies_are_read_however_they_are_wrapped(reply: str, answer: str) -> None:
    found = parse_reply(reply)
    assert found is not None and found["answer"] == answer


def test_a_reply_that_is_not_an_object_is_nothing() -> None:
    assert parse_reply("I can't do that.") is None and parse_reply("[1]") is None


def test_a_loose_reply_is_made_to_fit() -> None:
    found = conform(
        {
            "answer": None,
            "extra": 1,
            "papers": [{"title": "T", "year": 2017}, "junk"],
            "points": [{"section": "results", "text": "x"}, {"section": "other", "text": "y"}],
        },
        OUTPUT_SCHEMA,
    )
    assert found["answer"] == "" and "extra" not in found and found["quotes"] == []
    assert found["papers"] == [
        {"title": "T", "first_author": "", "year": "2017", "reason": "", "optional": False}
    ]
    assert found["points"] == [{"section": "results", "text": "x", "quotes": []}]


def test_a_quote_keeps_its_place_when_its_math_was_written_as_latex() -> None:
    quote = "for large values of $d_k$, the dot products grow"
    terms = [{"term": "Softmax", "meaning": "Softmax."}, {"term": "Head", "meaning": "One of h."}]
    reply = {"answer": "A", "quotes": [quote], "key_terms": terms}
    server = FakeServer("ollama", lambda _: json.dumps(reply))
    request = ExplainRequest(Target.SELECTION, Level.GRAD, text="dk")
    draft = asyncio.run(explainer(server).explain(LONG, request))
    assert draft.quotes == ["for large values of dk, the dot products grow"]
    assert [term.term for term in draft.key_terms] == ["Head"]


# The setting -----------------------------------------------------------------------------------


@pytest.fixture
def server(client: TestClient) -> Iterator[FakeServer]:
    fake = FakeServer("ollama")
    choice = client.app.state.explainer  # type: ignore[attr-defined]
    choice.connector._http = httpx.AsyncClient(transport=httpx.MockTransport(fake))
    yield fake


OWN = {"address": "http://localhost:11434", "model": "qwen3:4b"}


def test_switching_to_your_own_model_and_back(
    client: TestClient, server: FakeServer, paper_id: str
) -> None:
    before = client.get("/api/v1/ai/model").json()
    assert before["enabled"] and not before["active"] and before["own"] is None
    after = client.put("/api/v1/ai/model/own", json=OWN).json()
    assert after["active"] and after["own"]["location"] == "computer"
    status = client.get("/api/v1/ai/status", params={"paper_id": paper_id}).json()
    assert (status["provider"], status["model"]) == ("custom", "qwen3:4b")
    assert status["pages_total"] is None  # the whole paper fits

    url = f"/api/v1/papers/{paper_id}/chat"
    answer = client.post(url, json={"question": "Does it work?"})
    assert answer.json()[-1]["content"] == "Yes." and server.bodies

    back = client.put("/api/v1/ai/model/default").json()
    assert not back["active"] and back["own"]["model"] == "qwen3:4b"
    assert client.get("/api/v1/ai/status").json()["provider"] == "demo"


def test_a_failing_model_is_never_replaced_by_another(
    client: TestClient, server: FakeServer, paper_id: str
) -> None:
    client.put("/api/v1/ai/model/own", json=OWN)
    server.refusals = [(500, "crashed")]
    response = client.post(f"/api/v1/papers/{paper_id}/chat", json={"question": "Why?"})
    assert response.status_code == 502 and "crashed" in response.json()["detail"]


def test_papers_are_prepared_ahead_only_when_asked(
    client: TestClient, server: FakeServer, paper_id: str
) -> None:
    prep = client.app.state.prep  # type: ignore[attr-defined]
    client.put("/api/v1/ai/model/own", json=OWN)
    assert not prep._enabled()
    client.put("/api/v1/ai/model/own", json={**OWN, "prepare_ahead": True})
    assert prep._enabled()


def test_the_key_is_kept_secret_and_for_its_own_server(
    client: TestClient, server: FakeServer, tmp_path: Path
) -> None:
    client.put("/api/v1/ai/model/own", json={**OWN, "api_key": "s3cret"})
    shown = client.get("/api/v1/ai/model").text
    assert "s3cret" not in shown and '"has_key":true' in shown
    saved = tmp_path / "pdfs" / "settings" / "model.json"
    assert stat.S_IMODE(saved.stat().st_mode) == 0o600

    server.requests.clear()
    client.post("/api/v1/ai/model/find", json=OWN)
    assert all(r.headers["authorization"] == "Bearer s3cret" for r in server.requests)
    server.requests.clear()
    client.post("/api/v1/ai/model/find", json={"address": "http://elsewhere.example:11434"})
    assert server.requests and all("authorization" not in r.headers for r in server.requests)


def test_the_check_reports_what_the_model_got_wrong(client: TestClient, server: FakeServer) -> None:
    server.answer = lambda _: json.dumps(
        {"answer": "31 percent more.", "quotes": ["Made up it is."]}
    )
    report = client.post("/api/v1/ai/model/check", json=OWN).json()
    assert [t["passed"] for t in report["trials"]] == [True, True, False, False]
    assert not client.get("/api/v1/ai/model").json()["active"]  # nothing was saved


def test_the_choice_survives_a_restart(client: TestClient, server: FakeServer) -> None:
    client.put("/api/v1/ai/model/own", json=OWN)
    choice = client.app.state.explainer  # type: ignore[attr-defined]
    again = ModelChoice(choice.default, choice._path, choice.connector)
    assert again.own is not None and again.own.model == "qwen3:4b"
    choice.connector.enabled = False
    assert ModelChoice(choice.default, choice._path, choice.connector).own is None
    assert client.put("/api/v1/ai/model/own", json=OWN).status_code == 403
