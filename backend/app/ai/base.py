import re
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from enum import StrEnum
from typing import Literal, Protocol

from pydantic import BaseModel, ConfigDict, Field

from app.ai.pricing import Tokens

# Hears the answer so far, each time the model has written more of it.
AnswerWatcher = Callable[[str], None]


class Answered(BaseModel):
    """An answer that a reader sees."""

    model_config = ConfigDict(extra="forbid")

    # The model that wrote it, when the one that was chosen declined.
    stand_in: str | None = None

    def credit(self) -> dict[str, str]:
        """What is kept with the saved answer, so that the reader is told."""
        return {"stand_in": self.stand_in} if self.stand_in else {}


class Task(StrEnum):
    """What an AI call was for, as the cost counter lists it."""

    NOTES = "notes"
    GUIDE = "guide"
    SUMMARY = "summary"
    QUESTION = "question"
    EXPLAIN = "explain"
    FIND = "find"
    COMPARE = "compare"
    KEEP_READY = "keep_ready"
    CONNECT = "connect"
    CONCEPT = "concept"
    FOLDER = "folder"
    NOTEBOOK = "notebook"
    LIBRARY = "library"
    ORGANIZE = "organize"
    MAP = "map"
    REVIEW = "review"
    DRAFT_CHECK = "draft_check"
    EVIDENCE = "evidence"


@dataclass(frozen=True)
class AIUse:
    """The tokens one model used on one call."""

    task: Task
    model: str
    tokens: Tokens
    paper_id: str | None = None
    # Paid for by the reader's ChatGPT plan rather than billed.
    on_plan: bool = False
    # Done overnight, at half the price.
    batch: bool = False
    # Whose API key paid (app.ai.keys).
    key_id: str | None = None


UseRecorder = Callable[[AIUse], Awaitable[None]]


@dataclass(frozen=True)
class Allowance:
    """What one call may cost, on a plan that is stopped the moment its credits run out."""

    # The dollars left now, without those held by calls still running.
    left: Callable[[], float]
    # Sets dollars aside while a call runs; a negative amount gives them back.
    hold: Callable[[float], None]
    # What to tell the reader when the credits ran out during a call, and when too few are left to
    # begin one.
    stopped: str
    too_few: str


# Asked before each call, with the paper it is about. Raises AILimitError to stop the call. Null
# where a call that has begun may finish, whatever it costs.
UseLimiter = Callable[[str | None], Awaitable[Allowance | None]]


class Level(StrEnum):
    """Shown as Novice, Intermediate, Advanced and Expert. The values are saved with papers and in
    browsers, so they keep their first names."""

    HIGH_SCHOOL = "high_school"
    UNDERGRAD = "undergrad"
    GRAD = "grad"
    EXPERT = "expert"


LEVEL_GUIDE: dict[Level, str] = {
    Level.HIGH_SCHOOL: (
        "a novice, someone just starting out in this field: no jargon without a plain definition, "
        "everyday analogies, and no assumed calculus or field background"
    ),
    Level.UNDERGRAD: (
        "an intermediate reader who knows the basics of a related field: define field-specific "
        "terms, show the intuition behind each step, and connect to standard textbook ideas"
    ),
    Level.GRAD: (
        "an advanced reader who knows the wider field well but is new to this subfield: assume a "
        "strong technical background, focus on what is specific to this paper and how it relates "
        "to the usual approaches"
    ),
    Level.EXPERT: (
        "an expert in the field: be terse and precise, skip basics, and point out assumptions, "
        "subtleties and limitations"
    ),
}


# Readers whom a term or idea of the field may stop: what is written for them has to explain some.
NEW_TO_THE_FIELD = (Level.HIGH_SCHOOL, Level.UNDERGRAD)


class KeyTerm(BaseModel):
    """A term or idea, explained so that a reader who has never met it can go on reading."""

    model_config = ConfigDict(extra="forbid")

    term: str
    # What it is and what it is for, in plain words. Holds for any paper.
    meaning: str
    # Something small and concrete that shows it. Empty when the reader needs none.
    example: str = ""
    # Where this paper relies on it (the Guide and the summary).
    in_paper: str = ""


