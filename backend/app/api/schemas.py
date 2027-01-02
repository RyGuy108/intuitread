from datetime import datetime
from typing import Annotated, Any, Literal, Self

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)

from app.ai.base import (
    KeyTerm,
    Level,
    PaperRating,
    PaperSuggestion,
    Relation,
    ResearchTopic,
    SummaryPoint,
    TakePoint,
    Target,
    Theme,
)
from app.ai.hosted_models import Effort, Provider
from app.ai.savings import Saving
from app.domain.venue import proceedings_volume, tidy_venue
from app.services.concepts import Lesson
from app.services.library_search import Meaning, PassageKind
from app.services.manuscript_check import CheckedClaim, Verdict
from app.services.paper_check import CheckedPaper
from app.services.reading_map import MapProgress
from app.services.take_comparison import CheckedPoint, TakeComparison

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


# Papers saved before venue names were tidied are tidied as they are read.
Venue = Annotated[str | None, AfterValidator(lambda v: tidy_venue(v) or None if v else None)]


class ORM(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class FolderOut(ORM):
    id: str
    name: str
    parent_id: str | None
    topic: str | None = None
    # The team that a workspace is for. Null for one's own.
    team_id: str | None = None
    created_at: datetime


class FolderCreate(BaseModel):
    name: Name
    parent_id: str | None = None


class FolderUpdate(BaseModel):
    name: Name | None = None
    parent_id: str | None = None
    move_to_root: bool = False
    # What its papers are read for. Null goes back to the folder's name; "" is no topic.
    topic: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)] | None = None


class PaperTopicOut(BaseModel):
    """What the Guide and summary would be written for now. Null: no topic."""

    topic: ResearchTopic | None


class LinkedPaperOut(BaseModel):
    """A paper that a saved website links to. ``link`` is what adds it to the library."""

    label: str
    link: str
    arxiv_id: str | None = None
    doi: str | None = None


class WebLinkOut(ORM):
    id: str
    url: str
    title: str | None
    site: str | None
    description: str
    note: str
    papers: list[LinkedPaperOut]
    status: Literal["pending", "read", "failed"]
    folder_id: str | None
    created_at: datetime


class SavedWebLinkOut(WebLinkOut):
    # True when nothing was added because the folder had this page: it is the one returned.
    already_saved: bool = False


Note = Annotated[str, StringConstraints(strip_whitespace=True, max_length=5000)]


class WebLinkCreate(BaseModel):
    url: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
    folder_id: str | None = None
    note: Note = ""


class WebLinkUpdate(BaseModel):
    title: (
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
        | None
    ) = None
    note: Note | None = None
    folder_id: str | None = None
    move_to_root: bool = False


class PaperResourceOut(BaseModel):
    """A repository, dataset or model that goes with a paper."""

    url: str
    name: str
    kind: Literal["code", "dataset", "model", "other"]
    site: str
    # "own" when the paper seems to call it its authors', "mentioned", "cited" when it is only in
    # the references, or "added" by the reader.
    role: Literal["own", "mentioned", "cited", "added"]
    page_number: int | None = None
    # The paper's sentence with the link, or "".
    quote: str = ""


class PaperResourceIn(BaseModel):
    url: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]


class LanguageOut(BaseModel):
    name: str
    lines: int


class CodebaseOut(BaseModel):
    """What was read of a repository."""

    commit: str
    read_at: datetime
    # The start of its README, or "".
    about: str
    license: str
    languages: list[LanguageOut]
    files: int
    # It is so large that some of its code was left out.
    partial: bool


class RepositoryOut(BaseModel):
    url: str
    name: str
    site: str
    role: Literal["own", "mentioned", "cited", "added"]
    # None until its code is read.
    code: CodebaseOut | None


class CodeMatchOut(BaseModel):
    """A function, class or script that shares words with the paper."""

    url: str
    repository: str
    path: str
    name: str
    line: int
    end_line: int
    # The words of the paper it has too.
    shared: list[str]
    snippet: str
    # The snippet is only its start.
    cut: bool
    # The same lines on the repository's own site.
    address: str


class CodePlaceOut(BaseModel):
    """A section of the paper and the code that may belong to it."""

    title: str
    page: int
    matches: list[CodeMatchOut]


class CodeReadIn(BaseModel):
    url: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]
    # Read it again, to have what changed since.
    again: bool = False


class OutlineItem(BaseModel):
    title: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]
    page: Annotated[int, Field(ge=1)]


class CodePlacesIn(BaseModel):
    outline: Annotated[list[OutlineItem], Field(max_length=200)]


class CodeFindIn(BaseModel):
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=8000)]


class PaperCodeOut(BaseModel):
    """The repositories one of several papers links to."""

    paper_id: str
    title: str
    repositories: list[RepositoryOut]


class PaperSummaryOut(ORM):
    id: str
    title: str
    authors: list[str]
    year: int | None
    venue: Venue
    folder_id: str | None
    page_count: int
    doi: str | None
    arxiv_id: str | None
    source_url: str | None
    published_url: str | None
    volume: str | None
    issue: str | None
    page_range: str | None
    publisher: str | None
    entry_type: str | None
    cite_key: str | None
    details_source: str | None
    reading_status: str
    last_opened_at: datetime | None
    last_page: int | None
    # Why the reader saved it, or "".
    saved_note: str
    created_at: datetime
    updated_at: datetime

    @model_validator(mode="after")
    def with_volume(self) -> "PaperSummaryOut":
        """Conference papers saved before their volume was looked up."""
        if self.volume is None and not self.doi and self.details_source != "manual":
            self.volume = proceedings_volume(self.venue, self.year)
        return self


class PaperOut(PaperSummaryOut):
    abstract: str | None
    summary: str


class PapersToCiteIn(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=5_000)


class AddedPaperOut(PaperOut):
    # True when nothing was added because the library had this paper: it is the one returned.
    already_in_library: bool = False
    # Its authors, year and venue are still being looked up; read the paper again shortly.
    details_pending: bool = False


class PaperCopyIn(BaseModel):
    folder_id: str


class DuplicateCopyOut(BaseModel):
    """One copy of a paper the library has more than once, with how much work is in it."""

    paper: PaperSummaryOut
    highlights: int
    margin_notes: int
    messages: int
    has_summary: bool


