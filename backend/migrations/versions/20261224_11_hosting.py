"""hosting: plans, what counts towards them, and invitations

Revision ID: 20261224_11
Revises: 20261224_10
Create Date: 2026-12-24 23:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261224_11"
down_revision: str | None = "20261224_10"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "users", sa.Column("plan", sa.String(length=20), nullable=False, server_default="free")
    )
    op.create_table(
        "invites",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("token_hash", sa.String(length=64), nullable=False, unique=True),
        sa.Column("email", sa.String(length=254), nullable=False, index=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_table(
        "paper_starts",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("paper_id", sa.String(length=32), nullable=False),
        sa.Column(
            "user_id",
            sa.String(length=32),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("user_id", "paper_id"),
    )


def downgrade() -> None:
    op.drop_table("paper_starts")
    op.drop_table("invites")
    op.drop_column("users", "plan")
