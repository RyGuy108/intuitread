"""a chat beside a notebook: add list_messages.notebook_id

Revision ID: 20261231_07
Revises: 20261231_06
Create Date: 2026-12-31 01:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261231_07"
down_revision: str | None = "20261231_06"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("list_messages", sa.Column("notebook_id", sa.String(length=32), nullable=True))
    op.create_index("ix_list_messages_notebook_id", "list_messages", ["notebook_id"])
    with op.batch_alter_table("list_messages") as batch:
        batch.create_foreign_key(
            "list_messages_notebook_id_fkey",
            "notebooks",
            ["notebook_id"],
            ["id"],
            ondelete="CASCADE",
        )


def downgrade() -> None:
    op.drop_constraint("list_messages_notebook_id_fkey", "list_messages", type_="foreignkey")
    op.drop_index("ix_list_messages_notebook_id", table_name="list_messages")
    op.drop_column("list_messages", "notebook_id")
