"""which Zotero note or highlight one of ours was brought in from

Revision ID: 20261231_02
Revises: 20261231_01
Create Date: 2026-12-31 00:20:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261231_02"
down_revision: str | None = "20261231_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("highlights", sa.Column("zotero_key", sa.String(8), nullable=True))
    op.add_column("margin_notes", sa.Column("zotero_key", sa.String(8), nullable=True))


def downgrade() -> None:
    op.drop_column("margin_notes", "zotero_key")
    op.drop_column("highlights", "zotero_key")
