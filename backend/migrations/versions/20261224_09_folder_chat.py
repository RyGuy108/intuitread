"""a chat about the papers of a folder: add list_messages.folder_id

Revision ID: 20261224_09
Revises: 20261224_08
Create Date: 2026-12-24 18:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261224_09"
down_revision: str | None = "20261224_08"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("list_messages", sa.Column("folder_id", sa.String(length=32), nullable=True))
    op.create_index("ix_list_messages_folder_id", "list_messages", ["folder_id"])
    with op.batch_alter_table("list_messages") as batch:
        batch.create_foreign_key(
            "list_messages_folder_id_fkey", "folders", ["folder_id"], ["id"], ondelete="CASCADE"
        )


def downgrade() -> None:
    op.drop_constraint("list_messages_folder_id_fkey", "list_messages", type_="foreignkey")
    op.drop_index("ix_list_messages_folder_id", table_name="list_messages")
    op.drop_column("list_messages", "folder_id")