class Target(StrEnum):
    SELECTION = "selection"
    PARAGRAPH = "paragraph"
    SNIP = "snip"
    PAPER = "paper"


@dataclass(frozen=True)
class PaperContext:
    paper_id: str
    title: str
    authors: Sequence[str]
    pages: Sequence[tuple[int, str]]
    # Reading notes IntuitRead wrote about the paper in the background, once something was
    # asked about it (see app.services.paper_prep). Empty until the first stage is done.
    digest: str = ""


class DigestStage(StrEnum):
    # A short map of the paper first, so answers can lean on it within a minute of the upload.
    MAP = "map"
    # Then the slow part: every equation, figure and step of the method worked through.
    DEEP = "deep"


@dataclass(frozen=True)
class ExplainRequest:
    target: Target
    level: Level
    page_number: int | None = None
    text: str | None = None
    image_png: bytes | None = None
    # The paper's memory file (reader's notes and the conversation so far), as Markdown.
    memory: str | None = None
    # The reader's own question about the region, in place of a general explanation.
    question: str | None = None
    # Use the strongest model: slower and dearer, for what the usual one gets wrong.
    hard: bool = False
    on_text: AnswerWatcher | None = None


@dataclass(frozen=True)
class ChatRequest:
    question: str
    level: Level
    focus_text: str | None = None
    # The paper's memory file: the reader's notes and every earlier explanation and answer.
    memory: str | None = None
    # Documents the reader attached to this question, as (file name, extracted text).
    attachments: Sequence[tuple[str, str]] = ()
    # Answers come from the open paper only, unless the reader allows outside papers and
    # background for this question.
    outside: bool = False
    # Use the strongest model: slower and dearer, for what the usual one gets wrong.
    hard: bool = False
    on_text: AnswerWatcher | None = None


@dataclass(frozen=True)
class CiteRequest:
    """Cite mode: find the paper's own sentences that answer a question, and nothing else."""

    question: str
    # Hears the sentences finished so far, each time there is another.
    on_quotes: Callable[[list[str]], None] | None = None


class CiteDraft(Answered):
    # Sentences copied from the paper, most relevant first. Empty when nothing answers it.
    quotes: list[str] = Field(default_factory=list)


@dataclass(frozen=True)
class EvidenceRequest:
    """One paper's row of an evidence table: a short answer to each question."""

    questions: Sequence[str]


class EvidenceAnswer(BaseModel):
    # Which of the questions it answers, counted from 1.
    question: int
    # Whether the paper says anything that answers it.
    reported: bool
    answer: str = ""
    # The paper's own sentences that show it, best first. Only one that is found in the paper is
    # shown, and without one the answer is not either.
    quotes: list[str] = Field(default_factory=list)


class EvidenceDraft(BaseModel):
    answers: list[EvidenceAnswer] = Field(default_factory=list)

    @classmethod
    def read(cls, points: Sequence["TakePoint"]) -> "EvidenceDraft":
        """From the fields that the models answer in (see ``evidence_instruction``)."""
        return cls(
            answers=[
                EvidenceAnswer(
                    question=int(number[0]),
                    reported=point.verdict is not TakeVerdict.NOT_IN_PAPER,
                    answer=point.text,
                    quotes=point.quotes,
                )
                for point in points
                if (number := re.search(r"\d+", point.claim))
            ]
        )


class ResearchTopic(BaseModel):
    """What the reader is working on when they read a paper, in their own words. One of the two may
    be empty, never both."""

    model_config = ConfigDict(frozen=True)

    # From the folder the paper is in.
    topic: str = ""
    # Why they saved this paper.
    why: str = ""


class SummarySection(StrEnum):
    # What is useful for the reader's own topic. Only when they have one. The Guide uses it too,
    # for the places to read closely.
    TOPIC = "topic"
    PROBLEM = "problem"
    METHOD = "method"
    RESULTS = "results"
    LIMITATIONS = "limitations"


