"""The code behind papers: which of it goes with which part of a paper, and a search across the
repositories of many papers. Reading a repository downloads it once; nothing here uses AI."""

import asyncio
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import CodeDep, SessionDep, StorageDep, load_paper
from app.api.routes.library_search import with_subfolders
from app.api.routes.paper_resources import listed_resources
from app.api.schemas import (
    CodebaseOut,
    CodeFindIn,
    CodeMatchOut,
    CodePlaceOut,
    CodePlacesIn,
    CodeReadIn,
    LanguageOut,
    PaperCodeOut,
    RepositoryOut,
)
from app.db.models import Paper, PaperPage, PaperResource
from app.services.code_match import (
    CodeIndex,
    Match,
    cut_sections,
    has_code,
    passage_wanted,
    sections_wanted,
)
from app.services.code_repo import Codebase, CodeUnavailableError, archive_address
from app.services.code_shelf import CodeShelf
from app.services.library_search import Scope
from app.services.pdf_text import clean_pages
from app.services.storage import PdfStorage

router = APIRouter(tags=["code"])

PER_SECTION = 3
PER_REPOSITORY = 6
SNIPPET_LINES = 40
SNIPPET_CHARS = 4_000
# Asked to read it again so soon after, the copy at hand is as new as it gets.
FRESH = timedelta(minutes=10)


@router.get("/papers/{paper_id}/code", response_model=list[RepositoryOut])
async def paper_code(
    paper_id: str, session: SessionDep, storage: StorageDep, code: CodeDep
) -> list[RepositoryOut]:
    """The repositories the paper links to, with what is known of those already read."""
    return await _repositories(session, storage, code, await load_paper(session, paper_id))


@router.post("/papers/{paper_id}/code/read", response_model=RepositoryOut)
async def read_code(
    paper_id: str, payload: CodeReadIn, session: SessionDep, storage: StorageDep, code: CodeDep
) -> RepositoryOut:
    """Read one of the paper's repositories, which downloads it unless that was done before."""
    paper = await load_paper(session, paper_id)
    known = {r.url.lower(): r for r in await _repositories(session, storage, code, paper)}
    repository = known.get(payload.url.lower())
    if repository is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "this paper has no such repository")
    if repository.code is not None:
        age = datetime.now(UTC) - repository.code.read_at
        if not payload.again or age < FRESH:
            return repository
    await session.commit()  # hold no database connection during the download
    try:
        index = await code.read(repository.url)
    except CodeUnavailableError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    return repository.model_copy(update={"code": _codebase_out(index.codebase)})


@router.post("/papers/{paper_id}/code/places", response_model=list[CodePlaceOut])
async def code_places(
    paper_id: str,
    payload: CodePlacesIn,
    session: SessionDep,
    storage: StorageDep,
    code: CodeDep,
) -> list[CodePlaceOut]:
    """For each section of the paper, the code that shares its words. Sections without any are
    left out. The outline is the one the reader shows, as the PDF's own may be missing."""
    paper = await load_paper(session, paper_id)
    indexes = await _read_indexes(session, storage, code, paper)
    rows = (
        await session.execute(
            select(PaperPage.page_number, PaperPage.text)
            .where(PaperPage.paper_id == paper_id)
            .order_by(PaperPage.page_number)
        )
    ).all()
    title = paper.title

    def match() -> list[CodePlaceOut]:
        texts = clean_pages([row.text for row in rows])
        pages = [(row.page_number, text) for row, text in zip(rows, texts, strict=True)]
        sections = cut_sections(pages, [(item.title, item.page) for item in payload.outline])
        places: list[CodePlaceOut] = []
        for section, wanted in zip(sections, sections_wanted(title, sections), strict=True):
            if not has_code(section):
                continue
            found = [
                _match_out(name, index.codebase, match)
                for name, index in indexes
                for match in index.find(wanted, PER_SECTION, sure=True)
            ]
            if found:
                places.append(CodePlaceOut(title=section.title, page=section.page, matches=found))
        return places

    return await asyncio.to_thread(match) if indexes else []


@router.post("/papers/{paper_id}/code/find", response_model=list[CodeMatchOut])
async def find_in_paper_code(
    paper_id: str, payload: CodeFindIn, session: SessionDep, storage: StorageDep, code: CodeDep
) -> list[CodeMatchOut]:
    """The code that shares the most words with a passage of the paper, or with a search."""
    paper = await load_paper(session, paper_id)
    return await _find(await _read_indexes(session, storage, code, paper), payload.text)


@router.get("/code/papers", response_model=int)
async def papers_with_code(session: SessionDep, folder_id: str | None = None) -> int:
    """How many papers name GitHub or GitLab. A quick count, without opening the PDFs."""
    return len(await _papers(session, folder_id))


