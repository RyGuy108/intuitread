"""a chat inside each literature review and reading map: add list_messages

Revision ID: 20261224_02
Revises: 20261224_01
Create Date: 2026-12-24 02:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261224_02"
down_revision: str | None = "20261224_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "list_messages",
        sa.Column("id", sa.String(length=32), nullable=False),
        sa.Column("review_id", sa.String(length=32), nullable=True),
        sa.Column("map_id", sa.String(length=32), nullable=True),
        sa.Column("role", sa.String(length=20), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("quotes", sa.JSON(), nullable=False),
        sa.Column("papers", sa.JSON(), nullable=False),
        sa.Column("extra", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["map_id"], ["reading_maps.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["review_id"], ["literature_reviews.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_list_messages_map_id", "list_messages", ["map_id"])
    op.create_index("ix_list_messages_review_id", "list_messages", ["review_id"])


def downgrade() -> None:
    op.drop_index("ix_list_messages_review_id", table_name="list_messages")
    op.drop_index("ix_list_messages_map_id", table_name="list_messages")
    op.drop_table("list_messages")
