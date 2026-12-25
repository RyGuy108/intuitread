"""why a paper was saved

Revision ID: 20261225_01
Revises: 20261224_32
Create Date: 2026-12-25 04:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261225_01"
down_revision: str | None = "20261224_32"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("papers", sa.Column("saved_note", sa.Text(), server_default="", nullable=False))


def downgrade() -> None:
    op.drop_column("papers", "saved_note")
