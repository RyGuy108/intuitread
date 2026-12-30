"""teams: members, folders, papers and shared notes

Revision ID: 20261224_31
Revises: 20261224_30
Create Date: 2026-12-24 23:50:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261224_31"
down_revision: str | None = "20261224_30"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _id() -> sa.Column[str]:
    return sa.Column("id", sa.String(length=32), primary_key=True, nullable=False)


def _ref(
    name: str, target: str, *, gone: str = "CASCADE", key: bool = False, index: bool = True
) -> sa.Column[str]:
    return sa.Column(
        name,
        sa.String(length=32),
        sa.ForeignKey(f"{target}.id", ondelete=gone),
        primary_key=key,
        nullable=gone == "SET NULL",
        index=index,
    )


def _moment(name: str) -> sa.Column[sa.DateTime]:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=False)


def upgrade() -> None:
    op.create_table(
        "teams",
        _id(),
        sa.Column("name", sa.String(length=120), nullable=False),
        _moment("created_at"),
    )
    op.create_table(
        "team_members",
        _ref("team_id", "teams", key=True, index=False),
        _ref("user_id", "users", key=True),
        sa.Column("role", sa.String(length=20), nullable=False),
        _moment("joined_at"),
    )
    op.add_column("invites", sa.Column("team_id", sa.String(length=32), nullable=True))
    op.create_index("ix_invites_team_id", "invites", ["team_id"])
    with op.batch_alter_table("invites") as batch:
        batch.create_foreign_key(
            "fk_invites_team_id_teams", "teams", ["team_id"], ["id"], ondelete="CASCADE"
        )
    op.create_table(
        "team_folders",
        _id(),
        _ref("team_id", "teams"),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("access", sa.String(length=10), nullable=False),
        sa.Column("people", sa.JSON(), nullable=False),
        _ref("created_by", "users", gone="SET NULL", index=False),
        _moment("created_at"),
    )
    op.create_table(
        "team_papers",
        _id(),
        sa.Column("title", sa.String(length=500), nullable=False),
        sa.Column("authors", sa.JSON(), nullable=False),
        sa.Column("year", sa.Integer(), nullable=True),
        sa.Column("venue", sa.String(length=300), nullable=True),
        sa.Column("abstract", sa.Text(), nullable=True),
        sa.Column("doi", sa.String(length=200), nullable=True, index=True),
        sa.Column("arxiv_id", sa.String(length=50), nullable=True, index=True),
        sa.Column("source_url", sa.String(length=1000), nullable=True),
        sa.Column("published_url", sa.String(length=1000), nullable=True),
        sa.Column("volume", sa.String(length=50), nullable=True),
        sa.Column("issue", sa.String(length=50), nullable=True),
        sa.Column("page_range", sa.String(length=50), nullable=True),
        sa.Column("publisher", sa.String(length=300), nullable=True),
        sa.Column("entry_type", sa.String(length=40), nullable=True),
        sa.Column("cite_key", sa.String(length=120), nullable=True),
        sa.Column("details_source", sa.String(length=20), nullable=True),
        _ref("folder_id", "team_folders"),
        sa.Column("page_count", sa.Integer(), nullable=False),
        sa.Column("file_hash", sa.String(length=64), nullable=False),
        sa.Column("pdf_key", sa.String(length=200), nullable=True),
        _ref("added_by", "users", gone="SET NULL", index=False),
        _moment("created_at"),
    )
    op.create_table(
        "team_copies",
        _ref("team_paper_id", "team_papers", key=True, index=False),
        _ref("user_id", "users", key=True, index=False),
        _ref("paper_id", "papers"),
        sa.Column("same_file", sa.Boolean(), nullable=False),
    )
    op.create_table(
        "note_shares",
        _id(),
        _ref("team_paper_id", "team_papers"),
        _ref("user_id", "users"),
        sa.Column("kind", sa.String(length=20), nullable=False),
        sa.Column("note_id", sa.String(length=32), nullable=False, index=True),
        _moment("created_at"),
        sa.UniqueConstraint("team_paper_id", "kind", "note_id"),
    )
    op.create_table(
        "note_replies",
        _id(),
        _ref("share_id", "note_shares"),
        _ref("user_id", "users"),
        sa.Column("text", sa.Text(), nullable=False),
        _moment("created_at"),
    )


def downgrade() -> None:
    for table in ("note_replies", "note_shares", "team_copies", "team_papers", "team_folders"):
        op.drop_table(table)
    op.drop_column("invites", "team_id")
    op.drop_table("team_members")
    op.drop_table("teams")