class DuplicateGroupOut(BaseModel):
    copies: list[DuplicateCopyOut]


class MergeIn(BaseModel):
    keep_id: str
    # Copies to delete once their notes, highlights, chat and progress are on ``keep_id``.
    merge_ids: list[str] = Field(min_length=1, max_length=50)


class PageTextOut(BaseModel):
    page_number: int
    text: str


class PaperTextOut(BaseModel):
    paper_id: str
    page_count: int
    pages: list[PageTextOut]


class PaperImport(BaseModel):
    link: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=1000)]
    folder_id: str | None = None
    # Add it even when the library has it already.
    allow_duplicate: bool = False


ReadingStatus = Literal["not_started", "in_progress", "read"]


EntryType = Literal[
    "article-journal",
    "paper-conference",
    "article",
    "chapter",
    "book",
    "thesis",
    "report",
    "dataset",
    "webpage",
]
DetailsSource = Literal["crossref", "arxiv", "openalex", "zotero", "pdf", "manual"]
Short = Annotated[str, StringConstraints(strip_whitespace=True, max_length=50)]
Long = Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)]
# Fields a reader may clear: sent as null or "" they are emptied, left out they stay as they are.
DETAIL_FIELDS = (
    "year",
    "venue",
    "doi",
    "arxiv_id",
    "published_url",
    "volume",
    "issue",
    "page_range",
    "publisher",
    "entry_type",
    "cite_key",
)


class DetailsUpdate(BaseModel):
    """Corrected citation details. What is left out stays as it is."""

    title: (
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
        | None
    ) = None
    authors: list[Long] | None = Field(default=None, max_length=5000)
    year: int | None = Field(default=None, ge=1000, le=2200)
    venue: Long | None = None
    doi: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)] | None = None
    arxiv_id: Short | None = None
    # The publisher's page for the paper, when it has no DOI (NeurIPS, ICLR, ICML).
    published_url: (
        Annotated[
            str,
            StringConstraints(strip_whitespace=True, max_length=1000, pattern=r"^(https?://\S+)?$"),
        ]
        | None
    ) = None
    volume: Short | None = None
    issue: Short | None = None
    page_range: Short | None = None
    publisher: Long | None = None
    entry_type: EntryType | None = None
    # A BibTeX key of the reader's own, e.g. "vaswani2017attention".
    cite_key: (
        Annotated[
            str,
            StringConstraints(
                strip_whitespace=True, max_length=120, pattern=r"^[A-Za-z0-9_:.+/\-]*$"
            ),
        ]
        | None
    ) = None
    # Where the details being saved came from; "manual" when the reader typed or changed them.
    details_source: DetailsSource | None = None


class PaperUpdate(DetailsUpdate):
    summary: Annotated[str, StringConstraints(max_length=100_000)] | None = None
    # What the summary was written over. When none of these is what is saved now, it was changed
    # elsewhere meanwhile, and the new text is refused rather than put over it.
    summary_over: Annotated[list[str], Field(max_length=5)] | None = None
    saved_note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)] | None = (
        None
    )
    folder_id: str | None = None
    move_to_root: bool = False
    reading_status: ReadingStatus | None = None


class DetailsLookupIn(BaseModel):
    """A DOI, an arXiv ID or link, or a title to look up. Empty: work it out from the PDF."""

    query: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)] = ""


class PaperDetailsOut(BaseModel):
    """A record found for a paper, for the reader to check before it replaces the saved one."""

    title: str
    authors: list[str]
    year: int | None
    venue: Venue
    doi: str | None
    arxiv_id: str | None
    published_url: str | None
    volume: str | None
    issue: str | None
    page_range: str | None
    publisher: str | None
    entry_type: str | None
    source: str | None


class OutsideSourceFields(DetailsUpdate):
    # Where it is read, cited when there is no DOI.
    source_url: (
        Annotated[
            str,
            StringConstraints(strip_whitespace=True, max_length=1000, pattern=r"^(https?://\S+)?$"),
        ]
        | None
    ) = None


class OutsideSourceCreate(OutsideSourceFields):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


class OutsideSourceOut(ORM):
    """A work cited in a notebook that is not in the library."""

    id: str
    title: str
    authors: list[str]
    year: int | None
    venue: Venue
    doi: str | None
    arxiv_id: str | None
    source_url: str | None
    published_url: str | None
    volume: str | None
    issue: str | None
    page_range: str | None
    publisher: str | None
    entry_type: str | None
    cite_key: str | None
    details_source: str | None
    created_at: datetime


class RetractionOut(BaseModel):
    """Whether a paper or an outside source was retracted."""

    paper_id: str | None = None
    source_id: str | None = None
    # Null, as is the date, when it could not be checked. That never means that it is fine.
    retracted: bool | None
    checked_at: datetime | None
    # False without a DOI or an arXiv ID to look it up by.
    can_check: bool


class RetractionsOut(BaseModel):
    works: list[RetractionOut]
    # Some are being checked now: ask again in a moment.
    checking: bool


class SourceLookupIn(BaseModel):
    """A web address, a DOI, an arXiv ID or a title."""

    query: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]


class SourceDetailsOut(PaperDetailsOut):
    """What was found, for the reader to check. The title is empty when a page can't be read."""

    source_url: str | None = None


class ReaderNoteOut(BaseModel):
    """A highlight or a margin note, as it is listed beside a notebook."""

    id: str
    kind: Literal["highlight", "margin"]
    paper_id: str
    page_number: int
    # The highlighted words; "" for a margin note.
    quote: str
    # What the reader wrote; "" for a highlight without a note.
    text: str
    color: str | None
    tags: list[str]
    created_at: datetime
    updated_at: datetime


NotebookTitle = Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)]


class NotebookCreate(BaseModel):
    title: NotebookTitle = ""
    folder_id: str | None = None


class NotebookUpdate(BaseModel):
    title: NotebookTitle | None = None
    # Null takes it out of its folder; left out, it stays where it is.
    folder_id: str | None = None
    pin_question: bool | None = None
    numbered: bool | None = None


