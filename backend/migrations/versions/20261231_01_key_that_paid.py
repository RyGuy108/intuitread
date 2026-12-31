"""which API key paid for a call to the AI

Revision ID: 20261231_01
Revises: 20261230_04
Create Date: 2026-12-31 00:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261231_01"
down_revision: str | None = "20261230_04"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("ai_calls", sa.Column("key_id", sa.String(40), nullable=True))


def downgrade() -> None:
    op.drop_column("ai_calls", "key_id")
