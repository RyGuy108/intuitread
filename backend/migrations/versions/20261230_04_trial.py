"""a free month of Pro, once for each person, and Enterprise is called Team

Revision ID: 20261230_04
Revises: 20261230_03
Create Date: 2026-12-30 06:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261230_04"
down_revision: str | None = "20261230_03"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column("trial_used", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.execute("UPDATE users SET trial_used = true WHERE plan <> 'free'")
    op.create_table("used_trials", sa.Column("mailbox", sa.String(64), primary_key=True))
    op.execute("UPDATE users SET plan = 'team' WHERE plan = 'enterprise'")


def downgrade() -> None:
    op.execute("UPDATE users SET plan = 'enterprise' WHERE plan = 'team'")
    op.drop_table("used_trials")
    # A trial that goes on is not known without this.
    op.execute("UPDATE users SET plan = 'free', plan_since = NULL WHERE plan = 'trial'")
    op.drop_column("users", "trial_used")