class NotebookContent(BaseModel):
    content: dict[str, Any]
    # The revision that this was written over.
    revision: int = Field(ge=0)
    # Only what links know its headings by is new: it was not written in now.
    unwritten: bool = False


class NotebookSummaryOut(ORM):
    id: str
    title: str
    folder_id: str | None
    pin_question: bool
    numbered: bool
    excerpt: str
    words: int
    revision: int
    created_at: datetime
    updated_at: datetime


class NotebookOut(NotebookSummaryOut):
    content: dict[str, Any]


class TrashedNotebookOut(NotebookSummaryOut):
    deleted_at: datetime
    # When it is deleted for good.
    ends_at: datetime


class NotebookVersionOut(ORM):
    id: str
    name: str
    words: int
    written_at: datetime


class NotebookVersionContentOut(NotebookVersionOut):
    content: dict[str, Any]


class NotebookVersionName(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)]


class CommentPlace(BaseModel):
    """The words of a notebook that a comment is about, and some of what is around them."""

    quote: str = Field(min_length=1, max_length=2_000)
    before: str = Field(default="", max_length=80)
    after: str = Field(default="", max_length=80)


CommentBody = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4_000)
]


class NotebookCommentIn(BaseModel):
    """On some words, or a reply in a thread."""

    body: CommentBody
    place: CommentPlace | None = None
    thread_id: str | None = None

    @model_validator(mode="after")
    def one_of_both(self) -> Self:
        if (self.place is None) == (self.thread_id is None):
            raise ValueError("A comment is either on some words or a reply.")
        return self


class NotebookCommentUpdate(BaseModel):
    resolved: bool | None = None
    place: CommentPlace | None = None


class NotebookCommentOut(ORM):
    id: str
    thread_id: str | None
    quote: str
    before: str
    after: str
    body: str
    # Empty when the notebook's owner wrote it.
    author: str
    created_at: datetime
    resolved_at: datetime | None


class NotebookShareIn(BaseModel):
    expires_at: AwareDatetime


class NotebookShareOut(BaseModel):
    # Whether others can reach this copy of the app at all.
    available: bool
    # Null while there is no link that works.
    expires_at: datetime | None
    # Only when it was just made.
    link: str | None = None


class SharedCommentIn(NotebookCommentIn):
    """From someone who came by a link."""

    name: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80, pattern=r"^.+$")
    ]


class SharedCommentOut(ORM):
    id: str
    thread_id: str | None
    quote: str
    before: str
    after: str
    body: str
    author: str
    created_at: datetime


class SharedNotebookOut(BaseModel):
    """All that someone with the link is told (app.services.notebook_sharing)."""

    title: str
    numbered: bool
    content: dict[str, Any]
    # What is cited, by the names that the content has for it.
    works: dict[str, dict[str, Any]]
    comments: list[SharedCommentOut]
    expires_at: datetime


class NotebookImageOut(ORM):
    id: str


class OwnFigureOut(NotebookImageOut):
    caption: str
    folder_id: str | None
    created_at: datetime


class OwnFigureUpdate(BaseModel):
    """What is left out stays as it is."""

    caption: str | None = Field(default=None, max_length=2000)
    folder_id: str | None = None


class NotebookUseOut(ORM):
    """A place in a notebook where something from a paper is used."""

    notebook_id: str
    notebook_title: str
    # Which of the notebook's passages, figures and citations it is, counted from 0.
    at: int
    # The highlight or margin note it came from. Null for words sent straight from the PDF.
    note_id: str | None
    page: int | None
    quote: str
    label: str
    # The sentence the reader wrote there; "" where the passage stands by itself.
    sentence: str


class NotebookHeadingOut(ORM):
    text: str
    level: int
    # What links know it by, once there is one.
    anchor: str | None


class NotebookPlaceOut(BaseModel):
    """What can be linked to."""

    notebook_id: str
    title: str
    # It is in the trash. What links to it says so.
    deleted: bool
    # In the order they are read, the empty ones too.
    headings: list[NotebookHeadingOut]


class LinkedFromOut(ORM):
    """A sentence in another notebook that links to this one."""

    notebook_id: str
    notebook_title: str
    at: int
    block: int
    sentence: str


class NotebookFindIn(BaseModel):
    """Words to look for, or what is being written."""

    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=5_000)]
    # Look in the notebooks of all research, not only of this notebook's own.
    everywhere: bool = False


class NotebookPassageOut(BaseModel):
    """A part of another notebook, as it stands there with its citations."""

    notebook_id: str
    notebook_title: str
    # Which of that notebook's blocks it is in, counted from 0.
    at: int
    text: str
    content: list[dict[str, Any]]


class NotebookMatchOut(BaseModel):
    """A part of a notebook that has the words that were looked for."""

    # Which of that notebook's blocks it is in, counted from 0.
    at: int
    parts: list["PassagePart"]
    cut_start: bool
    cut_end: bool
    text: str
    content: list[dict[str, Any]]


class NotebookMatchesOut(BaseModel):
    notebook_id: str
    notebook_title: str
    matches: list[NotebookMatchOut]
    # How many there are, of which the first are sent.
    total: int


class AIUseOut(BaseModel):
    """What AI was asked to do of one kind, how often and when."""

    # app.ai.base.Task
    task: str
    times: int
    models: list[str]
    first: datetime
    last: datetime


class NotebookAIUseOut(BaseModel):
    """What AI was used for around a notebook, for a record of how it was written."""

    # On the papers that the notebook cites.
    papers: list[AIUseOut]
    # Not on any one paper, such as a literature review, since the notebook was started.
    elsewhere: list[AIUseOut]
    # Asked beside this notebook, in the conversation that is kept.
    questions: int
    first_question: datetime | None
    last_question: datetime | None


class NotebookPinOut(ORM):
    notebook_id: str
    note_id: str


class PinsOut(BaseModel):
    """The notes set aside for a notebook, the last one first."""

    note_ids: list[str]


class PaperOpened(BaseModel):
    """The reader opened the paper, or scrolled to another page of it."""

    page: int = Field(default=1, ge=1, le=100_000)


class Rect(BaseModel):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    w: float = Field(gt=0, le=1)
    h: float = Field(gt=0, le=1)


Tag = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]


