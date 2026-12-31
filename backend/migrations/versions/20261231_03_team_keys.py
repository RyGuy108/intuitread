"""API keys that a team adds, kept encrypted

Revision ID: 20261231_03
Revises: 20261231_02
Create Date: 2026-12-31 01:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261231_03"
down_revision: str | None = "20261231_02"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "team_keys",
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column(
            "team_id", sa.String(32), sa.ForeignKey("teams.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column("provider", sa.String(20), nullable=False),
        sa.Column("name", sa.String(60), nullable=False),
        sa.Column("locked", sa.Text(), nullable=False),
        sa.Column(
            "added_by", sa.String(32), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_team_keys_team_id", "team_keys", ["team_id"])
    op.create_index("ix_team_keys_added_by", "team_keys", ["added_by"])


def downgrade() -> None:
    op.drop_table("team_keys")
