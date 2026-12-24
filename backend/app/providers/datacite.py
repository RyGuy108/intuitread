"""DataCite: arXiv's own details of its papers, from where arXiv registers their DOIs.

It answers when arXiv's API is turning callers away, which happens often, and needs no key.
"""

import httpx
from pydantic import BaseModel, Field

from app.domain.paper import PaperMetadata
from app.providers.base import PaperNotFoundError, ProviderResponseError

ARXIV_DOI = "10.48550/arxiv."


class _Creator(BaseModel):
    name: str | None = None
    given: str | None = Field(default=None, alias="givenName")
    family: str | None = Field(default=None, alias="familyName")


class _Title(BaseModel):
    title: str | None = None


class _Description(BaseModel):
    description: str | None = None
    kind: str | None = Field(default=None, alias="descriptionType")


class _Attributes(BaseModel):
    titles: list[_Title] = Field(default_factory=list)
    creators: list[_Creator] = Field(default_factory=list)
    year: int | None = Field(default=None, alias="publicationYear")
    descriptions: list[_Description] = Field(default_factory=list)


class _Record(BaseModel):
    attributes: _Attributes


class _Answer(BaseModel):
    data: _Record


class DataCiteProvider:
    def __init__(self, client: httpx.AsyncClient) -> None:
        self._client = client

    async def by_arxiv_id(self, arxiv_id: str) -> PaperMetadata:
        """One paper. DataCite can list many at once, but takes far longer over it than over
        looking each one up."""
        try:
            response = await self._client.get(f"/dois/{ARXIV_DOI}{arxiv_id.lower()}")
            if response.status_code == 404:
                raise PaperNotFoundError(f"DataCite has no arXiv paper {arxiv_id}")
            response.raise_for_status()
            record = _Answer.model_validate(response.json()).data
        except (httpx.HTTPError, ValueError) as error:
            raise ProviderResponseError("DataCite request failed") from error
        if not _title(record.attributes):
            raise ProviderResponseError("DataCite returned a paper with no title")
        return _to_metadata(record, arxiv_id)


def _title(attributes: _Attributes) -> str:
    return next((" ".join(t.title.split()) for t in attributes.titles if t.title), "")


def _to_metadata(record: _Record, arxiv_id: str) -> PaperMetadata:
    details = record.attributes
    abstract = next(
        (d.description for d in details.descriptions if d.kind == "Abstract" and d.description), ""
    )
    names = (
        f"{c.given} {c.family}" if c.given and c.family else (c.name or "")
        for c in details.creators
    )
    return PaperMetadata(
        title=_title(details)[:500],
        authors=tuple(name for name in names if name),
        year=details.year,
        abstract=" ".join(abstract.split()) or None,
        arxiv_id=arxiv_id,
    )
