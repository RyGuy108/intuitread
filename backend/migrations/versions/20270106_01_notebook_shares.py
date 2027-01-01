"""links to read a notebook and comment on it

Revision ID: 20270106_01
Revises: 20270105_01
Create Date: 2027-01-06 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20270106_01"
down_revision: str | None = "20270105_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("notebook_comments") as batch:
        batch.add_column(
            sa.Column("author", sa.String(length=80), server_default="", nullable=False)
        )
    op.create_table(
        "notebook_shares",
        sa.Column("notebook_id", sa.String(length=32), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("user_id", sa.String(length=32), nullable=False),
        sa.ForeignKeyConstraint(["notebook_id"], ["notebooks.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("notebook_id"),
        sa.UniqueConstraint("token_hash"),
    )
    op.create_index("ix_notebook_shares_user_id", "notebook_shares", ["user_id"])


def downgrade() -> None:
    op.drop_table("notebook_shares")
    # Without their names, what visitors wrote would read as the owner's.
    op.execute("DELETE FROM notebook_comments WHERE author <> ''")
    with op.batch_alter_table("notebook_comments") as batch:
        batch.drop_column("author")
