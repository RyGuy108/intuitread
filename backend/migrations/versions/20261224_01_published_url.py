"""published page of a paper

Revision ID: 20261224_01
Revises: 20261221_02
Create Date: 2026-12-24 01:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261224_01"
down_revision: str | None = "20261221_02"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("papers", sa.Column("published_url", sa.String(length=1000), nullable=True))


def downgrade() -> None:
    op.drop_column("papers", "published_url")
