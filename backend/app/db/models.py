from datetime import UTC, date, datetime
from typing import Any
from uuid import uuid4

from sqlalchemy import (
    JSON,
    Boolean,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    false,
    true,
)
from sqlalchemy.orm import Mapped, declared_attr, mapped_column, relationship

from app.core.viewer import viewer_id
from app.db.base import Base
from app.domain.paper import PaperMetadata


def _id() -> str:
    return uuid4().hex


def _now() -> datetime:
    return datetime.now(UTC)


class User(Base):
    """A person with a library. Until someone makes an account there is only the person at this
    computer (app.core.viewer.LOCAL_USER_ID), who has no email or password."""

    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    # In lower case, as people sign in with it.
    email: Mapped[str | None] = mapped_column(String(254), unique=True)
    # Whether they have shown that this address is theirs, with a code sent to it or by Google.
    email_confirmed: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    # A hash of the mailbox the account was made with (app.services.mailboxes), on a hosted copy.
    # It stays when the address is changed, so that one mailbox gets one Free allowance.
    mailbox: Mapped[str | None] = mapped_column(String(64), unique=True)
    name: Mapped[str] = mapped_column(String(120), default="", server_default="")
    # None for someone who only signs in with Google.
    password_hash: Mapped[str | None] = mapped_column(String(200))
    # What they may use of the AI in a month where that is limited (app.services.plans).
    plan: Mapped[str] = mapped_column(String(20), default="free", server_default="free")
    # When they went from Free to a paid plan or a trial; its months are counted from there. None
    # on Free.
    plan_since: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Whether they have had the free month of Plus, or a paid plan: there is no trial after either.
    trial_used: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    # Credits on top of the plan's, used once those are gone.
    extra_credits: Mapped[float] = mapped_column(Float, default=0.0, server_default="0")
    # The tags they set up for their notes, offered before any note has them.
    note_tags: Mapped[list[str]] = mapped_column(JSON, default=list, server_default="[]")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class SignIn(Base):
    """A browser someone is signed in with. Only a hash of what the browser holds is kept."""

    __tablename__ = "sign_ins"

    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    # Such as "Chrome on Mac", so that people can tell them apart.
    browser: Mapped[str | None] = mapped_column(String(80))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class GoogleAccount(Base):
    """A Google account someone signs in with."""

    __tablename__ = "google_accounts"

    # Google's own number for it. The address can change; this never does.
    subject: Mapped[str] = mapped_column(String(255), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), unique=True)
    email: Mapped[str] = mapped_column(String(254))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class EmailCheck(Base):
    """A code sent to an address, for a new account or a new address of an old one."""

    __tablename__ = "email_checks"

    # Of what the browser that asked holds. The code works only together with that.
    ticket_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    code_hash: Mapped[str] = mapped_column(String(64))
    tries_left: Mapped[int] = mapped_column(Integer)
    email: Mapped[str] = mapped_column(String(254))
    # Whose address it becomes, or else the account to make.
    user_id: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(120), default="")
    password_hash: Mapped[str | None] = mapped_column(String(200))
    # The team's invitation the new account uses.
    invite_id: Mapped[str | None] = mapped_column(ForeignKey("invites.id", ondelete="CASCADE"))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class AccessKey(Base):
    """A key that lets another program, such as Claude Desktop, use someone's library."""

    __tablename__ = "access_keys"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(80))
    key_hash: Mapped[str] = mapped_column(String(64), unique=True)
    # Its last few characters, to tell keys apart.
    ending: Mapped[str] = mapped_column(String(8))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PasswordReset(Base):
    """A link that sets a new password, once."""

    __tablename__ = "password_resets"

    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Invite(Base):
    """A link with which someone can make an account."""

    __tablename__ = "invites"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    # In lower case. Only this person can use the link.
    email: Mapped[str] = mapped_column(String(254), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # The team it is for, if any.
    team_id: Mapped[str | None] = mapped_column(
        ForeignKey("teams.id", ondelete="CASCADE"), index=True
    )


class Owned:
    """Something of one person's. Every query sees only the viewer's (app.db.access)."""

    @declared_attr
    @classmethod
    def user_id(cls) -> Mapped[str]:
        return mapped_column(
            ForeignKey("users.id", ondelete="CASCADE"), index=True, default=viewer_id
        )


class Folder(Owned, Base):
    __tablename__ = "folders"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    name: Mapped[str] = mapped_column(String(120))
    parent_id: Mapped[str | None] = mapped_column(
        ForeignKey("folders.id", ondelete="CASCADE"), index=True
    )
    # What the reader is researching with its papers, in their words. Null: go by its name. Empty:
    # they want its papers read for no topic (app.services.research_topic).
    topic: Mapped[str | None] = mapped_column(Text)
    # The team that a workspace is for. Each member has one of their own, where their copies of its
    # papers go (app.services.teams).
    team_id: Mapped[str | None] = mapped_column(
        ForeignKey("teams.id", ondelete="SET NULL"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class Reference:
    """What a paper is cited by."""

    title: Mapped[str] = mapped_column(String(500))
    authors: Mapped[list[str]] = mapped_column(JSON, default=list)
    year: Mapped[int | None] = mapped_column(Integer)
    venue: Mapped[str | None] = mapped_column(String(300))
    abstract: Mapped[str | None] = mapped_column(Text)
    doi: Mapped[str | None] = mapped_column(String(200), index=True)
    arxiv_id: Mapped[str | None] = mapped_column(String(50), index=True)
    source_url: Mapped[str | None] = mapped_column(String(1000))
    # The paper's page in its published proceedings, cited when there is no DOI.
    published_url: Mapped[str | None] = mapped_column(String(1000))
    # The rest of what a reference needs. `entry_type` is the kind of work as citation styles
    # (CSL) name it, e.g. "article-journal", "paper-conference" or "article" for a preprint.
    volume: Mapped[str | None] = mapped_column(String(50))
    issue: Mapped[str | None] = mapped_column(String(50))
    page_range: Mapped[str | None] = mapped_column(String(50))
    publisher: Mapped[str | None] = mapped_column(String(300))
    entry_type: Mapped[str | None] = mapped_column(String(40))
    # The reader's own BibTeX key; when empty the key is made from author, year and title.
    cite_key: Mapped[str | None] = mapped_column(String(120))
    # Where the details came from: "crossref", "arxiv", "openalex", "zotero", "pdf" (read off
    # the file, so likely incomplete) or "manual" once the reader has corrected them.
    details_source: Mapped[str | None] = mapped_column(String(20))

    def set_details(self, found: PaperMetadata) -> None:
        """Take the bibliographic details of a record found for this paper."""
        self.title = found.title
        if found.authors:
            self.authors = list(found.authors)
        self.year = found.year
        self.venue = found.venue
        self.abstract = found.abstract
        self.doi = found.doi
        self.arxiv_id = found.arxiv_id
        self.source_url = self.source_url or found.landing_page_url
        self.published_url = found.published_url
        self.volume = found.volume
        self.issue = found.issue
        self.page_range = found.page_range
        self.publisher = found.publisher
        self.entry_type = found.entry_type
        self.details_source = found.source or "pdf"


class Paper(Owned, Reference, Base):
    __tablename__ = "papers"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    pdf_key: Mapped[str] = mapped_column(String(200))
    page_count: Mapped[int] = mapped_column(Integer, default=0)
    folder_id: Mapped[str | None] = mapped_column(
        ForeignKey("folders.id", ondelete="SET NULL"), index=True
    )
    summary: Mapped[str] = mapped_column(Text, default="")
    # Why the reader saved it, in their words.
    saved_note: Mapped[str] = mapped_column(Text, default="", server_default="")
    # "not_started", "in_progress" (set when the paper is first opened) or "read".
    reading_status: Mapped[str] = mapped_column(
        String(20), default="not_started", server_default="not_started"
    )
    last_opened_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_page: Mapped[int | None] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )

    pages: Mapped[list["PaperPage"]] = relationship(
        cascade="all, delete-orphan", order_by="PaperPage.page_number", lazy="raise"
    )


class PaperPage(Base):
    __tablename__ = "paper_pages"
    __table_args__ = (
        # Lets LIKE find words without reading every page (needs the pg_trgm extension).
        Index(
            "ix_paper_pages_search_text",
            "search_text",
            postgresql_using="gin",
            postgresql_ops={"search_text": "gin_trgm_ops"},
        ).ddl_if(dialect="postgresql"),
    )

    paper_id: Mapped[str] = mapped_column(
        ForeignKey("papers.id", ondelete="CASCADE"), primary_key=True
    )
    page_number: Mapped[int] = mapped_column(Integer, primary_key=True)
    text: Mapped[str] = mapped_column(Text, default="")
    # The page's words as the library search looks for them (app.domain.search_text).
    search_text: Mapped[str] = mapped_column(
        Text, default="", server_default="", deferred=True, deferred_raiseload=True
    )


class WebLink(Owned, Base):
    """A website the reader keeps beside the papers on a topic."""

    __tablename__ = "web_links"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    url: Mapped[str] = mapped_column(Text)
    # The page's own title, or the reader's once they change it. Null until one is known.
    title: Mapped[str | None] = mapped_column(String(300))
    # The site's name as the page gives it, such as "Distill".
    site: Mapped[str | None] = mapped_column(String(120))
    description: Mapped[str] = mapped_column(Text, default="")
    # Why the reader kept it, in their words.
    note: Mapped[str] = mapped_column(Text, default="")
    # Papers the page links to (app.services.web_page.LinkedPaper).
    papers: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    # "pending" until the page has been read for its title and papers, then "read" or "failed".
    status: Mapped[str] = mapped_column(String(20), default="pending")
    folder_id: Mapped[str | None] = mapped_column(
        ForeignKey("folders.id", ondelete="SET NULL"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class PaperResource(Base):
    """The reader's own changes to the code and data links of a paper: one they added, or one
    found in the PDF that they took off the list. Those found are read from the PDF each time."""

    __tablename__ = "paper_resources"

    paper_id: Mapped[str] = mapped_column(
        ForeignKey("papers.id", ondelete="CASCADE"), primary_key=True
    )
    url: Mapped[str] = mapped_column(String(1000), primary_key=True)
    hidden: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class Highlight(Owned, Base):
    __tablename__ = "highlights"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    paper_id: Mapped[str] = mapped_column(ForeignKey("papers.id", ondelete="CASCADE"), index=True)
    page_number: Mapped[int] = mapped_column(Integer)
    # Rectangles as fractions of the page box, so they survive any zoom level.
    rects: Mapped[list[dict[str, float]]] = mapped_column(JSON)
    quote: Mapped[str] = mapped_column(Text)
    note: Mapped[str] = mapped_column(Text, default="")
    color: Mapped[str] = mapped_column(String(20), default="yellow")
    # The reader's own words to find it by, such as "critiques".
    tags: Mapped[list[str]] = mapped_column(JSON, default=list, server_default="[]")
    # The one of Zotero's that it was brought in from, so that it is not brought in twice.
    zotero_key: Mapped[str | None] = mapped_column(String(8))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )


class MarginNote(Owned, Base):
    __tablename__ = "margin_notes"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    paper_id: Mapped[str] = mapped_column(ForeignKey("papers.id", ondelete="CASCADE"), index=True)
    page_number: Mapped[int] = mapped_column(Integer)
    # Vertical anchor as a fraction of page height: the note sits beside that spot.
    y: Mapped[float] = mapped_column(Float)
    text: Mapped[str] = mapped_column(Text)
    # The reader's own words to find it by, such as "critiques".
    tags: Mapped[list[str]] = mapped_column(JSON, default=list, server_default="[]")
    zotero_key: Mapped[str | None] = mapped_column(String(8))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )


class NotesConnection(Owned, Base):
    """The reader's Obsidian vault or Notion workspace, where their notes on papers are kept up to
    date (app.services.notes_sync). It stays when they disconnect, so that connecting again goes on
    with the same notes. A token is not in here (app.services.notes_sync.Tokens)."""

    __tablename__ = "notes_connections"
    __table_args__ = (UniqueConstraint("user_id", "app"),)

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    # "obsidian" or "notion".
    app: Mapped[str] = mapped_column(String(20))
    # The vault's folder, or the id of the page in Notion that has the notes.
    home: Mapped[str] = mapped_column(Text)
    # What the vault or workspace is called.
    name: Mapped[str] = mapped_column(String(300), default="")
    on: Mapped[bool] = mapped_column(Boolean, default=True)
    # Why the last time didn't work, in words for the reader.
    problem: Mapped[str | None] = mapped_column(Text)
    synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class SentNote(Owned, Base):
    """A paper's or notebook's note in a vault or workspace, and what IntuitRead wrote there."""

    __tablename__ = "sent_notes"
    __table_args__ = (
        UniqueConstraint("user_id", "app", "home", "paper_id"),
        UniqueConstraint("user_id", "app", "home", "notebook_id", name="uq_sent_notes_notebook_id"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    # One of the two.
    paper_id: Mapped[str | None] = mapped_column(
        ForeignKey("papers.id", ondelete="CASCADE"), index=True
    )
    notebook_id: Mapped[str | None] = mapped_column(
        ForeignKey("notebooks.id", ondelete="CASCADE"), index=True
    )
    app: Mapped[str] = mapped_column(String(20))
    # As in NotesConnection.
    home: Mapped[str] = mapped_column(Text)
    # The file in the vault, with "/" between folders, or the id of the page.
    place: Mapped[str] = mapped_column(Text)
    # How each item was last written there, by its key (app.services.markdown_export.NoteItem).
    items: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    # Of the whole note the last time, to tell without looking there whether anything is new. Empty
    # until it has been written.
    fingerprint: Mapped[str] = mapped_column(String(64), default="")
    # Changes that were not made because the reader had changed the same part there.
    left: Mapped[int] = mapped_column(Integer, default=0)
    # The reader deleted the note there. It is not made again unless they ask.
    gone: Mapped[bool] = mapped_column(Boolean, default=False)


class ChatMessage(Owned, Base):
    __tablename__ = "chat_messages"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    paper_id: Mapped[str] = mapped_column(ForeignKey("papers.id", ondelete="CASCADE"), index=True)
    role: Mapped[str] = mapped_column(String(20))
    # "chat" for a typed question and its answer, "explain" for an Explain request and its result,
    # "cite" for a Cite-mode search and the sentences it found.
    kind: Mapped[str] = mapped_column(String(20), default="chat", server_default="chat")
    content: Mapped[str] = mapped_column(Text)
    citations: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    # Display details: the label, page and source of an explain, or the key terms of its answer.
    extra: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, server_default="{}")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class AICall(Owned, Base):
    """The tokens one AI call used and what they cost. Kept when its paper is deleted: the money
    was still spent."""

    __tablename__ = "ai_calls"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    paper_id: Mapped[str | None] = mapped_column(
        ForeignKey("papers.id", ondelete="SET NULL"), index=True
    )
    # What it was for (app.ai.base.Task).
    task: Mapped[str] = mapped_column(String(20))
    model: Mapped[str] = mapped_column(String(100))
    input_tokens: Mapped[int] = mapped_column(Integer)
    cache_write_5m_tokens: Mapped[int] = mapped_column(Integer)
    cache_write_1h_tokens: Mapped[int] = mapped_column(Integer)
    cache_read_tokens: Mapped[int] = mapped_column(Integer)
    output_tokens: Mapped[int] = mapped_column(Integer)
    # At the prices of the day; null when the model's price is not known (app.ai.pricing).
    cost_usd: Mapped[float | None] = mapped_column(Float)
    # Paid for by the reader's ChatGPT plan; its cost is then 0.
    on_plan: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    # The API key that paid (app.ai.keys), which may be gone by now. Null when that is not known.
    key_id: Mapped[str | None] = mapped_column(String(40))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class PaperStart(Owned, Base):
    """The first time the AI worked on a paper for someone, which is what a plan counts. Kept when
    the paper is deleted, so that deleting papers does not make room for more."""

    __tablename__ = "paper_starts"
    __table_args__ = (UniqueConstraint("user_id", "paper_id"),)

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    paper_id: Mapped[str] = mapped_column(String(32))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class FreeUse(Base):
    """What the AI cost on a day for everyone on Free together. Counted apart from the calls, which
    go when the account they belong to is deleted."""

    __tablename__ = "free_use"

    day: Mapped[date] = mapped_column(Date, primary_key=True)
    usd: Mapped[float] = mapped_column(Float, default=0.0)


class UsedAllowance(Base):
    """What a deleted account had used of Free, until its month ends, so that making it again does
    not give a second allowance."""

    __tablename__ = "used_allowances"

    # The same hash as User.mailbox. Nothing else about the person is kept.
    mailbox: Mapped[str] = mapped_column(String(64), primary_key=True)
    papers: Mapped[int] = mapped_column(Integer)
    usd: Mapped[float] = mapped_column(Float)
    until: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class UsedTrial(Base):
    """A deleted account had its free month of Plus, or a paid plan, so making it again does not
    give another."""

    __tablename__ = "used_trials"

    # The same hash as User.mailbox. Nothing else about the person is kept.
    mailbox: Mapped[str] = mapped_column(String(64), primary_key=True)


class CreditGrant(Base):
    """Extra credits that someone was given or that were taken back
    (app.services.credit_grants)."""

    __tablename__ = "credit_grants"
    __table_args__ = (UniqueConstraint("user_id", "starter"),)

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    # Who gave them. None for the first steps, and when it was done on the server.
    given_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    # The first step they are for, each of which counts once.
    starter: Mapped[str | None] = mapped_column(String(20))
    credits: Mapped[float] = mapped_column(Float)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class UsedStarter(Base):
    """A deleted account had the credits for this first step, so making it again gives no more."""

    __tablename__ = "used_starters"

    # The same hash as User.mailbox. Nothing else about the person is kept.
    mailbox: Mapped[str] = mapped_column(String(64), primary_key=True)
    starter: Mapped[str] = mapped_column(String(20), primary_key=True)


class LibraryMessage(Owned, Base):
    """A message in the library-wide chat, which sees every paper rather than one."""

    __tablename__ = "library_messages"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    role: Mapped[str] = mapped_column(String(20))
    content: Mapped[str] = mapped_column(Text)
    # Checked paper recommendations (see app.services.paper_check), in reading order.
    papers: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    # Titles the AI suggested that could not be found or checked, and so were left out.
    extra: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class SearchRecord:
    """A search of the literature for one question, and how it was done."""

    question: Mapped[str] = mapped_column(Text)
    year_from: Mapped[int | None] = mapped_column(Integer)
    year_to: Mapped[int | None] = mapped_column(Integer)
    # "quick" or "thorough": how many papers are screened.
    depth: Mapped[str] = mapped_column(String(20))
    queries: Mapped[list[str]] = mapped_column(JSON, default=list)
    criteria: Mapped[list[str]] = mapped_column(JSON, default=list)
    # [{"name": ..., "summary": ...}]: the strands of work the relevant papers fall into.
    themes: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    # Counts for "How this search was done": per source, per query, duplicates, screened.
    stats: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)


class RatedPaper:
    """A paper a literature review found and rated, whether or not it is in the library."""

    # The record as the search services gave it (app.domain.paper.PaperMetadata).
    record: Mapped[dict[str, Any]] = mapped_column(JSON)
    sources: Mapped[list[str]] = mapped_column(JSON, default=list)
    # "search", or "citations" when found by following references and citing papers.
    found_by: Mapped[str] = mapped_column(String(20))
    # The AI's rating, 0-10; null when it could not be rated.
    score: Mapped[int | None] = mapped_column(Integer)
    # False while the rating is only the quick first one, by the smaller model.
    checked: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())
    # How well the search services ranked it: orders papers with the same rating.
    search_score: Mapped[float] = mapped_column(Float, default=0.0)
    reason: Mapped[str] = mapped_column(Text, default="")
    # A sentence checked to be in the abstract.
    quote: Mapped[str] = mapped_column(Text, default="")
    # The theme it was grouped under (a name from the review's themes), or "".
    theme: Mapped[str] = mapped_column(String(120), default="")


class LiteratureReview(SearchRecord, Owned, Base):
    __tablename__ = "literature_reviews"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    # "running", "done" or "failed".
    status: Mapped[str] = mapped_column(String(20), default="running")
    error: Mapped[str | None] = mapped_column(Text)
    # Left to run when Claude has room, at half the price (app.ai.overnight).
    overnight: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    # What it is for: it is listed in this folder's workspace, and the papers it finds go there.
    folder_id: Mapped[str | None] = mapped_column(
        ForeignKey("folders.id", ondelete="SET NULL"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class ReviewPaper(RatedPaper, Base):
    __tablename__ = "review_papers"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    review_id: Mapped[str] = mapped_column(
        ForeignKey("literature_reviews.id", ondelete="CASCADE"), index=True
    )
    # The reader's own call: "keep", "skip" or null.
    decision: Mapped[str | None] = mapped_column(String(10))


class ManuscriptCheck(Owned, Base):
    """A draft checked against the papers its author has. That feature is gone: the table only keeps
    the checks made before."""

    __tablename__ = "manuscript_checks"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    title: Mapped[str] = mapped_column(String(300))
    text: Mapped[str] = mapped_column(Text)
    # Where sources are looked for: a folder and those inside it, or the whole library. What the
    # draft cites is looked up wherever it is.
    folder_id: Mapped[str | None] = mapped_column(
        ForeignKey("folders.id", ondelete="SET NULL"), index=True
    )
    # "running", "done" or "failed".
    status: Mapped[str] = mapped_column(String(20), default="running")
    error: Mapped[str | None] = mapped_column(Text)
    claims: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    # Counts for "How this was checked".
    stats: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class Notebook(Owned, Base):
    """Something the reader is writing, with their passages, figures and sources in it."""

    __tablename__ = "notebooks"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    title: Mapped[str] = mapped_column(String(300), default="")
    # What it is for: its notes come first in the sidebar, and its research question is shown.
    folder_id: Mapped[str | None] = mapped_column(
        ForeignKey("folders.id", ondelete="SET NULL"), index=True
    )
    pin_question: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())
    # Its figures, tables and equations have numbers, in the order they stand in.
    numbered: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    # The editor's document (ProseMirror JSON). What its nodes hold: app.services.notebooks.
    content: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    # How it begins, and how long it is, for the list of notebooks.
    excerpt: Mapped[str] = mapped_column(Text, default="")
    words: Mapped[int] = mapped_column(Integer, default=0)
    # Goes up each time the writing is saved, so that two windows don't write over each other.
    revision: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    # When it went to the trash. Until it is taken out of there, no query finds it (app.db.access).
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)


class NotebookVersion(Owned, Base):
    """A notebook as it stood at one time (app.services.notebook_versions)."""

    __tablename__ = "notebook_versions"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    notebook_id: Mapped[str] = mapped_column(
        ForeignKey("notebooks.id", ondelete="CASCADE"), index=True
    )
    # What the writer calls it. One with a name is never thinned out.
    name: Mapped[str] = mapped_column(String(120), default="")
    content: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    words: Mapped[int] = mapped_column(Integer, default=0)
    # Of the notebook at the time.
    revision: Mapped[int] = mapped_column(Integer)
    # When it was written, not when it was kept.
    written_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class NotebookComment(Owned, Base):
    """A comment on some words of a notebook, or a reply to one. It is never part of the document:
    nothing that copies or exports one knows of it."""

    __tablename__ = "notebook_comments"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    notebook_id: Mapped[str] = mapped_column(
        ForeignKey("notebooks.id", ondelete="CASCADE"), index=True
    )
    # Of a reply: the comment that it answers, which has the words.
    thread_id: Mapped[str | None] = mapped_column(
        ForeignKey("notebook_comments.id", ondelete="CASCADE"), index=True
    )
    # The words it is about and some of what is around them, to find them by
    # (frontend/src/lib/notebook-comments.ts).
    quote: Mapped[str] = mapped_column(Text, default="")
    before: Mapped[str] = mapped_column(String(80), default="")
    after: Mapped[str] = mapped_column(String(80), default="")
    body: Mapped[str] = mapped_column(Text)
    # What someone who came by a shared link called themselves. Empty when the notebook's owner
    # wrote it, to whom the row belongs in either case.
    author: Mapped[str] = mapped_column(String(80), default="", server_default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class NotebookShare(Owned, Base):
    """A link with which anyone can read one notebook and comment on it, until it ends or is turned
    off, which deletes it (app.services.notebook_sharing)."""

    __tablename__ = "notebook_shares"

    notebook_id: Mapped[str] = mapped_column(
        ForeignKey("notebooks.id", ondelete="CASCADE"), primary_key=True
    )
    # The link itself is kept nowhere.
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class NotebookPin(Owned, Base):
    """A highlight or margin note that the reader set aside for a notebook."""

    __tablename__ = "notebook_pins"

    notebook_id: Mapped[str] = mapped_column(
        ForeignKey("notebooks.id", ondelete="CASCADE"), primary_key=True
    )
    # Of a highlight or a margin note. A pin whose note is gone is left out when pins are read.
    note_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class NotebookImage(Owned, Base):
    """A picture of the reader's own, or another file they keep beside their papers
    (app.services.media). The notebooks that show a picture have its id in their content."""

    __tablename__ = "notebook_images"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    file_key: Mapped[str] = mapped_column(String(200))
    # "picture", "video", "audio" or "document".
    kind: Mapped[str] = mapped_column(String(20), default="picture", server_default="picture")
    # As it was called, and its bytes. Pictures from before these were kept have "" and 0.
    name: Mapped[str] = mapped_column(String(300), default="", server_default="")
    size: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    # Under Media, where it stays until they delete it, in a notebook or not.
    kept: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    caption: Mapped[str] = mapped_column(Text, default="", server_default="")
    folder_id: Mapped[str | None] = mapped_column(
        ForeignKey("folders.id", ondelete="SET NULL"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class OutsideSource(Owned, Reference, Base):
    """An article, website or book that is cited in a notebook but is not in the library."""

    __tablename__ = "outside_sources"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class RetractionCheck(Base):
    """What OpenAlex last said of a work, by its DOI. It is the same for everyone who has it."""

    __tablename__ = "retraction_checks"

    doi: Mapped[str] = mapped_column(String(200), primary_key=True)
    retracted: Mapped[bool] = mapped_column(Boolean)
    checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ReadingMap(Owned, Base):
    """Papers on a topic in the order to read them, saved from a reading-map preview."""

    __tablename__ = "reading_maps"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    topic: Mapped[str] = mapped_column(String(300))
    # The folder the map's papers were saved into, when one was made.
    folder_id: Mapped[str | None] = mapped_column(
        ForeignKey("folders.id", ondelete="SET NULL"), index=True
    )
    # [{"paper_id": ..., "reason": ...}] in reading order. A deleted paper drops out on read.
    items: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class ListMessage(Owned, Base):
    """A message in the chat of one literature review, reading map, folder or notebook."""

    __tablename__ = "list_messages"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    # Exactly one of these is set.
    review_id: Mapped[str | None] = mapped_column(
        ForeignKey("literature_reviews.id", ondelete="CASCADE"), index=True
    )
    map_id: Mapped[str | None] = mapped_column(
        ForeignKey("reading_maps.id", ondelete="CASCADE"), index=True
    )
    folder_id: Mapped[str | None] = mapped_column(
        ForeignKey("folders.id", ondelete="CASCADE"), index=True
    )
    notebook_id: Mapped[str | None] = mapped_column(
        ForeignKey("notebooks.id", ondelete="CASCADE"), index=True
    )
    role: Mapped[str] = mapped_column(String(20))
    # Markdown. A paper of the list is a link to "paper:<its id>" (app.services.list_chat).
    content: Mapped[str] = mapped_column(Text)
    # [{"quote": ..., "paper_id": ...}]: sentences checked to be in that paper's abstract. In a
    # folder's chat, what the answer cites (app.services.cross_paper.Cited), in the order of its
    # links to "cite:<n>".
    quotes: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    # Papers suggested from outside the list, each checked to exist (app.services.paper_check).
    papers: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    # Titles the AI suggested that could not be found or checked, and so were left out.
    extra: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


# Teams. Nothing here is Owned: who may see and change it is worked out in app.services.teams.


class Team(Base):
    __tablename__ = "teams"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    name: Mapped[str] = mapped_column(String(120))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class TeamMember(Base):
    __tablename__ = "team_members"

    team_id: Mapped[str] = mapped_column(
        ForeignKey("teams.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    # "owner" (invites and removes people, may change everything) or "member".
    role: Mapped[str] = mapped_column(String(20), default="member")
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    # Whether they use AI on the team's plan, which is paid for by the person. Everyone else is in
    # the team for free, and has their own plan. Only a team on a team plan makes a difference.
    uses_ai: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    # Whether the team keeps a copy of the notes they shared when they leave. Theirs to say.
    leaves_notes: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())


class TeamKey(Base):
    """An API key that an owner of a team added for it (app.services.team_keys)."""

    __tablename__ = "team_keys"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    team_id: Mapped[str] = mapped_column(ForeignKey("teams.id", ondelete="CASCADE"), index=True)
    # The company it is for: "anthropic" or "openai".
    provider: Mapped[str] = mapped_column(String(20))
    name: Mapped[str] = mapped_column(String(60))
    # The key itself, encrypted.
    locked: Mapped[str] = mapped_column(Text)
    # Goes with them when they leave the team.
    added_by: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class EndedSeat(Base):
    """Someone who used AI on their team's plan and no longer does. The month is paid for, so until
    it ends the team keeps their part of the allowance, and what they used of it still counts.
    Without this, passing one place around a team would give each person a new allowance."""

    __tablename__ = "ended_seats"

    team_id: Mapped[str] = mapped_column(
        ForeignKey("teams.id", ondelete="CASCADE"), primary_key=True
    )
    # Not a foreign key: it still counts when the account is deleted.
    user_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    papers: Mapped[int] = mapped_column(Integer)
    usd: Mapped[float] = mapped_column(Float)
    until: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class TeamFolder(Base):
    __tablename__ = "team_folders"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    team_id: Mapped[str] = mapped_column(ForeignKey("teams.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    # What members may do unless ``people`` says otherwise: "edit" or "view".
    access: Mapped[str] = mapped_column(String(10), default="edit")
    # The access of single members, by their id.
    people: Mapped[dict[str, str]] = mapped_column(JSON, default=dict)
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class TeamPaper(Reference, Base):
    """A paper in a team folder. Each member who opens it reads a copy in their own library, with
    their own notes, chat and progress (TeamCopy); this row is what the copies have in common."""

    __tablename__ = "team_papers"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    folder_id: Mapped[str] = mapped_column(
        ForeignKey("team_folders.id", ondelete="CASCADE"), index=True
    )
    page_count: Mapped[int] = mapped_column(Integer, default=0)
    # Tells whether someone's copy is the same file, so that highlights fall in the same place.
    file_hash: Mapped[str] = mapped_column(String(64))
    # The team's own copy of the PDF. Null when whoever added it did not share that.
    pdf_key: Mapped[str | None] = mapped_column(String(200))
    # Why it matters to the team, for whoever joins later.
    why: Mapped[str] = mapped_column(Text, default="", server_default="")
    added_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class TeamCopy(Base):
    """The paper in a member's own library that is their copy of a team's paper."""

    __tablename__ = "team_copies"

    team_paper_id: Mapped[str] = mapped_column(
        ForeignKey("team_papers.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    paper_id: Mapped[str] = mapped_column(ForeignKey("papers.id", ondelete="CASCADE"), index=True)
    same_file: Mapped[bool] = mapped_column(Boolean, default=True)


class TeamReview(SearchRecord, Base):
    """A literature review that a team screens together. It is a copy: the review of whoever
    shared it stays theirs, and what they do there later is not seen here."""

    __tablename__ = "team_reviews"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    folder_id: Mapped[str] = mapped_column(
        ForeignKey("team_folders.id", ondelete="CASCADE"), index=True
    )
    # The review it was copied from, which may be gone.
    source_id: Mapped[str] = mapped_column(String(32))
    shared_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    searched_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class TeamReviewPaper(RatedPaper, Base):
    __tablename__ = "team_review_papers"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    review_id: Mapped[str] = mapped_column(
        ForeignKey("team_reviews.id", ondelete="CASCADE"), index=True
    )
    # The ids of the members who are to screen it, once the work is split.
    assigned: Mapped[list[str]] = mapped_column(JSON, default=list)


class TeamCall(Base):
    """What one member says about a paper of a team's review: "keep" or "skip"."""

    __tablename__ = "team_calls"

    paper_id: Mapped[str] = mapped_column(
        ForeignKey("team_review_papers.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    decision: Mapped[str] = mapped_column(String(10))


class TeamMap(Base):
    """A reading map for a team: papers of its folder in the order to read them."""

    __tablename__ = "team_maps"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    folder_id: Mapped[str] = mapped_column(
        ForeignKey("team_folders.id", ondelete="CASCADE"), index=True
    )
    source_id: Mapped[str] = mapped_column(String(32))
    topic: Mapped[str] = mapped_column(String(300))
    # [{"team_paper_id": ..., "reason": ...}]. A paper taken out of the folder drops out on read.
    items: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    shared_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class NoteShare(Base):
    """One of a person's own notes that they let a team see. The note itself stays theirs, and
    the team sees it as it is now. When someone leaves a copy with the team, ``kept`` has it, and
    this no longer belongs to them."""

    __tablename__ = "note_shares"
    __table_args__ = (UniqueConstraint("team_paper_id", "kind", "note_id"),)

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    team_paper_id: Mapped[str] = mapped_column(
        ForeignKey("team_papers.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    # "highlight", "margin_note", "summary" (My summary) or "answer" (one from the AI chat).
    kind: Mapped[str] = mapped_column(String(20))
    # Of the highlight, note or chat message; for a summary, of the paper.
    note_id: Mapped[str] = mapped_column(String(32), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    # {"by": the writer's id, "row": the note, "placed": ..., "question": ...}
    kept: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True))


class NoteReply(Base):
    __tablename__ = "note_replies"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    share_id: Mapped[str] = mapped_column(
        ForeignKey("note_shares.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    text: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
