"""which review ratings are only a first pass

Revision ID: 20261224_04
Revises: 20261224_03
Create Date: 2026-12-24 04:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261224_04"
down_revision: str | None = "20261224_03"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Reviews made before this had every paper rated by the strongest model.
    op.add_column(
        "review_papers",
        sa.Column("checked", sa.Boolean(), server_default=sa.true(), nullable=False),
    )


def downgrade() -> None:
    op.drop_column("review_papers", "checked")