def _tidy_tags(tags: list[str] | None) -> list[str] | None:
    """Each tag once, however it is capitalized, with single spaces and no # before it."""
    if tags is None:
        return None
    kept: dict[str, str] = {}
    for tag in tags:
        tidy = " ".join(tag.lstrip("#").split())
        if tidy:
            kept.setdefault(tidy.casefold(), tidy)
    return list(kept.values())


Tags = Annotated[list[Tag], Field(max_length=20), AfterValidator(_tidy_tags)]


class NoteTags(BaseModel):
    """The tags someone set up for their notes."""

    tags: Annotated[list[Tag], Field(max_length=50), AfterValidator(_tidy_tags)]


class HighlightCreate(BaseModel):
    page_number: int = Field(ge=1)
    # Empty when the highlight was made in the text view; the PDF view then finds the quote.
    rects: list[Rect] = Field(default_factory=list, max_length=200)
    quote: Annotated[str, StringConstraints(min_length=1, max_length=20_000)]
    note: Annotated[str, StringConstraints(max_length=20_000)] = ""
    color: Annotated[str, StringConstraints(pattern=r"^(yellow|green|blue|pink)$")] = "yellow"
    tags: Tags = Field(default_factory=list)


class HighlightUpdate(BaseModel):
    note: Annotated[str, StringConstraints(max_length=20_000)] | None = None
    color: Annotated[str, StringConstraints(pattern=r"^(yellow|green|blue|pink)$")] | None = None
    tags: Tags | None = None


class HighlightOut(ORM):
    id: str
    paper_id: str
    page_number: int
    rects: list[Rect]
    quote: str
    note: str
    color: str
    tags: list[str]
    created_at: datetime
    updated_at: datetime


class MarginNoteCreate(BaseModel):
    page_number: int = Field(ge=1)
    y: float = Field(ge=0, le=1)
    text: Annotated[str, StringConstraints(min_length=1, max_length=20_000)]
    tags: Tags = Field(default_factory=list)


class MarginNoteUpdate(BaseModel):
    text: Annotated[str, StringConstraints(min_length=1, max_length=20_000)] | None = None
    y: float | None = Field(default=None, ge=0, le=1)
    tags: Tags | None = None


class MarginNoteOut(ORM):
    id: str
    paper_id: str
    page_number: int
    y: float
    text: str
    tags: list[str]
    created_at: datetime
    updated_at: datetime


class CitationOut(BaseModel):
    quote: str
    page_number: int
    # The page the quote ends on, when it runs over a page break.
    page_end: int | None = None


class ExplainIn(BaseModel):
    target: Target
    level: Level = Level.UNDERGRAD
    page_number: int | None = Field(default=None, ge=1)
    text: Annotated[str, StringConstraints(max_length=20_000)] | None = None
    image_base64: Annotated[str, StringConstraints(max_length=8_000_000)] | None = None
    # Add the request and the explanation to the paper's chat (and its memory file).
    save_to_chat: bool = False
    # Shown in the chat above the request, e.g. "Selection" or "Equation".
    label: Annotated[str, StringConstraints(strip_whitespace=True, max_length=80)] | None = None
    # Ask something specific about the region instead of asking for a general explanation.
    question: (
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4_000)]
        | None
    ) = None
    # Answer with the strongest model.
    hard: bool = False


class KeyTermOut(BaseModel):
    term: str
    meaning: str


def _as_shown(extra: dict[str, Any]) -> dict[str, Any]:
    """What it takes to make the changes proposed in a chat, and to undo them, stays on the
    server."""
    if proposal := extra.get("proposal"):
        steps = [
            {key: step[key] for key in ("id", "text", "needs")}
            | {"items": [{k: i[k] for k in ("id", "title", "where")} for i in step["items"]]}
            for step in proposal["steps"]
        ]
        extra = {**extra, "proposal": {**proposal, "steps": steps}}
    changes = extra.get("changes")
    if not changes or "undo" not in changes:
        return extra
    shown = {key: value for key, value in changes.items() if key != "undo"}
    return {**extra, "changes": {**shown, "can_undo": bool(changes["undo"])}}


Extra = Annotated[dict[str, Any], AfterValidator(_as_shown)]


class ChatMessageOut(ORM):
    id: str
    role: str
    kind: str
    content: str
    citations: list[dict[str, Any]]
    extra: Extra
    created_at: datetime


class ExplainOut(BaseModel):
    explanation: str
    key_terms: list[KeyTermOut]
    citations: list[CitationOut]
    unverified_quotes: int
    provider: str
    level: Level
    # The request and answer as saved in the chat, when save_to_chat was set.
    messages: list[ChatMessageOut] = Field(default_factory=list)


class ListChatIn(BaseModel):
    question: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4_000)
    ]
    level: Level = Level.UNDERGRAD


class FolderAskIn(ListChatIn):
    # Asked with a button that says so, so the AI need not find out.
    organize: bool = False


class NotebookAskIn(ListChatIn):
    # What is selected in the notebook, and the paragraph the caret is in.
    selection: Annotated[str, StringConstraints(strip_whitespace=True, max_length=8_000)] = ""
    paragraph: Annotated[str, StringConstraints(strip_whitespace=True, max_length=8_000)] = ""


class ListQuoteOut(BaseModel):
    quote: str
    # The listed paper whose abstract it is from. In a folder's chat, the paper it is in.
    paper_id: str
    # The rest only in a folder's chat, where the nth quote is what "cite:<n>" in the answer
    # leads to. The first page it is on, and the last when it runs over a page break.
    page_number: int | None = None
    page_end: int | None = None
    # Whose words these are: the paper's, or those of a note, a highlight or a summary.
    kind: PassageKind = PassageKind.TEXT
    # What the reader noted on the highlight.
    note: str = ""


class ConnectIn(BaseModel):
    """What the reader selected in a paper."""

    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=5_000)]
    page_number: int = Field(ge=1)
    level: Level = Level.UNDERGRAD


class SourceSearchIn(BaseModel):
    """A sentence of the reader's own that needs a source, and the folder of what they write: the
    source is looked for in the same research."""

    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=5_000)]
    folder_id: str | None = None


