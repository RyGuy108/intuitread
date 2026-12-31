"""notebooks, the notes pinned to them, the outside sources cited in them, and tags on notes

Revision ID: 20261231_04
Revises: 20261231_03
Create Date: 2026-12-31 00:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261231_04"
down_revision: str | None = "20261231_03"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "notebooks",
        sa.Column("id", sa.String(length=32), nullable=False),
        sa.Column("title", sa.String(length=300), nullable=False),
        sa.Column("folder_id", sa.String(length=32), nullable=True),
        sa.Column("pin_question", sa.Boolean(), server_default=sa.true(), nullable=False),
        sa.Column("content", sa.JSON(), nullable=False),
        sa.Column("excerpt", sa.Text(), nullable=False),
        sa.Column("words", sa.Integer(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("user_id", sa.String(length=32), nullable=False),
        sa.ForeignKeyConstraint(["folder_id"], ["folders.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_notebooks_folder_id", "notebooks", ["folder_id"])
    op.create_index("ix_notebooks_user_id", "notebooks", ["user_id"])
    op.create_table(
        "notebook_pins",
        sa.Column("notebook_id", sa.String(length=32), nullable=False),
        sa.Column("note_id", sa.String(length=32), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("user_id", sa.String(length=32), nullable=False),
        sa.ForeignKeyConstraint(["notebook_id"], ["notebooks.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("notebook_id", "note_id"),
    )
    op.create_index("ix_notebook_pins_user_id", "notebook_pins", ["user_id"])
    op.create_table(
        "outside_sources",
        sa.Column("id", sa.String(length=32), nullable=False),
        sa.Column("title", sa.String(length=500), nullable=False),
        sa.Column("authors", sa.JSON(), nullable=False),
        sa.Column("year", sa.Integer(), nullable=True),
        sa.Column("venue", sa.String(length=300), nullable=True),
        sa.Column("abstract", sa.Text(), nullable=True),
        sa.Column("doi", sa.String(length=200), nullable=True),
        sa.Column("arxiv_id", sa.String(length=50), nullable=True),
        sa.Column("source_url", sa.String(length=1000), nullable=True),
        sa.Column("published_url", sa.String(length=1000), nullable=True),
        sa.Column("volume", sa.String(length=50), nullable=True),
        sa.Column("issue", sa.String(length=50), nullable=True),
        sa.Column("page_range", sa.String(length=50), nullable=True),
        sa.Column("publisher", sa.String(length=300), nullable=True),
        sa.Column("entry_type", sa.String(length=40), nullable=True),
        sa.Column("cite_key", sa.String(length=120), nullable=True),
        sa.Column("details_source", sa.String(length=20), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("user_id", sa.String(length=32), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_outside_sources_arxiv_id", "outside_sources", ["arxiv_id"])
    op.create_index("ix_outside_sources_doi", "outside_sources", ["doi"])
    op.create_index("ix_outside_sources_user_id", "outside_sources", ["user_id"])
    for table in ("highlights", "margin_notes"):
        op.add_column(table, sa.Column("tags", sa.JSON(), server_default="[]", nullable=False))


def downgrade() -> None:
    for table in ("margin_notes", "highlights"):
        op.drop_column(table, "tags")
    op.drop_table("outside_sources")
    op.drop_table("notebook_pins")
    op.drop_table("notebooks")
