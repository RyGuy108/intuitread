"""calls paid for by the reader's ChatGPT plan

Revision ID: 20261224_06
Revises: 20261224_05
Create Date: 2026-12-24 05:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261224_06"
down_revision: str | None = "20261224_05"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "ai_calls",
        sa.Column("on_plan", sa.Boolean(), server_default=sa.false(), nullable=False),
    )


def downgrade() -> None:
    op.drop_column("ai_calls", "on_plan")
