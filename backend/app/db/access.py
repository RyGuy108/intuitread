"""Shows each person only what they may see, in every query.

Rather than have each route remember to ask whose a paper is, every ORM statement gets the
conditions below added to it, wherever the table is in it. With nobody signed in nothing is found.

A notebook in the trash is found by no query either, except those run with ``WITH_TRASH``.

Two kinds of access are outside this: Core statements on tables (app.services.deleted_items), which
work on rows found through here first, and the tables of accounts themselves.
"""

from sqlalchemy import ColumnElement, event, false, select
from sqlalchemy.orm import ORMExecuteState, Session, with_loader_criteria
from sqlalchemy.orm.util import LoaderCriteriaOption

from app.core.viewer import current_viewer
from app.db.base import Base
from app.db.models import (
    LiteratureReview,
    Notebook,
    Owned,
    Paper,
    PaperPage,
    PaperResource,
    ReviewPaper,
)

# Of a statement that also finds the notebooks in the trash.
WITH_TRASH = {"with_trash": True}

OWNED: tuple[type[Owned], ...] = tuple(
    m.class_ for m in Base.registry.mappers if issubclass(m.class_, Owned)
)


def _theirs(model: type[Owned], viewer: str | None) -> ColumnElement[bool]:
    return false() if viewer is None else model.user_id == viewer


def _criteria(viewer: str | None, with_trash: bool) -> list[LoaderCriteriaOption]:
    papers = select(Paper.id).where(_theirs(Paper, viewer))
    reviews = select(LiteratureReview.id).where(_theirs(LiteratureReview, viewer))
    in_use = [] if with_trash else [Notebook.deleted_at.is_(None)]
    return [
        *(with_loader_criteria(Notebook, each, include_aliases=True) for each in in_use),
        *(with_loader_criteria(m, _theirs(m, viewer), include_aliases=True) for m in OWNED),
        with_loader_criteria(PaperPage, PaperPage.paper_id.in_(papers), include_aliases=True),
        with_loader_criteria(
            PaperResource, PaperResource.paper_id.in_(papers), include_aliases=True
        ),
        with_loader_criteria(ReviewPaper, ReviewPaper.review_id.in_(reviews), include_aliases=True),
    ]


@event.listens_for(Session, "do_orm_execute")
def only_what_the_viewer_may_see(state: ORMExecuteState) -> None:
    if state.is_column_load or state.is_relationship_load:
        return  # more of a row that was found through here
    if state.is_select or state.is_update or state.is_delete:
        with_trash = bool(state.execution_options.get("with_trash"))
        state.statement = state.statement.options(*_criteria(current_viewer(), with_trash))