class SummaryPoint(BaseModel):
    model_config = ConfigDict(extra="forbid")

    section: SummarySection
    text: str
    # Sentences from the paper that support the point. A point none of whose quotes can be
    # found in the paper is dropped rather than shown uncited.
    quotes: list[str] = Field(default_factory=list)


@dataclass(frozen=True)
class SummaryRequest:
    level: Level
    # Written by the model that answers questions, even when a cheaper one writes first drafts.
    deeper: bool = False
    # Called when the model has read the paper and begins to answer.
    on_start: Callable[[], None] | None = None
    topic: ResearchTopic | None = None


class SummaryDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    points: list[SummaryPoint] = Field(default_factory=list)
    # The terms and ideas the points rest on, explained.
    terms: list[KeyTerm] = Field(default_factory=list)
    # Whether the cheaper model for first drafts wrote it.
    first_draft: bool = False


class TakeVerdict(StrEnum):
    """How a statement in the reader's own summary stands against the paper. Shown in this order."""

    DIFFERS = "differs"
    MISSED = "missed"
    SUPPORTED = "supported"
    NOT_IN_PAPER = "not_in_paper"


class TakePoint(BaseModel):
    model_config = ConfigDict(extra="forbid")

    verdict: TakeVerdict
    # The reader's own words that this is about, copied from their take. Empty for what they missed.
    claim: str = ""
    text: str = ""
    # Sentences from the paper that show it.
    quotes: list[str] = Field(default_factory=list)


@dataclass(frozen=True)
class CompareRequest:
    """Set what the reader understood, in their own words, against the paper."""

    take: str
    level: Level
    # Hears the points finished so far, each time there is another.
    on_points: Callable[[list[TakePoint]], None] | None = None


class CompareDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    points: list[TakePoint] = Field(default_factory=list)


@dataclass(frozen=True)
class DigestRequest:
    stage: DigestStage
    # Called once other calls on the paper need not wait for this one: when the model begins to
    # answer, as the paper is then in its prompt cache, or at once when they use another model.
    on_start: Callable[[], None] | None = None


class ExplainDraft(Answered):
    explanation: str = Field(description="Markdown. Use $...$ / $$...$$ for math.")
    key_terms: list[KeyTerm] = Field(default_factory=list)
    quotes: list[str] = Field(
        default_factory=list,
        description="Exact sentences copied verbatim from the paper that support the explanation.",
    )


class ChatDraft(Answered):
    answer: str
    quotes: list[str] = Field(default_factory=list)


class PaperSuggestion(BaseModel):
    """A paper the model recommends. Only a lead: the app looks it up in arXiv, OpenAlex or
    Semantic Scholar before showing it, and drops it when no record matches."""

    model_config = ConfigDict(extra="forbid")

    title: str
    first_author: str = ""
    year: str = ""
    reason: str = ""
    # Useful background, as opposed to a paper the reader needs first (the Guide).
    optional: bool = False


@dataclass(frozen=True)
class PrereqRequest:
    level: Level
    # All as in SummaryRequest.
    deeper: bool = False
    on_start: Callable[[], None] | None = None
    topic: ResearchTopic | None = None


class PrereqDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    overview: str
    # The concepts to understand first, each with why this paper needs it.
    concepts: list[KeyTerm] = Field(default_factory=list)
    # Papers to read first, in reading order.
    papers: list[PaperSuggestion] = Field(default_factory=list)
    # Places to read closely for the reader's topic (SummarySection.TOPIC), in reading order.
    points: list[SummaryPoint] = Field(default_factory=list)
    # As in SummaryDraft.
    first_draft: bool = False


@dataclass(frozen=True)
class ConceptRequest:
    """Teach one term or idea, from what the reader already knows up to its use in the paper."""

    term: str
    level: Level
    title: str
    # How the paper begins, and where it speaks of the term, as (page, text).
    opening: str = ""
    passages: Sequence[tuple[int, str]] = ()
    # The short explanation the reader has seen, and the text they met the term in.
    meaning: str = ""
    context: str = ""
    # The explanation that did not help, when they ask for a simpler one.
    earlier: str = ""
    on_text: AnswerWatcher | None = None


