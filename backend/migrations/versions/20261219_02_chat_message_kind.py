"""explanations live in the chat: add kind and extra to chat messages

Revision ID: 20261219_02
Revises: 20261219_01
Create Date: 2026-12-19 16:10:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261219_02"
down_revision: str | None = "20261219_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "chat_messages",
        sa.Column("kind", sa.String(length=20), server_default="chat", nullable=False),
    )
    op.add_column(
        "chat_messages",
        sa.Column("extra", sa.JSON(), server_default="{}", nullable=False),
    )


def downgrade() -> None:
    op.drop_column("chat_messages", "extra")
    op.drop_column("chat_messages", "kind")
