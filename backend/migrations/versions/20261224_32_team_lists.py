"""team reviews, who keeps what in them, and team reading maps

Revision ID: 20261224_32
Revises: 20261224_31
Create Date: 2026-12-24 23:55:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261224_32"
down_revision: str | None = "20261224_31"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _id() -> sa.Column[str]:
    return sa.Column("id", sa.String(length=32), primary_key=True, nullable=False)


def _ref(name: str, target: str, *, key: bool = False) -> sa.Column[str]:
    return sa.Column(
        name,
        sa.String(length=32),
        sa.ForeignKey(f"{target}.id", ondelete="CASCADE"),
        primary_key=key,
        nullable=False,
        index=not key,
    )


def _sharer() -> sa.Column[str]:
    return sa.Column(
        "shared_by",
        sa.String(length=32),
        sa.ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )


def _moment(name: str) -> sa.Column[sa.DateTime]:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=False)


def upgrade() -> None:
    op.create_table(
        "team_reviews",
        _id(),
        _ref("folder_id", "team_folders"),
        sa.Column("source_id", sa.String(length=32), nullable=False),
        sa.Column("question", sa.Text(), nullable=False),
        sa.Column("year_from", sa.Integer(), nullable=True),
        sa.Column("year_to", sa.Integer(), nullable=True),
        sa.Column("depth", sa.String(length=20), nullable=False),
        sa.Column("queries", sa.JSON(), nullable=False),
        sa.Column("criteria", sa.JSON(), nullable=False),
        sa.Column("themes", sa.JSON(), nullable=False),
        sa.Column("stats", sa.JSON(), nullable=False),
        _sharer(),
        _moment("searched_at"),
        _moment("created_at"),
    )
    op.create_table(
        "team_review_papers",
        _id(),
        _ref("review_id", "team_reviews"),
        sa.Column("record", sa.JSON(), nullable=False),
        sa.Column("sources", sa.JSON(), nullable=False),
        sa.Column("found_by", sa.String(length=20), nullable=False),
        sa.Column("score", sa.Integer(), nullable=True),
        sa.Column("checked", sa.Boolean(), server_default=sa.true(), nullable=False),
        sa.Column("search_score", sa.Float(), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("quote", sa.Text(), nullable=False),
        sa.Column("theme", sa.String(length=120), nullable=False),
        sa.Column("assigned", sa.JSON(), nullable=False),
    )
    op.create_table(
        "team_calls",
        _ref("paper_id", "team_review_papers", key=True),
        _ref("user_id", "users", key=True),
        sa.Column("decision", sa.String(length=10), nullable=False),
    )
    op.create_table(
        "team_maps",
        _id(),
        _ref("folder_id", "team_folders"),
        sa.Column("source_id", sa.String(length=32), nullable=False),
        sa.Column("topic", sa.String(length=300), nullable=False),
        sa.Column("items", sa.JSON(), nullable=False),
        _sharer(),
        _moment("created_at"),
    )


def downgrade() -> None:
    for table in ("team_maps", "team_calls", "team_review_papers", "team_reviews"):
        op.drop_table(table)