class ConnectedPassage(BaseModel):
    """A passage of another paper, or of the reader's notes on it."""

    paper_id: str
    title: str
    authors: list[str]
    year: int | None
    page_number: int | None
    page_end: int | None
    quote: str
    kind: PassageKind
    note: str


class NearbyOut(BaseModel):
    # How many other papers the library holds.
    searched: int
    passages: list[ConnectedPassage]


class ConnectionOut(BaseModel):
    relation: Relation
    # The AI's one sentence on how the passage bears on the one selected.
    note: str
    passage: ConnectedPassage


ReferenceText = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=3_000)
]


class ReferenceTextIn(BaseModel):
    """An entry of a reference list, as the paper prints it."""

    reference: ReferenceText


class ReferencesIn(BaseModel):
    references: list[ReferenceText] = Field(max_length=1_500)


class TeamNotesOut(BaseModel):
    """Notes that teammates have shared on a work."""

    team_paper_id: str
    folder_id: str
    team_name: str
    names: list[str]
    notes: int


class KnownReferenceOut(BaseModel):
    """What the library knows of a cited work."""

    # The library's copy of it, how far the reader got, and why they saved it.
    paper_id: str | None
    reading_status: ReadingStatus | None
    saved_note: str
    # How many of the other papers in the library cite it.
    cited_by: int
    team_notes: list[TeamNotesOut] = []


class CitedClaimIn(ReferenceTextIn):
    """A citation: the entry it points at, and where it stands. Either lines of the page around it
    (``context``, with the citation starting at ``at``), or the sentence itself (``claim``)."""

    context: Annotated[str, StringConstraints(max_length=20_000)] = ""
    at: int = Field(default=0, ge=0)
    claim: Annotated[str, StringConstraints(strip_whitespace=True, max_length=2_000)] = ""

    @model_validator(mode="after")
    def says_where(self) -> "CitedClaimIn":
        if not self.claim and not self.context.strip():
            raise ValueError("give the claim or the text around the citation")
        return self


class WantedWorkOut(BaseModel):
    """A work that papers cite."""

    title: str
    byline: str
    year: int | None
    # The entry as one of them prints it.
    reference: str
    cited_by: list[str]


class SentenceIn(BaseModel):
    """Words of a paper, and the page they start on."""

    quote: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=20_000)]
    page: int = Field(ge=1, le=100_000)


class CitedWorkOut(BaseModel):
    """A passage of the cited paper, and the works it takes its own claim from."""

    passage: ConnectedPassage
    cites: list[WantedWorkOut]


class CitedPaperOut(BaseModel):
    id: str
    title: str
    authors: list[str]
    year: int | None
    # False for a scan, which can't be searched.
    has_text: bool


class CitedPassageOut(BaseModel):
    claim: str
    # What the reference list calls the work.
    title: str
    reference: str
    # Null when the library does not have it.
    paper: CitedPaperOut | None = None
    # The passages closest in wording, best first. Empty when none is close.
    passages: list[CitedWorkOut] = []
    # How the paper begins, when none is close.
    opening: str = ""


class OftenCitedOut(BaseModel):
    papers: int
    # Papers whose reference list could be read.
    with_references: int
    total: int
    works: list[WantedWorkOut]


class ListMessageOut(BaseModel):
    """A message in the chat of a literature review, a reading map or a folder."""

    id: str
    role: str
    # Markdown, where a listed paper is a link to "paper:<its id>".
    content: str
    quotes: list[ListQuoteOut]
    # Papers suggested from outside the list, each found in a paper database.
    papers: list[CheckedPaper]
    extra: Extra
    created_at: datetime


class ChangesChosenIn(BaseModel):
    """The IDs of the proposed steps and items that the reader ticked."""

    chosen: list[Annotated[str, StringConstraints(max_length=20)]] = Field(
        min_length=1, max_length=5_000
    )


class ChangesUndoneOut(BaseModel):
    # What was left as it is, and why.
    kept: list[str]


class AnswerEvent(BaseModel):
    """One line of a streamed answer: exactly one of searching, doing, text, points, quotes,
    result and error."""

    # The searches being run before the answer is written.
    searching: list[str] | None = None
    # What is being done in the library, when the reader asked for changes.
    doing: str | None = None
    text: str | None = None
    # The text replaces what was sent before: another model took over and began again.
    restart: bool = False
    # The points of a comparison finished so far, all of them each time.
    points: list[CheckedPoint] | None = None
    # The paper's sentences found so far, all of them each time.
    quotes: list[CitationOut] | None = None
    result: (
        ExplainOut | list[ChatMessageOut] | list[ListMessageOut] | TakeComparison | Lesson | None
    ) = None
    error: str | None = None
    status: int | None = None


class Attachment(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
    text: Annotated[str, StringConstraints(max_length=60_000)]


class ChatIn(BaseModel):
    question: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4_000)
    ]
    level: Level = Level.UNDERGRAD
    focus_text: Annotated[str, StringConstraints(max_length=20_000)] | None = None
    # Let the answer bring in other papers and outside knowledge. Off by default: answers come
    # from the open paper only.
    outside: bool = False
    # Answer with the strongest model.
    hard: bool = False
    # A new answer, even if this very question was answered before.
    fresh: bool = False
    # Documents attached to this question (their text, extracted in the browser).
    attachments: list[Attachment] = Field(default_factory=list, max_length=5)


class CiteIn(BaseModel):
    question: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1_000)
    ]
    # As in ChatIn.
    fresh: bool = False


EvidenceQuestions = Annotated[
    list[Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]],
    Field(min_length=1, max_length=6),
]


class EvidenceIn(BaseModel):
    """One paper's row of an evidence table in a notebook."""

    questions: EvidenceQuestions


class EvidenceCellOut(BaseModel):
    """The answer to one question. ``not_reported``: the paper does not say. ``not_found``: there
    was an answer, but its quote is not in the paper, so neither is shown."""

    state: Literal["found", "not_reported", "not_found", "failed"]
    answer: str = ""
    quote: str | None = None
    page_number: int | None = None
    page_end: int | None = None


class EvidenceRowIn(EvidenceIn):
    paper_id: str


class EvidenceEstimateIn(BaseModel):
    rows: list[EvidenceRowIn] = Field(min_length=1, max_length=200)


