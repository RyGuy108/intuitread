from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.domain.venue import tidy_venue


class PaperMetadata(BaseModel):
    """Bibliographic details found for an imported paper. Every field but the title is optional,
    because a PDF uploaded by hand may carry nothing else."""

    model_config = ConfigDict(frozen=True)

    title: str = Field(min_length=1, max_length=500)
    authors: tuple[str, ...] = ()
    year: int | None = None
    venue: str | None = Field(default=None, max_length=300)
    abstract: str | None = None
    doi: str | None = None
    arxiv_id: str | None = None
    landing_page_url: str | None = None
    # The paper's page in its published proceedings, for conferences that give no DOIs.
    published_url: str | None = None
    pdf_url: str | None = None
    # How often other papers cite it, when the source says (topic searches use it to rank).
    citation_count: int | None = None
    # What a reference list needs beyond the venue. `entry_type` is the kind of work as citation
    # styles (CSL) name it: "article-journal", "paper-conference", "article" (a preprint), ...
    volume: str | None = None
    issue: str | None = None
    page_range: str | None = None
    publisher: str | None = None
    entry_type: str | None = None
    # The service the record came from: "crossref", "arxiv", "openalex" or "zotero".
    source: str | None = None
    # OpenAlex's ID ("W2741809807") and the IDs of the works it cites, for following citations.
    openalex_id: str | None = None
    references: tuple[str, ...] = ()
    # The journal withdrew it: never recommend it as if it still stood.
    retracted: bool = False

    @field_validator("venue", mode="before")
    @classmethod
    def _tidy(cls, venue: object) -> object:
        return tidy_venue(venue) or None if isinstance(venue, str) else venue
