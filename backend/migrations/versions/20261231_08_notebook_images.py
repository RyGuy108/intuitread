"""the reader's own pictures in notebooks: add notebook_images

Revision ID: 20261231_08
Revises: 20261231_07
Create Date: 2026-12-31 02:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261231_08"
down_revision: str | None = "20261231_07"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "notebook_images",
        sa.Column("id", sa.String(length=32), nullable=False),
        sa.Column("file_key", sa.String(length=200), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("user_id", sa.String(length=32), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_notebook_images_user_id", "notebook_images", ["user_id"])


def downgrade() -> None:
    op.drop_table("notebook_images")
