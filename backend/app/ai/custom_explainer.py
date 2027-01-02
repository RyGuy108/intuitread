"""Every AI feature on the reader's own model (experimental).

It uses the same instructions as Claude does (app.ai.prompts). What differs is what a smaller
model needs: only the pages that fit, chosen for the question; an output format with just the
fields the feature uses; and small batches of papers to rate.
"""

import json
import math
import re
from collections.abc import Awaitable, Callable, Iterator, Sequence
from contextlib import suppress
from dataclasses import dataclass, replace
from functools import partial
from itertools import chain, zip_longest
from typing import Any

from pydantic import BaseModel, ValidationError
from pydantic_core import from_json

from app.ai.base import (
    NEW_TO_THE_FIELD,
    AIProviderError,
    AnswerWatcher,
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
    EvidenceAnswer,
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
    MapCandidate,
    OrganizeDraft,
    OrganizeRequest,
    PaperContext,
    PaperRating,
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
    TakePoint,
    ThemeDraft,
    ThemeRequest,
)
from app.ai.hosted_explainer import (
    CHECKS_SCHEMA,
    CLAIMS_SCHEMA,
    CONCEPT_SCHEMA,
    CONNECT_SCHEMA,
    LIST_SCHEMA,
    ORGANIZE_SCHEMA,
    OUTPUT_SCHEMA,
    PLAN_SCHEMA,
    SCREEN_SCHEMA,
    THEME_SCHEMA,
    answer_only,
    folder_schema,
    picks_from_titles,
    point_watcher,
)
from app.ai.model_server import ModelClient, ModelServer, Prompt, PromptTooLongError, ServerKind
from app.ai.prompts import (
    CHECK_CLAIMS_SYSTEM_PROMPT,
    CITE_LIMIT,
    CLAIMS_SYSTEM_PROMPT,
    CONCEPT_SYSTEM_PROMPT,
    CONNECT_SYSTEM_PROMPT,
    LIST_SYSTEM_PROMPT,
    ORGANIZE_SYSTEM_PROMPT,
    READING_MAP_SYSTEM_PROMPT,
    REVIEW_PLAN_SYSTEM_PROMPT,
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
    screen_instruction,
    summary_instruction,
    terms_instruction,
    theme_instruction,
)

# How many characters of a paper go into a token: a real one measured 4.2. Ollama refuses a prompt
# that is too long, so it can be filled to the brim; other servers may cut it off without a word.
CHARS_PER_TOKEN = {ServerKind.OLLAMA: 4.0, ServerKind.OPENAI: 3.3}
IMAGE_TOKENS = 1_500
# Below this much of a paper an answer is not worth giving.
MIN_PAPER_CHARS = 2_500
MEMORY_CHARS = 6_000
MIN_NOTES_CHARS = 600
# What a small model is shown of the papers found for a question: how many, and how much of each.
FOUND_PAPERS = 12
FOUND_CHARS = 350
# A small model loses count in a long list, so it rates a few papers at a time.
SCREEN_BATCH = 6
# The same goes for the sentences of a draft.
CLAIM_SENTENCES = 20
# When a prompt turns out too long after all, it is tried again this much smaller.
SCALES = (1.0, 0.75, 0.5, 0.35)

Pages = Sequence[tuple[int, str]]


def _fields(*names: str) -> dict[str, Any]:
    """The shared output format cut down to the fields one feature uses."""
    return {
        **OUTPUT_SCHEMA,
        "properties": {name: OUTPUT_SCHEMA["properties"][name] for name in names},
        "required": list(names),
    }


class _Output(BaseModel):
    answer: str = ""
    key_terms: list[KeyTerm] = []
    quotes: list[str] = []
    papers: list[PaperSuggestion] = []
    points: list[SummaryPoint] = []
    comparison: list[TakePoint] = []


@dataclass(frozen=True)
class Focus:
    """What a request is about, to choose pages by when they don't all fit."""

    page_number: int | None = None
    text: str = ""


