"""what a folder's papers are being read for

Revision ID: 20261229_02
Revises: 20261229_01
Create Date: 2026-12-29 23:40:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261229_02"
down_revision: str | None = "20261229_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("folders", sa.Column("topic", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("folders", "topic")