class SimplerIdea(BaseModel):
    """An idea that another one builds on."""

    model_config = ConfigDict(extra="forbid")

    term: str
    meaning: str


class ConceptDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    answer: str
    builds_on: list[SimplerIdea] = Field(default_factory=list)


@dataclass(frozen=True)
class ListedPaper:
    """A paper in a literature review or a reading map, as the chat about that list sees it."""

    paper_id: str
    title: str
    authors: Sequence[str]
    year: int | None
    venue: str = ""
    # The paper's own words: its abstract, or its first page when it has none.
    text: str = ""
    # Short facts, such as its rating or why it is on the map. Empty ones are left out.
    facts: Sequence[str] = ()
    # The reader's own summary and the start of IntuitRead's reading notes (maps only).
    summary: str = ""
    notes: str = ""
    # Name it without its text.
    brief: bool = False


@dataclass(frozen=True)
class ListContext:
    kind: Literal["review", "map"]
    # What the list is about: its question, criteria and themes, or its topic.
    about: str
    papers: Sequence[ListedPaper]
    # What keeps its copy in the model's cache apart from others (see ``Explainer.keep_ready``).
    saved_as: str = ""


@dataclass(frozen=True)
class FoundPapers:
    """What the searches run for one question found: real records that are not in the list."""

    queries: Sequence[str]
    papers: Sequence[ListedPaper]
    # Services that did not answer, so that finding nothing there proves nothing.
    failed: Sequence[str] = ()


@dataclass(frozen=True)
class ListChatRequest:
    question: str
    level: Level
    # What the reader has kept, skipped or read so far.
    state: str = ""
    # The chat so far.
    conversation: str = ""
    # Set when the model asked for searches and they have been run: now it must answer.
    found: FoundPapers | None = None
    # Set after a reply with no answer in it: there is then no field but the answer to fill in.
    must_answer: bool = False
    on_text: AnswerWatcher | None = None


class ListChatDraft(Answered):
    # Searches to run before answering, when the list can't settle the question. The answer is
    # then empty, and the model is asked again with what they found.
    searches: list[str] = Field(default_factory=list)
    # Names listed papers by number, as "[P3]", and papers just found as "[S3]".
    answer: str = ""
    # Sentences copied from the listed papers.
    quotes: list[str] = Field(default_factory=list)
    # Papers from outside the list, when the reader asks for some.
    papers: list[PaperSuggestion] = Field(default_factory=list)


@dataclass(frozen=True)
class Excerpt:
    """Sentences that stand together in one of several papers, each with a number to cite it by, or
    something the reader wrote about that paper."""

    # The paper's number in the list of papers (1-based).
    paper: int
    page_number: int | None
    # The number of the first sentence; the others follow on.
    first: int
    sentences: Sequence[str]
    # Whose words these are, when they are not simply the paper's.
    label: str = ""


@dataclass(frozen=True)
class SourcePaper:
    title: str
    authors: Sequence[str]
    year: int | None
    # Its abstract, or how its first page begins.
    opening: Excerpt | None = None


@dataclass(frozen=True)
class FolderContext:
    """The papers of one folder, as every question about it sees them."""

    name: str
    papers: Sequence[SourcePaper]
    saved_as: str = ""


@dataclass(frozen=True)
class LibraryContext(FolderContext):
    """The whole library, by title only, as a question asked from a notebook sees it."""

    # What else there is, as Markdown: folders with their research questions,
    # literature reviews, websites.
    outline: str = ""
    # The titles of the reader's notebooks, which answers name as "[N2]".
    notebooks: Sequence[str] = ()


@dataclass(frozen=True)
class NotebookText:
    """Something the reader has written in a notebook."""

    # Its number in ``LibraryContext.notebooks``, from 1.
    notebook: int
    text: str


