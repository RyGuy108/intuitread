"""DataCite: arXiv's own details of its papers, from where arXiv registers their DOIs.

It answers when arXiv's API is turning callers away, which happens often, and needs no key.
"""

import re
from collections.abc import Sequence

import httpx
from pydantic import BaseModel, Field, ValidationError

from app.domain.paper import PaperMetadata
from app.providers.base import ProviderResponseError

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
    id: str
    attributes: _Attributes


class _Records(BaseModel):
    data: list[_Record]


class DataCiteProvider:
    def __init__(self, client: httpx.AsyncClient) -> None:
        self._client = client

    async def by_arxiv_ids(self, arxiv_ids: Sequence[str]) -> list[PaperMetadata]:
        """The papers with these arXiv IDs, in one request and in no particular order."""
        safe = [i for i in arxiv_ids if re.fullmatch(r"[\w.\-/]+", i)]
        if not safe:
            return []
        wanted = " OR ".join(f'"{ARXIV_DOI}{i.lower()}"' for i in safe)
        params: dict[str, str | int] = {
            "query": f"doi:({wanted})",
            "fields[dois]": "titles,creators,publicationYear,descriptions",
            "page[size]": len(safe),
        }
        try:
            response = await self._client.get("/dois", params=params)
            response.raise_for_status()
            records = _Records.model_validate(response.json()).data
        except (httpx.HTTPError, ValidationError, ValueError) as error:
            raise ProviderResponseError("DataCite request failed") from error
        return [
            _to_metadata(r)
            for r in records
            if r.id.lower().startswith(ARXIV_DOI) and _title(r.attributes)
        ]


def _title(attributes: _Attributes) -> str:
    return next((" ".join(t.title.split()) for t in attributes.titles if t.title), "")


def _to_metadata(record: _Record) -> PaperMetadata:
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
        arxiv_id=record.id[len(ARXIV_DOI) :],
    )
