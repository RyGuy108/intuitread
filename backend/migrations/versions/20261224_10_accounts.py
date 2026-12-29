"""accounts: who everything belongs to

Everything there is so far belongs to the person at this computer. The first account made here
becomes that person (app.core.viewer.LOCAL_USER_ID).

Revision ID: 20261224_10
Revises: 20261224_09
Create Date: 2026-12-24 22:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261224_10"
down_revision: str | None = "20261224_09"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

OWNED = (
    "folders",
    "papers",
    "web_links",
    "highlights",
    "margin_notes",
    "chat_messages",
    "ai_calls",
    "library_messages",
    "literature_reviews",
    "reading_maps",
    "list_messages",
)


def _moment(name: str, nullable: bool = False) -> sa.Column[sa.DateTime]:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def _user() -> sa.Column[str]:
    return sa.Column(
        "user_id",
        sa.String(length=32),
        sa.ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )


def upgrade() -> None:
    users = op.create_table(
        "users",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("email", sa.String(length=254), nullable=True, unique=True),
        sa.Column("name", sa.String(length=120), nullable=False, server_default=""),
        sa.Column("password_hash", sa.String(length=200), nullable=True),
        _moment("created_at"),
    )
    op.execute(users.insert().values(id="local", name="", created_at=sa.func.now()))
    op.create_table(
        "sign_ins",
        sa.Column("token_hash", sa.String(length=64), primary_key=True),
        _user(),
        _moment("created_at"),
        _moment("expires_at"),
    )
    op.create_table(
        "access_keys",
        sa.Column("id", sa.String(length=32), primary_key=True),
        _user(),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("key_hash", sa.String(length=64), nullable=False, unique=True),
        sa.Column("ending", sa.String(length=8), nullable=False),
        _moment("created_at"),
        _moment("last_used_at", nullable=True),
    )
    op.create_table(
        "password_resets",
        sa.Column("token_hash", sa.String(length=64), primary_key=True),
        _user(),
        _moment("expires_at"),
    )
    for table in OWNED:
        op.add_column(
            table,
            sa.Column("user_id", sa.String(length=32), nullable=False, server_default="local"),
        )
        # From now on whoever saves something has to be named.
        with op.batch_alter_table(table) as batch:
            batch.alter_column("user_id", server_default=None)
            batch.create_index(f"ix_{table}_user_id", ["user_id"])
            batch.create_foreign_key(
                f"fk_{table}_user_id_users", "users", ["user_id"], ["id"], ondelete="CASCADE"
            )


def downgrade() -> None:
    for table in OWNED:
        op.drop_column(table, "user_id")
    for table in ("password_resets", "access_keys", "sign_ins", "users"):
        op.drop_table(table)
