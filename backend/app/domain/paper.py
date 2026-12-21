from pydantic import BaseModel, ConfigDict, Field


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
    pdf_url: str | None = None
    # How often other papers cite it, when the source says (topic searches use it to rank).
    citation_count: int | None = None
    # OpenAlex's ID ("W2741809807") and the IDs of the works it cites, for following citations.
    openalex_id: str | None = None
    references: tuple[str, ...] = ()
