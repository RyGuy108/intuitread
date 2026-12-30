"""what Free costs altogether, and one Free allowance for each mailbox

Revision ID: 20261230_03
Revises: 20261230_02
Create Date: 2026-12-30 05:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261230_03"
down_revision: str | None = "20261230_02"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "free_use",
        sa.Column("day", sa.Date(), primary_key=True),
        sa.Column("usd", sa.Float(), nullable=False),
    )
    op.create_table(
        "used_allowances",
        sa.Column("mailbox", sa.String(64), primary_key=True),
        sa.Column("papers", sa.Integer(), nullable=False),
        sa.Column("usd", sa.Float(), nullable=False),
        sa.Column("until", sa.DateTime(timezone=True), nullable=False),
    )
    with op.batch_alter_table("users") as users:
        users.add_column(sa.Column("mailbox", sa.String(64), nullable=True))
        users.create_unique_constraint("uq_users_mailbox", ["mailbox"])
    with op.batch_alter_table("email_checks") as checks:
        checks.add_column(sa.Column("invite_id", sa.String(32), nullable=True))
        checks.create_foreign_key(
            "fk_email_checks_invite_id_invites",
            "invites",
            ["invite_id"],
            ["id"],
            ondelete="CASCADE",
        )


def downgrade() -> None:
    with op.batch_alter_table("email_checks") as checks:
        checks.drop_constraint("fk_email_checks_invite_id_invites", type_="foreignkey")
        checks.drop_column("invite_id")
    with op.batch_alter_table("users") as users:
        users.drop_constraint("uq_users_mailbox", type_="unique")
        users.drop_column("mailbox")
    op.drop_table("used_allowances")
    op.drop_table("free_use")