class EvidenceEstimateOut(BaseModel):
    """0 where nobody is billed, and null where the price is not known."""

    credits: float | None


class PaperPassageOut(BaseModel):
    """A passage of the open paper that shares words with a question. No AI chose it."""

    page_number: int
    text: str


class TakeIn(BaseModel):
    """What the reader understood of the paper, in their own words."""

    take: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=20_000)]
    level: Level = Level.UNDERGRAD


class ConceptIn(BaseModel):
    """A term or idea the reader wants taught, from anywhere in the app's text on a paper."""

    term: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
    level: Level = Level.UNDERGRAD
    # What they have read about it, and the text around it.
    meaning: Annotated[str, StringConstraints(strip_whitespace=True, max_length=3_000)] = ""
    context: Annotated[str, StringConstraints(strip_whitespace=True, max_length=3_000)] = ""
    # The usual explanation did not help.
    simpler: bool = False


class SummaryIn(BaseModel):
    level: Level = Level.UNDERGRAD
    # Skip the cheaper model that writes first drafts, where one does.
    deeper: bool = False


class MemoryOut(BaseModel):
    markdown: str
    notes: str
    # IntuitRead's own reading notes on the paper, written once something is asked about it.
    reading_notes: str = ""


class PrepOut(BaseModel):
    state: str  # idle, reading, ready, failed or off
    stages_done: int
    stages_total: int
    stage: str | None
    error: str | None
    # What is being written now, "guide" or "summary", and its step: reading, writing or checking.
    writing: dict[str, str] = {}
    # The paper's authors, year and venue are still being looked up.
    details_pending: bool = False


class MemoryIn(BaseModel):
    notes: Annotated[str, StringConstraints(max_length=20_000)]


class BacklinkOut(BaseModel):
    source_paper_id: str
    source_paper_title: str
    kind: str  # "summary", "highlight" or "margin_note"
    note_id: str | None
    page_number: int | None
    excerpt: str


class TaskCostOut(BaseModel):
    task: str  # app.ai.base.Task
    model: str
    calls: int
    # Null when the model's price is not known.
    credits: float | None
    # Paid for by the reader's ChatGPT plan, so it cost nothing here.
    on_plan: bool = False


class LibraryCostOut(BaseModel):
    """Every paper the AI has worked on since costs began to be counted."""

    papers: int
    credits: float


class PaperCostOut(BaseModel):
    credits: float
    calls: int
    # Calls left out of the cost, because their model's price is not known.
    unpriced_calls: int
    tasks: list[TaskCostOut]
    library: LibraryCostOut
    # Null on a hosted copy, where the reader does not pay the AI's maker.
    usd_per_credit: float | None = None


class AIStatusOut(BaseModel):
    provider: str
    model: str | None
    # With Claude or ChatGPT: the effort, and the model and effort behind "Think harder".
    effort: str | None = None
    strong_model: str | None = None
    hard_effort: str | None = None
    # The savings that are switched on (app.ai.savings).
    savings: list[str] = Field(default_factory=list)
    # Whether a review can be left to run overnight at half the price.
    can_wait: bool = False
    # Which API key pays now, when several are saved.
    paid_by: str | None = None
    # With the reader's own model: how many of the open paper's pages it can read for one answer,
    # when that is not all of them.
    pages_read: int | None = None
    pages_total: int | None = None


class ModelServerIn(BaseModel):
    """A model of the reader's own. ``api_key`` left out keeps the saved key, as long as the
    address is still the one it was saved for; "" removes it."""

    address: str = Field(min_length=1, max_length=500)
    model: str | None = Field(default=None, max_length=300)
    api_key: str | None = Field(default=None, max_length=1_000)
    context_tokens: int | None = Field(default=None, ge=4_096, le=200_000)


class OwnModelIn(ModelServerIn):
    model: str = Field(min_length=1, max_length=300)


class OwnModelOut(BaseModel):
    address: str
    model: str
    # The key itself is never sent back.
    has_key: bool
    context_tokens: int | None
    context_used: int
    vision: bool | None
    # Where paper text goes: "computer", "network" or "internet".
    location: str


class HostedModelOut(BaseModel):
    id: str
    name: str
    note: str
    # US dollars per million tokens read and written; None when the price is not known.
    input_price: float | None
    output_price: float | None


class HostedTuning(BaseModel):
    # Everything about one paper: the Guide, summary, explanations and answers.
    reader_model: str = Field(min_length=1, max_length=200)
    # "Think harder" questions, reading maps and literature reviews.
    strong_model: str = Field(min_length=1, max_length=200)
    effort: Effort


class HostedKeyOut(BaseModel):
    id: str
    name: str
    # Whether it is the one in .env, which can only be changed there.
    env: bool
    pays: bool
    # Why it could not pay when it was last tried.
    problem: str | None


class HostedOut(BaseModel):
    provider: Provider
    label: str
    # Where the key comes from: "app", "env", "plan" for a ChatGPT sign-in, or None without one.
    key_from: str | None
    # Every key that can pay. The keys themselves are never sent back.
    keys: list[HostedKeyOut]
    # Whether the others take over when the one that pays is out of credit. Null until the reader
    # has said.
    use_others: bool | None
    models: list[HostedModelOut]
    # What it is set to, and what IntuitRead (or .env) recommends.
    chosen: HostedTuning
    recommended: HostedTuning
    # The model that writes background notes and rates abstracts first.
    small_model: str


class HostedIn(HostedTuning):
    provider: Provider
    # A key to save beside the others, and what to call it.
    api_key: str | None = Field(default=None, max_length=1_000)
    key_name: str | None = Field(default=None, max_length=60)
    # The id of the key that pays; "new" for the one above. Left out changes nothing.
    paying: str | None = Field(default=None, max_length=40)
    use_others: bool | None = None
    remove_keys: list[str] = Field(default_factory=list, max_length=100)
    # New names, by the key's id.
    rename_keys: dict[str, Annotated[str, Field(max_length=60)]] = Field(
        default_factory=dict, max_length=100
    )


class PlanSignInIn(BaseModel):
    # Sign in with another ChatGPT account than last time.
    new_account: bool = False


