"""reviews that run overnight

Revision ID: 20261227_01
Revises: 20261225_01
Create Date: 2026-12-27 04:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261227_01"
down_revision: str | None = "20261225_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "literature_reviews",
        sa.Column("overnight", sa.Boolean(), server_default=sa.false(), nullable=False),
    )


def downgrade() -> None:
    op.drop_column("literature_reviews", "overnight")