@router.get("/code", response_model=list[PaperCodeOut])
async def library_code(
    session: SessionDep, storage: StorageDep, code: CodeDep, folder_id: str | None = None
) -> list[PaperCodeOut]:
    """The repositories of all papers in a folder and the folders in it, or in the library.
    Those only named in a list of references are left out."""
    found: list[PaperCodeOut] = []
    for paper in await _papers(session, folder_id):
        repositories = [
            r for r in await _repositories(session, storage, code, paper) if r.role != "cited"
        ]
        if repositories:
            found.append(
                PaperCodeOut(paper_id=paper.id, title=paper.title, repositories=repositories)
            )
    return found


@router.post("/code/find", response_model=list[CodeMatchOut])
async def find_in_library_code(
    payload: CodeFindIn,
    session: SessionDep,
    storage: StorageDep,
    code: CodeDep,
    folder_id: str | None = None,
) -> list[CodeMatchOut]:
    """Search the code of all papers in a folder, or in the library, that was read."""
    indexes: dict[str, tuple[str, CodeIndex]] = {}
    for paper in await _papers(session, folder_id):
        for name, index in await _read_indexes(session, storage, code, paper, cited=False):
            indexes.setdefault(index.codebase.url.lower(), (name, index))
    return await _find(list(indexes.values()), payload.text)


async def _papers(session: AsyncSession, folder_id: str | None) -> Sequence[Paper]:
    scope = Scope(folder_ids=await with_subfolders(session, folder_id) if folder_id else None)
    names = or_(
        PaperPage.search_text.contains(" github com "),
        PaperPage.search_text.contains(" gitlab com "),
    )
    added = or_(
        *(func.lower(PaperResource.url).contains(site) for site in ("//github.com", "//gitlab.com"))
    )
    query = (
        select(Paper)
        .where(
            *scope.conditions(),
            or_(
                Paper.id.in_(select(PaperPage.paper_id).where(names)),
                Paper.id.in_(
                    select(PaperResource.paper_id).where(added, PaperResource.hidden.is_(False))
                ),
            ),
        )
        .order_by(Paper.created_at.desc(), Paper.id)
    )
    return (await session.scalars(query)).all()


async def _repositories(
    session: AsyncSession, storage: PdfStorage, code: CodeShelf, paper: Paper
) -> list[RepositoryOut]:
    found: list[RepositoryOut] = []
    for link in await listed_resources(session, storage, paper):
        if archive_address(link.url) is None:
            continue
        index = await code.get(link.url)
        found.append(
            RepositoryOut(
                url=link.url,
                name=link.name,
                site=link.site,
                role=link.role,
                code=_codebase_out(index.codebase) if index else None,
            )
        )
    return found


async def _read_indexes(
    session: AsyncSession,
    storage: PdfStorage,
    code: CodeShelf,
    paper: Paper,
    *,
    cited: bool = True,
) -> list[tuple[str, CodeIndex]]:
    """The paper's repositories that were read, each with its name."""
    found: list[tuple[str, CodeIndex]] = []
    for link in await listed_resources(session, storage, paper):
        if archive_address(link.url) is None or (link.role == "cited" and not cited):
            continue
        if index := await code.get(link.url):
            found.append((link.name, index))
    return found


async def _find(indexes: Sequence[tuple[str, CodeIndex]], text: str) -> list[CodeMatchOut]:
    def find() -> list[CodeMatchOut]:
        wanted = passage_wanted(text)
        found = [(n, index, index.find(wanted, PER_REPOSITORY)) for n, index in indexes]
        # The repository with code that has most of the words comes first. Scores alone don't
        # compare between repositories, as a word may be rare in one and common in another.
        found.sort(
            key=lambda one: max(((len(m.shared), m.score) for m in one[2]), default=(0, 0.0)),
            reverse=True,
        )
        return [
            _match_out(name, index.codebase, match)
            for name, index, matches in found
            for match in matches
        ]

    return await asyncio.to_thread(find)


def _codebase_out(codebase: Codebase) -> CodebaseOut:
    return CodebaseOut(
        commit=codebase.commit,
        read_at=datetime.fromisoformat(codebase.read_at),
        about=codebase.about,
        license=codebase.license,
        languages=[LanguageOut(name=name, lines=lines) for name, lines in codebase.languages[:4]],
        files=len(codebase.files),
        partial=codebase.partial,
    )


def _match_out(name: str, codebase: Codebase, match: Match) -> CodeMatchOut:
    at = match.definition
    lines = codebase.by_path[at.path][at.line - 1 : at.end_line]
    snippet = "\n".join(lines[:SNIPPET_LINES])[:SNIPPET_CHARS]
    return CodeMatchOut(
        url=codebase.url,
        repository=name,
        path=at.path,
        name=at.name,
        line=at.line,
        end_line=at.end_line,
        shared=list(match.shared),
        snippet=snippet,
        cut=len(snippet) < len("\n".join(lines)),
        address=codebase.address(at.path, at.line, at.end_line),
    )