class PlanSignInOut(BaseModel):
    # OpenAI's sign-in page.
    url: str


class PlanOut(BaseModel):
    """The reader's ChatGPT plan."""

    # False unless the app is opened on the computer it runs on: OpenAI allows it only there.
    available: bool
    signed_in: bool
    # The account signed in, or the last one.
    email: str | None
    known: bool
    # What came of the last sign-in or sign-out, when the reader should know.
    notice: str | None


class SavingOut(BaseModel):
    """A way to spend less that can be switched on to see how it does."""

    id: str
    number: int
    title: str
    change: str
    try_it: str
    watch_for: str
    on: bool


class SavingsIn(BaseModel):
    on: list[Saving] = Field(max_length=100)


class ModelSettingsOut(BaseModel):
    # False when the server's owner has turned choosing in the app off.
    enabled: bool
    # Whether the reader's own model is the one that answers.
    active: bool
    # What answers when it is not: "anthropic", "chatgpt" (a plan), "openai" (a key)
    # or "demo".
    default_provider: str
    hosted: list[HostedOut]
    plan: PlanOut
    own: OwnModelOut | None
    savings: list[SavingOut]


class ModelFoundOut(BaseModel):
    server: str
    model: str
    models: list[str]
    context_used: int
    vision: bool | None
    location: str


class ModelTrialOut(BaseModel):
    name: str
    passed: bool
    detail: str


class ModelCheckOut(ModelFoundOut):
    trials: list[ModelTrialOut]
    seconds: float


ZoteroUserId = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^\d{1,12}$")]
ZoteroKey = Annotated[str, StringConstraints(strip_whitespace=True, min_length=8, max_length=64)]


class ZoteroCredentials(BaseModel):
    user_id: ZoteroUserId
    api_key: ZoteroKey


class ZoteroCollectionOut(BaseModel):
    key: str
    name: str
    item_count: int


class ZoteroImportRequest(ZoteroCredentials):
    collection_key: (
        Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[A-Z0-9]{8}$")] | None
    ) = None
    collection_name: Name | None = None
    parent_id: str | None = None
    limit: int = Field(default=25, ge=1, le=100)


class ZoteroSkipped(BaseModel):
    title: str
    reason: str


class ZoteroImportOut(BaseModel):
    folder_id: str
    imported: list[PaperSummaryOut]
    skipped: list[ZoteroSkipped]
    # Highlights and notes that came along, also for papers that were in the library before.
    notes: int
    noted_before: int
    left_out: int
    notes_failed: list[str]


class PrereqIn(BaseModel):
    level: Level = Level.UNDERGRAD
    # As in SummaryIn.
    deeper: bool = False


class ReadingMapPreviewIn(BaseModel):
    topic: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=300)]
    count: int = Field(default=5, ge=2, le=12)
    level: Level = Level.UNDERGRAD


class ReadingMapPreviewOut(BaseModel):
    topic: str
    papers: list[CheckedPaper]
    # Papers much of the topic builds on that the AI did not pick, for the reader to add.
    left_out: list[CheckedPaper] = []
    # The search services the candidates came from ("semantic_scholar", "openalex", "arxiv").
    sources: list[str]
    # Services that failed at least one search, and what to do about it for those that said.
    failed: list[str] = []
    problems: dict[str, str] = {}
    # How many records the search returned before the picks.
    candidates: int


class ReadingMapPreviewEvent(BaseModel):
    """One line of the streamed preview: exactly one of progress, preview and error."""

    progress: MapProgress | None = None
    preview: ReadingMapPreviewOut | None = None
    error: str | None = None
    # The status the plain preview would have failed with.
    status: int | None = None


Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40_000)]
ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4_000)]
Line = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]


class ReviewCreate(BaseModel):
    question: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=8, max_length=1_000)
    ]
    year_from: int | None = Field(default=None, ge=1800, le=2100)
    year_to: int | None = Field(default=None, ge=1800, le=2100)
    # quick screens about 60 papers, thorough about 160.
    depth: Literal["quick", "thorough"] = "quick"
    # At half the price, some time within a day (Saving.OVERNIGHT).
    overnight: bool = False
    # The searches to run and the rules for what belongs. Left empty, the AI writes them.
    queries: list[Line] = Field(default_factory=list, max_length=8)
    criteria: list[Line] = Field(default_factory=list, max_length=6)
    # The folder it is for, or null for none.
    folder_id: str | None = None

    @model_validator(mode="after")
    def years_in_order(self) -> "ReviewCreate":
        if self.year_from and self.year_to and self.year_from > self.year_to:
            raise ValueError("the first year is after the last year")
        return self


# About 25,000 words.
MAX_DRAFT_CHARS = 160_000


class ManuscriptText(BaseModel):
    """What was read from a file with a draft in it."""

    title: str
    text: str


class ManuscriptIn(BaseModel):
    title: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)] = ""
    text: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=20, max_length=MAX_DRAFT_CHARS)
    ]
    # Where to look for sources. Null: the whole library.
    folder_id: str | None = None


class ManuscriptSummaryOut(BaseModel):
    id: str
    title: str
    folder_id: str | None
    # "running", "done" or "failed".
    status: str
    error: str | None
    # How many claims there are of each verdict.
    counts: dict[Verdict, int]
    created_at: datetime


class ManuscriptOut(ManuscriptSummaryOut):
    text: str
    # Those checked so far, while it runs.
    claims: list[CheckedClaim]
    stats: dict[str, Any]


# What the reader's own assistant (Claude over the MCP server, say) hands in. IntuitRead checks it
# as it checks its own AI's work, and calls no AI.


class AssistantSummaryIn(BaseModel):
    level: Level = Level.UNDERGRAD
    points: list[SummaryPoint] = Field(min_length=1, max_length=40)
    terms: list[KeyTerm] = Field(default_factory=list, max_length=20)


class AssistantGuideIn(BaseModel):
    level: Level = Level.UNDERGRAD
    overview: Text
    concepts: list[KeyTerm] = Field(min_length=1, max_length=20)
    papers: list[PaperSuggestion] = Field(default_factory=list, max_length=12)
    # The places to read closely for the reader's topic, each with section "topic".
    points: list[SummaryPoint] = Field(default_factory=list, max_length=8)


