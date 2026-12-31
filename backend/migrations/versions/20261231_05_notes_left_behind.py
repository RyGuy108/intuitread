"""notes that stay with a team when their writer leaves, and why a paper matters to a team

Revision ID: 20261231_05
Revises: 20261231_04
Create Date: 2026-12-31 01:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261231_05"
down_revision: str | None = "20261231_04"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "team_members",
        sa.Column("leaves_notes", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column("team_papers", sa.Column("why", sa.Text(), nullable=False, server_default=""))
    with op.batch_alter_table("note_shares") as batch:
        batch.alter_column("user_id", existing_type=sa.String(32), nullable=True)
        batch.add_column(sa.Column("kept", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.execute("DELETE FROM note_shares WHERE user_id IS NULL")
    with op.batch_alter_table("note_shares") as batch:
        batch.drop_column("kept")
        batch.alter_column("user_id", existing_type=sa.String(32), nullable=False)
    op.drop_column("team_papers", "why")
    op.drop_column("team_members", "leaves_notes")
