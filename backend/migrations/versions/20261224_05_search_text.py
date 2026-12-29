"""search inside papers: add paper_pages.search_text and fill it for papers already added

Revision ID: 20261224_05
Revises: 20261224_04
Create Date: 2026-12-24 04:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from app.domain.search_text import search_text
from app.services.pdf_text import clean_pages

revision: str = "20261224_05"
down_revision: str | None = "20261224_04"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "paper_pages", sa.Column("search_text", sa.Text(), nullable=False, server_default="")
    )
    pages = sa.table(
        "paper_pages",
        sa.column("paper_id", sa.String),
        sa.column("page_number", sa.Integer),
        sa.column("text", sa.Text),
        sa.column("search_text", sa.Text),
    )
    connection = op.get_bind()
    fill = (
        sa.update(pages)
        .where(pages.c.paper_id == sa.bindparam("paper"), pages.c.page_number == sa.bindparam("n"))
        .values(search_text=sa.bindparam("words"))
    )
    # One paper at a time: a word split over two lines is mended by how the rest spells it.
    for paper_id in connection.scalars(sa.select(pages.c.paper_id).distinct()).all():
        rows = connection.execute(
            sa.select(pages.c.page_number, pages.c.text)
            .where(pages.c.paper_id == paper_id)
            .order_by(pages.c.page_number)
        ).all()
        texts = clean_pages([row.text for row in rows])
        connection.execute(
            fill,
            [
                {"paper": paper_id, "n": row.page_number, "words": search_text(text)}
                for row, text in zip(rows, texts, strict=True)
            ],
        )
    if connection.dialect.name != "postgresql":
        return  # SQLite, in the desktop app, has no such index
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    op.create_index(
        "ix_paper_pages_search_text",
        "paper_pages",
        ["search_text"],
        postgresql_using="gin",
        postgresql_ops={"search_text": "gin_trgm_ops"},
    )


def downgrade() -> None:
    op.drop_index("ix_paper_pages_search_text", table_name="paper_pages")
    op.drop_column("paper_pages", "search_text")