@dataclass(frozen=True)
class Writing:
    """The notebook a question is asked from."""

    notebook: NotebookText
    # What the reader has selected in it, and the paragraph they are at.
    selection: str = ""
    paragraph: str = ""
    # Parts of their other notebooks that share words with the question.
    others: Sequence[NotebookText] = ()
    # What changes as they read: which papers are read, by number.
    state: str = ""
    # Papers of a very large library that ``LibraryContext`` leaves out and a passage is from.
    unlisted: Sequence[tuple[int, SourcePaper]] = ()


@dataclass(frozen=True)
class FolderRequest:
    question: str
    level: Level
    # The passages and notes that share the most with the question, best first.
    excerpts: Sequence[Excerpt]
    conversation: str = ""
    # The other wordings the model asked for, once they have been looked for: now it must answer.
    looked_for: Sequence[str] = ()
    # Set after a reply with no answer in it: there is then no field but the answer to fill in.
    must_answer: bool = False
    on_text: AnswerWatcher | None = None
    # Set with a ``LibraryContext``.
    writing: Writing | None = None


class FolderDraft(Answered):
    # Other words to look for in the papers, when the passages shown can't settle the question.
    # The answer is then empty, and the model is asked again with what they brought up.
    look_for: list[str] = Field(default_factory=list)
    # Cites sentences by number, as "[E12]", and names papers as "[P3]".
    answer: str = ""


class ChangeKind(StrEnum):
    """What the assistant can do in the library when the reader asks. Each can be undone."""

    CREATE_FOLDER = "create_folder"
    RENAME_FOLDER = "rename_folder"
    MOVE_FOLDER = "move_folder"
    DELETE_FOLDER = "delete_folder"
    MOVE = "move"
    DELETE = "delete"
    CREATE_MAP = "create_map"
    RENAME_MAP = "rename_map"
    ADD_TO_MAP = "add_to_map"
    REMOVE_FROM_MAP = "remove_from_map"
    REORDER_MAP = "reorder_map"
    SET_STATUS = "set_status"
    KEEP = "keep"
    SKIP = "skip"


class Change(BaseModel):
    """One change. Everything is named by the numbers the model was shown: papers "P3", websites
    "W1", papers outside the library "S2", folders "F1", maps "M1", and what an earlier change of
    the same answer made "N1"."""

    model_config = ConfigDict(extra="forbid")

    kind: ChangeKind
    # The folder or map it is done to; for one being made, the "N1" that later changes call it.
    target: str = ""
    # The folder to put it in: "" for the top level, or for papers in no folder.
    into: str = ""
    name: str = ""
    items: list[str] = Field(default_factory=list)
    # In a map, the place the first of the items takes, from 1. 0: at the end.
    position: int = 0
    # "not_started", "in_progress" or "read".
    status: str = ""


@dataclass(frozen=True)
class OrganizePaper:
    title: str
    authors: Sequence[str] = ()
    year: int | None = None
    abstract: str = ""
    facts: Sequence[str] = ()


@dataclass(frozen=True)
class OrganizeRequest:
    """The reader asks for something to be done in their library."""

    question: str
    # Their papers and websites, oldest first: this part seldom changes, so it is cached.
    papers: Sequence[OrganizePaper]
    websites: Sequence[str]
    # The folders and maps with what is in them, and where the reader is, by number.
    state: str
    # Papers from outside the library that can be added: a review's results, those suggested in
    # the chat, and what the searches found.
    outside: Sequence[OrganizePaper] = ()
    conversation: str = ""
    # The searches the model asked for, once they have been run: now it must make the changes.
    searched: Sequence[str] = ()
    failed: Sequence[str] = ()
    # The paper it was asked beside, for the cost counter.
    paper_id: str | None = None


class OrganizeDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # Searches to run first, when it takes papers that the reader has not got or been shown.
    searches: list[str] = Field(default_factory=list)
    # In the order to make them.
    changes: list[Change] = Field(default_factory=list)
    answer: str = ""