class AssistantComparisonIn(BaseModel):
    level: Level = Level.UNDERGRAD
    points: list[TakePoint] = Field(min_length=1, max_length=60)


class AssistantAnswerIn(BaseModel):
    level: Level = Level.UNDERGRAD
    question: ShortText
    answer: Text
    quotes: list[str] = Field(default_factory=list, max_length=12)


class AssistantExplanationIn(BaseModel):
    level: Level = Level.UNDERGRAD
    # The passage explained, or null for the whole paper.
    passage: Text | None = None
    page_number: int | None = Field(default=None, ge=1)
    explanation: Text
    key_terms: list[KeyTerm] = Field(default_factory=list, max_length=20)
    quotes: list[str] = Field(default_factory=list, max_length=12)


class AssistantFindIn(BaseModel):
    question: ShortText
    # Empty when nothing in the paper answers it.
    quotes: list[str] = Field(default_factory=list, max_length=12)


class AssistantListAnswerIn(BaseModel):
    """An answer about a review or a map. It names a listed paper as a link to "paper:<id>"."""

    question: ShortText
    answer: Text
    quotes: list[str] = Field(default_factory=list, max_length=12)
    # Papers from outside the list.
    papers: list[PaperSuggestion] = Field(default_factory=list, max_length=12)


class AssistantCitation(BaseModel):
    paper_id: str
    quote: str


class AssistantFolderAnswerIn(BaseModel):
    """An answer about a folder. "[E1]" in it cites the first citation, "[E2]" the second."""

    question: ShortText
    answer: Text
    citations: list[AssistantCitation] = Field(default_factory=list, max_length=60)


class AssistantReviewIn(ReviewCreate):
    queries: list[Line] = Field(min_length=1, max_length=8)
    criteria: list[Line] = Field(min_length=1, max_length=6)


class AssistantRatingsIn(BaseModel):
    ratings: list[PaperRating] = Field(min_length=1, max_length=60)


class AssistantThemesIn(BaseModel):
    themes: list[Theme] = Field(default_factory=list, max_length=12)


class AssistantCandidatesIn(BaseModel):
    topic: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=300)]
    queries: list[Line] = Field(default_factory=list, max_length=8)


class MapCandidateOut(BaseModel):
    title: str
    authors: list[str]
    year: int | None
    abstract: str
    citation_count: int | None
    # How many of the closest matches on the topic cite it.
    cited_here: int
    # What to import to add it; null when there is no open PDF.
    link: str | None
    library_paper_id: str | None


class MapCandidatesOut(BaseModel):
    topic: str
    candidates: list[MapCandidateOut]
    # How many different papers the searches found.
    found: int
    failed: list[str] = []


class ReviewUpdate(BaseModel):
    folder_id: str | None


class ReviewDecision(BaseModel):
    decision: Literal["keep", "skip"] | None


class ReviewCheck(BaseModel):
    """Papers for the strongest model to rate, in place of their first rating."""

    paper_ids: list[str] = Field(min_length=1, max_length=20)


class ReviewPaperOut(BaseModel):
    id: str
    title: str
    authors: list[str]
    year: int | None
    venue: Venue
    abstract: str | None
    doi: str | None
    arxiv_id: str | None
    url: str | None
    citation_count: int | None
    # The journal withdrew it.
    retracted: bool
    # The search services that returned it.
    sources: list[str]
    # "search", or "citations" when it was found by following the best papers' citations.
    found_by: str
    # 0-10 against the question; null when it could not be rated.
    score: int | None
    # False while the rating is only the quick first one, by the smaller model.
    checked: bool
    reason: str
    # A sentence from the abstract, checked to be there word for word.
    quote: str
    theme: str
    decision: str | None
    # What to import to add it; null when there is no open copy to fetch.
    link: str | None
    library_paper_id: str | None
    team_notes: list[TeamNotesOut] = []


class ReviewSummaryOut(BaseModel):
    id: str
    question: str
    year_from: int | None
    year_to: int | None
    depth: str
    status: str  # running, done or failed
    error: str | None
    # While running: planning, searching, screening, citations or themes.
    stage: str
    overnight: bool
    folder_id: str | None
    relevant: int
    related: int
    kept: int
    created_at: datetime


class ReviewOut(ReviewSummaryOut):
    queries: list[str]
    criteria: list[str]
    stats: dict[str, Any]
    themes: list[dict[str, str]]
    papers: list[ReviewPaperOut]


class ReadingMapItemIn(BaseModel):
    paper_id: str
    reason: Annotated[str, StringConstraints(max_length=500)] = ""


class ReadingMapCreate(BaseModel):
    topic: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
    folder_id: str | None = None
    items: list[ReadingMapItemIn] = Field(min_length=1, max_length=50)


class ReadingMapUpdate(BaseModel):
    """Rename a map, or give its papers a new order. Papers left out of `paper_ids` leave it."""

    topic: (
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
        | None
    ) = None
    paper_ids: list[str] | None = Field(default=None, min_length=1, max_length=50)


class ReadingMapPaperOut(BaseModel):
    paper_id: str
    title: str
    authors: list[str]
    year: int | None
    venue: Venue = None
    reason: str
    reading_status: str
    last_page: int | None
    page_count: int


class ReadingMapOut(BaseModel):
    id: str
    topic: str
    folder_id: str | None
    created_at: datetime
    papers: list[ReadingMapPaperOut]


class PassagePart(BaseModel):
    text: str
    # Whether this piece is what was searched for.
    hit: bool


class PassageOut(BaseModel):
    kind: PassageKind
    page_number: int | None
    parts: list[PassagePart]
    # Whether it says what the term means, or what it is short for.
    meaning: Meaning | None
    # The highlighted sentence, when it was the note on it that matched.
    quote: str | None
    # The highlight or margin note it is from.
    note_id: str | None
    # Whether the sentence goes on before or after what is shown.
    cut_start: bool
    cut_end: bool


class PaperPassagesOut(BaseModel):
    paper_id: str
    passages: list[PassageOut]
    # How many passages there are, of which the first few are sent.
    total: int


class LibrarySearchOut(BaseModel):
    papers: list[PaperPassagesOut]
    total_papers: int
    without_text: int
