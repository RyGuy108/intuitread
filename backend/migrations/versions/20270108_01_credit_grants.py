"""who was given extra credits, and the first steps that give them

Revision ID: 20270108_01
Revises: 20270107_01
Create Date: 2027-01-08 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20270108_01"
down_revision: str | None = "20270107_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "credit_grants",
        sa.Column("id", sa.String(length=32), nullable=False),
        sa.Column("user_id", sa.String(length=32), nullable=False),
        sa.Column("given_by", sa.String(length=32), nullable=True),
        sa.Column("starter", sa.String(length=20), nullable=True),
        sa.Column("credits", sa.Float(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["given_by"], ["users.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "starter"),
    )
    op.create_index("ix_credit_grants_user_id", "credit_grants", ["user_id"])
    op.create_table(
        "used_starters",
        sa.Column("mailbox", sa.String(length=64), nullable=False),
        sa.Column("starter", sa.String(length=20), nullable=False),
        sa.PrimaryKeyConstraint("mailbox", "starter"),
    )


def downgrade() -> None:
    op.drop_table("used_starters")
    op.drop_table("credit_grants")
