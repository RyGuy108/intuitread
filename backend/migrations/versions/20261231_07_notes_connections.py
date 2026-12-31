"""notes kept up to date in Obsidian and Notion

Revision ID: 20261231_07
Revises: 20261231_06
Create Date: 2026-12-31 01:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261231_07"
down_revision: str | None = "20261231_06"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "notes_connections",
        sa.Column("id", sa.String(length=32), nullable=False),
        sa.Column("app", sa.String(length=20), nullable=False),
        sa.Column("home", sa.Text(), nullable=False),
        sa.Column("name", sa.String(length=300), nullable=False),
        sa.Column("on", sa.Boolean(), nullable=False),
        sa.Column("problem", sa.Text(), nullable=True),
        sa.Column("synced_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("user_id", sa.String(length=32), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "app"),
    )
    op.create_index("ix_notes_connections_user_id", "notes_connections", ["user_id"])
    op.create_table(
        "sent_notes",
        sa.Column("id", sa.String(length=32), nullable=False),
        sa.Column("paper_id", sa.String(length=32), nullable=True),
        sa.Column("notebook_id", sa.String(length=32), nullable=True),
        sa.Column("app", sa.String(length=20), nullable=False),
        sa.Column("home", sa.Text(), nullable=False),
        sa.Column("place", sa.Text(), nullable=False),
        sa.Column("items", sa.JSON(), nullable=False),
        sa.Column("fingerprint", sa.String(length=64), nullable=False),
        sa.Column("left", sa.Integer(), nullable=False),
        sa.Column("gone", sa.Boolean(), nullable=False),
        sa.Column("user_id", sa.String(length=32), nullable=False),
        sa.ForeignKeyConstraint(["paper_id"], ["papers.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["notebook_id"], ["notebooks.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "app", "home", "paper_id"),
        sa.UniqueConstraint(
            "user_id", "app", "home", "notebook_id", name="uq_sent_notes_notebook_id"
        ),
    )
    op.create_index("ix_sent_notes_paper_id", "sent_notes", ["paper_id"])
    op.create_index("ix_sent_notes_notebook_id", "sent_notes", ["notebook_id"])
    op.create_index("ix_sent_notes_user_id", "sent_notes", ["user_id"])


def downgrade() -> None:
    op.drop_table("sent_notes")
    op.drop_table("notes_connections")