class Relation(StrEnum):
    """What a passage of another paper does with the one the reader selected."""

    DEFINES = "defines"
    AGREES = "agrees"
    CONTRADICTS = "contradicts"
    ADDS = "adds"


@dataclass(frozen=True)
class ConnectRequest:
    level: Level
    # What the reader selected, and the paper it is from.
    passage: str
    page_number: int
    title: str
    papers: Sequence[SourcePaper]
    excerpts: Sequence[Excerpt]


class Connection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The number of the sentence that shows it.
    sentence: int
    relation: Relation
    note: str = ""


class ConnectDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    connections: list[Connection] = Field(default_factory=list)


@dataclass(frozen=True)
class FindClaimsRequest:
    """Which sentences of the researcher's own draft say something that needs a source."""

    # Each with its number in the draft. Always in order; a long draft comes in parts.
    sentences: Sequence[tuple[int, str]]


class FoundClaim(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sentence: int
    # The sentence whose citation covers the claim: itself, an earlier one, or 0 for none.
    cited_in: int = 0
    # Other words that a paper would say this in, to find passages that share none with it.
    look_for: str = ""


class NoSourceNeeded(StrEnum):
    """Why a sentence of a draft is not checked."""

    OWN = "own"  # what the authors did or found themselves
    OPINION = "opinion"  # also motivation, questions, and what the draft says about itself
    KNOWN = "known"  # what every reader takes as given
    NAMES = "names"  # only names a method, tool or dataset that was used


class LeftOutSentence(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sentence: int
    why: NoSourceNeeded


class ClaimsDraft(BaseModel):
    """Every sentence is in one of the two, so that one that was passed over is noticed."""

    model_config = ConfigDict(extra="forbid")

    claims: list[FoundClaim] = Field(default_factory=list)
    left_out: list[LeftOutSentence] = Field(default_factory=list)


@dataclass(frozen=True)
class DraftClaim:
    """A claim with what the library's papers say near it."""

    text: str
    # The papers it cites, by number. Empty when it cites none that is in the library.
    cites: Sequence[int]
    excerpts: Sequence[Excerpt]
    # The sentence before it, or the one whose citation covers it.
    context: str = ""


@dataclass(frozen=True)
class CheckClaimsRequest:
    papers: Sequence[SourcePaper]
    claims: Sequence[DraftClaim]


class Stance(StrEnum):
    SUPPORTS = "supports"
    DIFFERS = "differs"


class ClaimEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The number of the sentence.
    sentence: int
    stance: Stance


class ClaimCheck(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The claim's number in the request (1-based).
    claim: int
    note: str = ""
    # The sentences that settle it, best first. Empty when none does.
    evidence: list[ClaimEvidence] = Field(default_factory=list)


class ClaimChecksDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    checks: list[ClaimCheck] = Field(default_factory=list)


@dataclass(frozen=True)
class MapCandidate:
    """A paper a search service returned for a reading-map topic."""

    title: str
    authors: Sequence[str]
    year: int | None
    abstract: str
    citation_count: int | None = None
    # How many of the closest matches on the topic cite it (reading maps).
    cited_here: int = 0


@dataclass(frozen=True)
class ReadingMapRequest:
    topic: str
    # Real records from Semantic Scholar, OpenAlex or arXiv. The model may only pick from these.
    candidates: Sequence[MapCandidate]
    count: int
    level: Level


class MapPick(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The candidate's number in the list the model was shown (1-based).
    number: int
    reason: str = ""


class ReadingMapDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # Picked candidates, in the order to read them.
    picks: list[MapPick] = Field(default_factory=list)


@dataclass(frozen=True)
class ReviewPlanRequest:
    """Turn a research question into database searches and rules for what belongs."""

    question: str


class ReviewPlanDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # Short keyword searches, each wording the question differently.
    queries: list[str] = Field(default_factory=list)
    # What a paper must be about to belong in the review.
    criteria: list[str] = Field(default_factory=list)


@dataclass(frozen=True)
class ScreenRequest:
    question: str
    criteria: Sequence[str]
    # Real records found by the searches, judged on their title and abstract.
    candidates: Sequence[MapCandidate]
    # Judge them with the strongest model, not the quick one that goes through everything first.
    closely: bool = False


class PaperRating(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The candidate's number in the list the model was shown (1-based).
    number: int
    # 0 (nothing to do with the question) to 10 (answers it directly).
    score: int
    reason: str = ""
    # A sentence copied from the abstract that shows it. Dropped if it isn't in the abstract.
    quote: str = ""


class ScreenDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ratings: list[PaperRating] = Field(default_factory=list)
    # A smaller model's first ratings: the strongest papers are worth rating again ``closely``.
    # Not something a model is asked for.
    first_pass: bool = False


@dataclass(frozen=True)
class ThemeRequest:
    """Group a review's relevant papers into the strands of work in the field."""

    question: str
    # The papers rated relevant, each with the screening note as its abstract.
    papers: Sequence[MapCandidate]


class Theme(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    summary: str = ""
    # The papers in it, by their number in the list the model was shown (1-based).
    numbers: list[int] = Field(default_factory=list)


class ThemeDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    themes: list[Theme] = Field(default_factory=list)


class AIProviderError(RuntimeError):
    """The model call failed or returned something unusable."""


class AIRefusedError(AIProviderError):
    """The model declined the request."""


class AILimitError(AIProviderError):
    """The person has used what their plan includes. The message is shown to them."""


# What a model can keep in its cache between questions.
type Kept = PaperContext | ListContext | FolderContext


class Explainer(Protocol):
    @property
    def name(self) -> str: ...

    async def explain(self, paper: PaperContext, request: ExplainRequest) -> ExplainDraft: ...

    async def chat(self, paper: PaperContext, request: ChatRequest) -> ChatDraft: ...

    async def digest(self, paper: PaperContext, request: DigestRequest) -> str: ...

    async def keep_ready(self, saved_as: str, load: Callable[[], Awaitable[Kept]]) -> None:
        """The reader still has the paper, review, map or folder open: keep it quick to ask about.
        Called every minute, so it must cost nothing unless there is something to keep.
        ``saved_as``: the paper's id, or the ``saved_as`` of a list or folder."""
        ...

    async def cite(self, paper: PaperContext, request: CiteRequest) -> CiteDraft: ...

    async def find_evidence(
        self, paper: PaperContext, request: EvidenceRequest
    ) -> EvidenceDraft: ...

    def evidence_cost(self, paper: PaperContext, request: EvidenceRequest) -> float | None:
        """About what ``find_evidence`` would cost in dollars: 0 where nobody is billed for it, and
        None where the price is not known."""
        ...

    async def structured_summary(
        self, paper: PaperContext, request: SummaryRequest
    ) -> SummaryDraft: ...

    async def compare_take(self, paper: PaperContext, request: CompareRequest) -> CompareDraft: ...

    async def prerequisites(self, paper: PaperContext, request: PrereqRequest) -> PrereqDraft: ...

    async def teach(self, paper_id: str, request: ConceptRequest) -> ConceptDraft: ...

    async def list_chat(self, listed: ListContext, request: ListChatRequest) -> ListChatDraft: ...

    async def ask_folder(self, folder: FolderContext, request: FolderRequest) -> FolderDraft: ...

    # Not used by any chat for now (see app.services.organizer).
    async def organize(self, request: OrganizeRequest) -> OrganizeDraft: ...

    async def connect(self, paper_id: str, request: ConnectRequest) -> ConnectDraft: ...

    async def find_claims(self, request: FindClaimsRequest) -> ClaimsDraft: ...

    async def check_claims(self, request: CheckClaimsRequest) -> ClaimChecksDraft: ...

    async def reading_map(self, request: ReadingMapRequest) -> ReadingMapDraft: ...

    async def plan_review(self, request: ReviewPlanRequest) -> ReviewPlanDraft: ...

    async def screen_papers(self, request: ScreenRequest) -> ScreenDraft: ...

    async def map_themes(self, request: ThemeRequest) -> ThemeDraft: ...
