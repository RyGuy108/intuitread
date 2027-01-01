"""which works were retracted, by their DOI

Revision ID: 20270103_01
Revises: 20270102_01
Create Date: 2027-01-03 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20270103_01"
down_revision: str | None = "20270102_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "retraction_checks",
        sa.Column("doi", sa.String(length=200), nullable=False),
        sa.Column("retracted", sa.Boolean(), nullable=False),
        sa.Column("checked_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("doi"),
    )


def downgrade() -> None:
    op.drop_table("retraction_checks")