class CustomExplainer:
    name = "custom"

    def __init__(self, client: ModelClient, server: ModelServer) -> None:
        self._client = client
        self.server = server
        self._answer_tokens = max(1_024, min(8_192, server.context_tokens // 4))
        self._per_token = CHARS_PER_TOKEN[server.kind]
        self._room = int((server.context_tokens - self._answer_tokens) * self._per_token)

    @property
    def model(self) -> str:
        return self.server.model

    def pages_read(self, paper: PaperContext) -> int:
        """About how many of the paper's pages the model gets to see for one answer."""
        instruction = cite_instruction(CiteRequest(""))
        room = self._room - len(SYSTEM_PROMPT) - len(record_block(replace(paper, digest="")))
        return len(choose_pages(paper.pages, room - len(instruction)))

    async def explain(self, paper: PaperContext, request: ExplainRequest) -> ExplainDraft:
        if request.image_png and self.server.vision is False:
            raise AIProviderError(
                f"{self.model} can't read images. Select the text instead, or choose a model that "
                "reads images in AI model settings"
            )
        out = await self._on_paper(
            paper,
            explain_instruction(replace(request, memory=_recent(request.memory))),
            _fields("answer", "key_terms", "quotes"),
            Focus(request.page_number, f"{request.question or ''} {request.text or ''}"),
            image=request.image_png,
            on_text=request.on_text,
        )
        return ExplainDraft(explanation=out.answer, key_terms=out.key_terms, quotes=out.quotes)

    async def chat(self, paper: PaperContext, request: ChatRequest) -> ChatDraft:
        out = await self._on_paper(
            paper,
            chat_instruction(replace(request, memory=_recent(request.memory))),
            _fields("answer", "quotes"),
            Focus(text=f"{request.question} {request.focus_text or ''}"),
            on_text=request.on_text,
        )
        return ChatDraft(answer=out.answer, quotes=out.quotes)

    async def digest(self, paper: PaperContext, request: DigestRequest) -> str:
        out = await self._on_paper(
            paper,
            digest_instruction(request),
            _fields("answer"),
            on_start=request.on_start,
            keep_partial=True,
        )
        return out.answer

    async def keep_ready(self, saved_as: str, load: Callable[[], Awaitable[Kept]]) -> None:
        return None  # the reader's own server decides what it keeps in memory

    async def cite(self, paper: PaperContext, request: CiteRequest) -> CiteDraft:
        """Find has to be able to say that nothing in the paper answers a question, so it reads
        all of a long paper, part by part."""
        instruction = cite_instruction(request)
        room = self._room - len(SYSTEM_PROMPT) - len(instruction) - 1_000
        found = [
            await self._on_paper(replace(paper, pages=part), instruction, _fields("quotes"))
            for part in in_parts(paper.pages, room)
        ]
        # The best of every part first: each part's quotes are in order of relevance.
        ranked = chain.from_iterable(zip_longest(*(out.quotes for out in found)))
        return CiteDraft(quotes=[quote for quote in ranked if quote][:CITE_LIMIT])

    async def find_evidence(self, paper: PaperContext, request: EvidenceRequest) -> EvidenceDraft:
        """Part by part as in ``cite``, as "not reported" has to hold for the whole paper."""
        instruction = evidence_instruction(request)
        room = self._room - len(SYSTEM_PROMPT) - len(instruction) - 1_000
        answers: dict[int, EvidenceAnswer] = {}
        for part in in_parts(paper.pages, room):
            out = await self._on_paper(
                replace(paper, pages=part), instruction, _fields("comparison")
            )
            for answer in EvidenceDraft.read(out.comparison).answers:
                earlier = answers.get(answer.question)
                if earlier is None or (answer.reported and not earlier.reported):
                    answers[answer.question] = answer
        return EvidenceDraft(answers=list(answers.values()))

    def evidence_cost(self, paper: PaperContext, request: EvidenceRequest) -> float | None:
        return 0.0  # the reader's own model is not billed here

    async def structured_summary(
        self, paper: PaperContext, request: SummaryRequest
    ) -> SummaryDraft:
        out = await self._on_paper(
            paper, summary_instruction(request), _fields("points", "key_terms")
        )
        terms = out.key_terms
        if out.points and not terms and request.level in NEW_TO_THE_FIELD:
            # A small model may forget the second half of what it was asked.
            asked = terms_instruction(request.level, [point.text for point in out.points])
            # Failing that, the summary is still worth having: the reader can look up any word.
            with suppress(AIProviderError):
                terms = (await self._on_paper(paper, asked, _fields("key_terms"))).key_terms
        return SummaryDraft(points=out.points, terms=terms)

    async def compare_take(self, paper: PaperContext, request: CompareRequest) -> CompareDraft:
        fields = _fields("comparison")

        def points_so_far(text: str) -> dict[str, Any] | None:
            found = parse_reply(text, partial=True)
            return tidy(conform(found, fields)) if found else None

        on_points = request.on_points
        out = await self._on_paper(
            paper,
            compare_instruction(request),
            fields,
            Focus(text=request.take),
            on_reply=point_watcher(on_points, points_so_far) if on_points else None,
        )
        return CompareDraft(points=out.comparison)

    async def prerequisites(self, paper: PaperContext, request: PrereqRequest) -> PrereqDraft:
        names = ["answer", "key_terms", "papers", *(["points"] if request.topic else [])]
        out = await self._on_paper(paper, prerequisites_instruction(request), _fields(*names))
        return PrereqDraft(
            overview=out.answer, concepts=out.key_terms, papers=out.papers, points=out.points
        )

    async def teach(self, paper_id: str, request: ConceptRequest) -> ConceptDraft:
        def build(room: int) -> tuple[str, str]:
            asked = request
            while (
                len(CONCEPT_SYSTEM_PROMPT) + len(concept_instruction(asked)) > room
                and asked.passages
            ):
                asked = replace(asked, passages=asked.passages[:-1])
            return CONCEPT_SYSTEM_PROMPT, concept_instruction(asked)

        return await self._send(ConceptDraft, CONCEPT_SCHEMA, build, on_text=request.on_text)

    async def list_chat(self, listed: ListContext, request: ListChatRequest) -> ListChatDraft:
        brief = replace(request, conversation=request.conversation[-MEMORY_CHARS:])
        if request.found is not None:
            papers = [
                replace(p, text=p.text[:FOUND_CHARS]) for p in request.found.papers[:FOUND_PAPERS]
            ]
            brief = replace(brief, found=replace(request.found, papers=papers))
        user = list_chat_instruction(brief)

        def build(room: int) -> tuple[str, str]:
            space = room - len(LIST_SYSTEM_PROMPT) - len(user)
            return f"{LIST_SYSTEM_PROMPT}\n\n{_list(listed, space)}", user

        schema = answer_only(LIST_SCHEMA) if request.must_answer else LIST_SCHEMA
        return await self._send(ListChatDraft, schema, build, on_text=request.on_text)

    async def ask_folder(self, folder: FolderContext, request: FolderRequest) -> FolderDraft:
        brief = replace(request, conversation=request.conversation[-MEMORY_CHARS:])
        cited = max((excerpt.paper for excerpt in request.excerpts), default=0)

        def build(room: int) -> tuple[str, str]:
            shown, asked = folder, brief
            while True:
                system = f"{folder_rules(folder)}\n\n{folder_block(shown)}"
                user = folder_instruction(asked)
                if len(system) + len(user) <= room:
                    return system, user
                # The passages were found for this question, so the openings go first. Sentences
                # keep their numbers, which the answer cites them by.
                if any(p.opening for p in shown.papers):
                    shown = replace(shown, papers=[replace(p, opening=None) for p in shown.papers])
                elif len(asked.excerpts) > 1:
                    fewer = asked.excerpts[: len(asked.excerpts) * 3 // 4]
                    asked = replace(asked, excerpts=fewer)
                elif isinstance(shown, LibraryContext) and len(shown.papers) > cited:
                    # Titles alone. Those the passages are from keep their place and number.
                    shown = replace(shown, outline="", papers=shown.papers[:cited])
                elif asked.writing and len(asked.writing.notebook.text) > 2_000:
                    own = asked.writing.notebook
                    own = replace(own, text=own.text[-(len(own.text) * 3 // 4) :])
                    asked = replace(asked, writing=replace(asked.writing, notebook=own))
                else:
                    return system, user

        schema = folder_schema(folder)
        if request.must_answer:
            schema = answer_only(schema)
        return await self._send(FolderDraft, schema, build, on_text=request.on_text)

    async def organize(self, request: OrganizeRequest) -> OrganizeDraft:
        brief = replace(request, conversation=request.conversation[-MEMORY_CHARS:])
        user = organize_instruction(brief)

        def build(room: int) -> tuple[str, str]:
            space = room - len(ORGANIZE_SYSTEM_PROMPT) - len(user) - 200
            shown, note = brief, ""
            block = organize_block(shown, space)
            while len(block) > space and len(shown.papers) > 1:
                shown = replace(shown, papers=shown.papers[: len(shown.papers) * 3 // 4])
                missing = len(brief.papers) - len(shown.papers)
                note = f"\n(The {missing} newest papers did not fit here. Say so.)"
                block = organize_block(shown, space)
            return f"{ORGANIZE_SYSTEM_PROMPT}\n\n{block}{note}", user

        return await self._send(OrganizeDraft, ORGANIZE_SCHEMA, build)

    async def connect(self, paper_id: str, request: ConnectRequest) -> ConnectDraft:
        def build(room: int) -> tuple[str, str]:
            asked = request
            while (
                len(CONNECT_SYSTEM_PROMPT) + len(connect_instruction(asked)) > room
                and len(asked.excerpts) > 1
            ):
                asked = replace(asked, excerpts=asked.excerpts[: len(asked.excerpts) * 3 // 4])
            return CONNECT_SYSTEM_PROMPT, connect_instruction(asked)

        return await self._send(ConnectDraft, CONNECT_SCHEMA, build)

    async def find_claims(self, request: FindClaimsRequest) -> ClaimsDraft:
        sorted_ = ClaimsDraft()
        for start in range(0, len(request.sentences), CLAIM_SENTENCES):
            part = replace(request, sentences=request.sentences[start : start + CLAIM_SENTENCES])
            prompt = (CLAIMS_SYSTEM_PROMPT, claims_instruction(part))
            draft = await self._send(ClaimsDraft, CLAIMS_SCHEMA, partial(_as_is, prompt))
            sorted_.claims += draft.claims
            sorted_.left_out += draft.left_out
        return sorted_

    async def check_claims(self, request: CheckClaimsRequest) -> ClaimChecksDraft:
        """One claim at a time: a small model mixes up the passages of several."""
        checks: list[ClaimCheck] = []
        errors: list[AIProviderError] = []
        for number, claim in enumerate(request.claims, 1):
            try:
                draft = await self._send(
                    ClaimChecksDraft, CHECKS_SCHEMA, _checking(replace(request, claims=[claim]))
                )
            except AIProviderError as error:
                errors.append(error)  # this claim stays unchecked
                continue
            checks += [check.model_copy(update={"claim": number}) for check in draft.checks[:1]]
        if errors and len(errors) == len(request.claims):
            raise errors[0]
        return ClaimChecksDraft(checks=checks)

    async def reading_map(self, request: ReadingMapRequest) -> ReadingMapDraft:
        def build(room: int) -> tuple[str, str]:
            shown = request
            while (
                len(READING_MAP_SYSTEM_PROMPT) + len(reading_map_instruction(shown)) > room
                and len(shown.candidates) > 1
            ):
                # Candidates come best first, but a landmark near the end matters too: shorten
                # what is said of each before leaving any out.
                if any(len(c.abstract) > 120 for c in shown.candidates):
                    briefer = [replace(c, abstract=c.abstract[:120]) for c in shown.candidates]
                else:
                    briefer = list(shown.candidates[: len(shown.candidates) * 3 // 4])
                shown = replace(shown, candidates=briefer)
            return READING_MAP_SYSTEM_PROMPT, reading_map_instruction(shown)

        out = await self._send(_Output, _fields("papers"), build)
        return ReadingMapDraft(picks=picks_from_titles(out.papers, request))

    async def plan_review(self, request: ReviewPlanRequest) -> ReviewPlanDraft:
        user = review_plan_instruction(request)
        return await self._send(
            ReviewPlanDraft, PLAN_SCHEMA, lambda _: (REVIEW_PLAN_SYSTEM_PROMPT, user)
        )

    async def screen_papers(self, request: ScreenRequest) -> ScreenDraft:
        ratings: list[PaperRating] = []
        errors: list[AIProviderError] = []
        starts = range(0, len(request.candidates), SCREEN_BATCH)
        for start in starts:
            batch = replace(request, candidates=request.candidates[start : start + SCREEN_BATCH])
            try:
                draft = await self._send(ScreenDraft, SCREEN_SCHEMA, _screening(batch))
            except AIProviderError as error:
                errors.append(error)  # the papers of this batch stay unrated
                continue
            ratings += [
                rating.model_copy(update={"number": rating.number + start})
                for rating in draft.ratings
                if 1 <= rating.number <= len(batch.candidates)
            ]
        if errors and len(errors) == len(starts):
            raise errors[0]
        return ScreenDraft(ratings=ratings)

    async def map_themes(self, request: ThemeRequest) -> ThemeDraft:
        def build(room: int) -> tuple[str, str]:
            space = max(40, (room - len(THEME_SYSTEM_PROMPT)) // max(1, len(request.papers)) - 160)
            papers = [replace(p, abstract=p.abstract[:space]) for p in request.papers]
            return THEME_SYSTEM_PROMPT, theme_instruction(replace(request, papers=papers))

        return await self._send(ThemeDraft, THEME_SCHEMA, build)

    async def _on_paper(
        self,
        paper: PaperContext,
        instruction: str,
        schema: dict[str, Any],
        focus: Focus | None = None,
        *,
        image: bytes | None = None,
        on_start: Callable[[], None] | None = None,
        on_text: AnswerWatcher | None = None,
        on_reply: AnswerWatcher | None = None,
        keep_partial: bool = False,
    ) -> _Output:
        bare = record_block(replace(paper, digest=""))
        image_chars = int(IMAGE_TOKENS * self._per_token) if image else 0

        def build(room: int) -> tuple[str, str]:
            space = room - len(SYSTEM_PROMPT) - len(bare) - len(instruction) - image_chars - 400
            whole = len(paper_block(paper))
            if space < min(MIN_PAPER_CHARS, whole):
                raise AIProviderError(
                    "this is too long for your model. Attach or select less, or raise the context "
                    "size in AI model settings"
                )
            shown = replace(paper, pages=choose_pages(paper.pages, space, focus))
            # The paper itself comes first; the reading notes get what room is left.
            left = space - len(paper_block(shown))
            notes = paper.digest.strip()
            shown = replace(shown, digest=notes[:left] if left >= MIN_NOTES_CHARS else "")
            parts = [SYSTEM_PROMPT, paper_block(shown), _left_out(paper, shown)]
            parts.append(record_block(shown))
            return "\n\n".join(part for part in parts if part), instruction

        return await self._send(
            _Output,
            schema,
            build,
            image=image,
            on_start=on_start,
            on_text=on_text,
            on_reply=on_reply,
            keep_partial=keep_partial,
        )

    async def _send[Draft: BaseModel](
        self,
        shape: type[Draft],
        schema: dict[str, Any],
        build: Callable[[int], tuple[str, str]],
        *,
        image: bytes | None = None,
        on_start: Callable[[], None] | None = None,
        on_text: AnswerWatcher | None = None,
        on_reply: AnswerWatcher | None = None,
        keep_partial: bool = False,
    ) -> Draft:
        """``build`` writes the system prompt and the message, given how many characters there is
        room for. ``on_text`` hears the answer so far, ``on_reply`` the whole reply as written."""
        shown = ""

        def hear(text: str) -> None:
            nonlocal shown
            if on_start is not None:
                on_start()  # on every event; only the first one matters
            if on_reply is not None:
                on_reply(text)
            if on_text is not None:
                answer = _answer_so_far(text)
                if answer and answer != shown:
                    shown = answer
                    on_text(answer)

        for scale in SCALES:
            system, user = build(int(self._room * scale))
            prompt = Prompt(system, user, schema, self._answer_tokens, image)
            try:
                reply = await self._client.ask(self.server, prompt, hear)
                break
            except PromptTooLongError:
                if scale == SCALES[-1]:
                    raise PromptTooLongError(
                        "this is too long for your model. Raise the context size in AI model "
                        "settings and in the model's own server"
                    ) from None
        found = parse_reply(reply.text, partial=reply.cut_off and keep_partial)
        if found is None:
            if reply.cut_off:
                raise AIProviderError(
                    f"{self.model} ran out of room before it finished. Raise the context size in "
                    "AI model settings, or try a smaller selection"
                )
            raise AIProviderError(f"{self.model} did not answer in the format IntuitRead needs")
        try:
            return shape.model_validate(tidy(conform(found, schema)))
        except ValidationError as error:
            raise AIProviderError(
                f"{self.model} did not answer in the format IntuitRead needs"
            ) from error


def _as_is(prompt: tuple[str, str], _room: int) -> tuple[str, str]:
    return prompt


def _checking(request: CheckClaimsRequest) -> Callable[[int], tuple[str, str]]:
    def build(room: int) -> tuple[str, str]:
        asked, claim = request, request.claims[0]
        while (
            len(CHECK_CLAIMS_SYSTEM_PROMPT) + len(check_claims_instruction(asked)) > room
            and len(claim.excerpts) > 1
        ):
            claim = replace(claim, excerpts=claim.excerpts[: len(claim.excerpts) * 3 // 4])
            asked = replace(asked, claims=[claim])
        return CHECK_CLAIMS_SYSTEM_PROMPT, check_claims_instruction(asked)

    return build


def _screening(request: ScreenRequest) -> Callable[[int], tuple[str, str]]:
    def build(room: int) -> tuple[str, str]:
        space = (room - len(SCREEN_SYSTEM_PROMPT) - 2_000) // max(1, len(request.candidates)) - 300
        papers: list[MapCandidate] = [
            replace(c, abstract=c.abstract[: max(200, space)]) for c in request.candidates
        ]
        return SCREEN_SYSTEM_PROMPT, screen_instruction(replace(request, candidates=papers))

    return build


def _recent(memory: str | None) -> str | None:
    """The end of the memory file: the latest exchanges matter most. Its start, the reader's own
    notes for the assistant, is kept too."""
    if memory is None or len(memory) <= MEMORY_CHARS:
        return memory
    start = MEMORY_CHARS // 3
    return f"{memory[:start]}\n\n[…]\n\n{memory[-(MEMORY_CHARS - start) :]}"


def _list(listed: ListContext, space: int) -> str:
    """The list in the room there is. Papers keep their numbers, which the answer names them by,
    so any that don't fit are left off the end."""
    block = list_block(listed)
    for limit in (800, 300, 0):
        if len(block) <= space:
            return block
        papers = [
            replace(p, text=p.text[:limit], summary=p.summary[:limit], notes=p.notes[:limit])
            for p in listed.papers
        ]
        block = list_block(replace(listed, papers=papers))
    while len(papers) > 1 and len(block) > space:
        papers = papers[: len(papers) * 3 // 4]
        block = list_block(replace(listed, papers=papers))
    missing = len(listed.papers) - len(papers)
    return f"{block}\n({missing} more papers at the end of the list did not fit here.)"


# Choosing what to show of a long paper ---------------------------------------------------------


def _size(page: tuple[int, str]) -> int:
    return len(page[1]) + len(f"[Page {page[0]}]") + 3


def choose_pages(pages: Pages, space: int, focus: Focus | None = None) -> list[tuple[int, str]]:
    """All pages when they fit. Otherwise the first page, then those that matter to the request,
    kept in the paper's order."""
    if sum(map(_size, pages)) <= space or not pages:
        return list(pages)
    chosen: set[int] = set()
    left = space
    for index in _by_importance(pages, focus or Focus()):
        if _size(pages[index]) <= left:
            chosen.add(index)
            left -= _size(pages[index])
    if not chosen:
        index = next(iter(_by_importance(pages, focus or Focus())))
        number, text = pages[index]
        return [(number, text[: max(0, space - 20)])]
    return [pages[index] for index in sorted(chosen)]


def _by_importance(pages: Pages, focus: Focus) -> Iterator[int]:
    order: list[int] = []
    at = next((i for i, (number, _) in enumerate(pages) if number == focus.page_number), None)
    if at is not None:
        order.append(at)
    order.append(0)  # the abstract
    if at is not None:
        order += [at - 1, at + 1]
    order += _by_words(pages, focus.text)
    # With nothing to go by: the conclusion, then from the front, and the references last.
    ending = next(
        (
            i
            for i in range(len(pages) - 1, len(pages) // 3, -1)
            if re.search(r"^\W*(\d+\W*)?(references|bibliography)\W*$", pages[i][1], re.I | re.M)
        ),
        len(pages) - 1,
    )
    order += [ending, *range(len(pages))]
    seen: set[int] = set()
    for index in order:
        if 0 <= index < len(pages) and index not in seen:
            seen.add(index)
            yield index


def _by_words(pages: Pages, text: str) -> list[int]:
    """Pages that use the request's words, those with its rarer words first."""
    wanted = set(re.findall(r"\w{4,}", text.lower()))
    if not wanted:
        return []
    used = [re.findall(r"\w{4,}", body.lower()) for _, body in pages]
    having = {word: sum(word in set(words) for words in used) for word in wanted}
    scores = [
        sum(
            math.log(1 + len(pages) / having[word]) * (1 + math.log(count))
            for word in wanted
            if (count := words.count(word))
        )
        for words in used
    ]
    ranked = sorted(range(len(pages)), key=lambda i: -scores[i])
    return [i for i in ranked if scores[i] > 0]


def in_parts(pages: Pages, space: int) -> list[list[tuple[int, str]]]:
    parts: list[list[tuple[int, str]]] = [[]]
    used = 0
    for page in pages:
        if parts[-1] and used + _size(page) > space:
            parts.append([])
            used = 0
        parts[-1].append(page)
        used += _size(page)
    return parts


def _left_out(paper: PaperContext, shown: PaperContext) -> str:
    seen = [number for number, _ in shown.pages]
    if len(seen) == len(paper.pages):
        return ""
    return (
        f"<missing_pages>\nThe paper has {len(paper.pages)} pages. Only these fit above: "
        f"{', '.join(map(str, seen))}. If what is asked may be on another page, say which pages "
        "you could see instead of saying that the paper does not mention it.\n</missing_pages>"
    )


# Reading the reply -----------------------------------------------------------------------------

_THOUGHTS = re.compile(r"<think>.*?(</think>|$)", re.DOTALL)
# Every escape: a proper one is kept, a lone backslash (LaTeX the model did not escape, such as
# "\alpha") is doubled.
_ESCAPE = re.compile(r'\\(["\\/bfnrt]|u[0-9a-fA-F]{4})?')
# LaTeX whose first letter JSON does read as an escape: "\frac" arrives as a form feed and "rac".
_MANGLED = (
    (re.compile(r"\x0c"), r"\\f"),
    (re.compile(r"\x08"), r"\\b"),
    (re.compile(r"\t(?=(?:heta|ext|imes|au|anh|ilde|op|riangle)(?![a-z]))"), r"\\t"),
    (re.compile(r"\r(?=(?:ho|ight|angle|m)(?![a-z]))"), r"\\r"),
    (re.compile(r"\n(?=(?:abla|eq)(?![a-z]))"), r"\\n"),
)


def _object(text: str) -> str:
    """The JSON in a reply that may have thoughts, words or a code fence around it."""
    text = _THOUGHTS.sub("", text)
    start = text.find("{")
    return text[start:] if start >= 0 else ""


def _escape(text: str) -> str:
    return _ESCAPE.sub(lambda m: m.group() if m.group(1) else r"\\", text)


def mend(value: Any) -> Any:
    """Put back LaTeX commands that JSON escapes have eaten."""
    if isinstance(value, str):
        for pattern, fixed in _MANGLED:
            value = pattern.sub(fixed, value)
        return value
    if isinstance(value, list):
        return [mend(item) for item in value]
    if isinstance(value, dict):
        return {key: mend(item) for key, item in value.items()}
    return value


def parse_reply(text: str, *, partial: bool = False) -> dict[str, Any] | None:
    body = _object(text)
    for candidate in (body, _escape(body)):
        try:
            found = (
                from_json(candidate, allow_partial="trailing-strings")
                if partial
                else json.JSONDecoder(strict=False).raw_decode(candidate)[0]
            )
        except ValueError:
            continue
        if isinstance(found, dict):
            mended: dict[str, Any] = mend(found)
            return mended
    return None


def _answer_so_far(text: str) -> str:
    found = parse_reply(text, partial=True)
    answer = found.get("answer") if found else None
    return answer if isinstance(answer, str) else ""


def tidy(reply: dict[str, Any]) -> dict[str, Any]:
    """Two habits of small models: writing the math in a quote as LaTeX ("$d_k$" where the PDF's
    text has "dk"), which would lose a true quote, and defining a term as itself."""
    for part in (reply, *reply.get("points", ()), *reply.get("comparison", ())):
        if "quotes" in part:
            part["quotes"] = [
                re.sub(r"[$\\{}_^]", "", quote) if "$" in quote else quote
                for quote in part["quotes"]
            ]
    if "key_terms" in reply:
        reply["key_terms"] = [
            entry
            for entry in reply["key_terms"]
            if entry["meaning"].strip(" .").lower() not in ("", entry["term"].strip(" .").lower())
        ]
    return reply


def conform(value: Any, schema: dict[str, Any]) -> Any:
    """Fit a reply to its format where a server could not hold the model to it: leave out what
    was not asked for, fill in what is missing, and drop list items that make no sense."""
    kind = schema["type"]
    if kind == "object":
        given = value if isinstance(value, dict) else {}
        return {key: conform(given.get(key), rule) for key, rule in schema["properties"].items()}
    if kind == "array":
        rule = schema["items"]
        items = value if isinstance(value, list) else []
        wanted = {"object": dict, "string": str, "integer": int | str | float}[rule["type"]]
        return [conform(i, rule) for i in items if isinstance(i, wanted) and _valid(i, rule)]
    if kind == "string":
        return "" if value is None else str(value)
    if kind == "boolean":
        return value is True
    return _number(value) or 0


def _valid(item: Any, rule: dict[str, Any]) -> bool:
    if rule["type"] == "integer":
        return _number(item) is not None
    if rule["type"] == "string":
        return bool(item.strip())
    for key, inner in rule["properties"].items():
        if "enum" in inner and item.get(key) not in inner["enum"]:
            return False
        if inner["type"] == "integer" and _number(item.get(key)) is None:
            return False
    return True


def _number(value: Any) -> int | None:
    try:
        return int(float(value))
    except (TypeError, ValueError, OverflowError):
        return None
