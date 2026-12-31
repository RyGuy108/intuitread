"""which members of a team use AI on its plan, as only they are paid for

Revision ID: 20261231_06
Revises: 20261231_05
Create Date: 2026-12-31 02:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261231_06"
down_revision: str | None = "20261231_05"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "team_members",
        sa.Column("uses_ai", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    # Until now everyone in a team was counted.
    op.execute("UPDATE team_members SET uses_ai = true")
    op.create_table(
        "ended_seats",
        sa.Column("team_id", sa.String(32), nullable=False),
        sa.Column("user_id", sa.String(32), nullable=False),
        sa.Column("papers", sa.Integer(), nullable=False),
        sa.Column("usd", sa.Float(), nullable=False),
        sa.Column("until", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["team_id"], ["teams.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("team_id", "user_id"),
    )


def downgrade() -> None:
    op.drop_table("ended_seats")
    op.drop_column("team_members", "uses_ai")
