"""a workspace for each member of a team

Revision ID: 20270101_02
Revises: 20270101_01
Create Date: 2027-01-01 20:00:00
"""

from collections.abc import Sequence
from datetime import UTC, datetime
from uuid import uuid4

import sqlalchemy as sa
from alembic import op

revision: str = "20270101_02"
down_revision: str | None = "20270101_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("folders") as batch:
        batch.add_column(sa.Column("team_id", sa.String(length=32), nullable=True))
        batch.create_foreign_key(
            "folders_team_id_fkey", "teams", ["team_id"], ["id"], ondelete="SET NULL"
        )
        batch.create_index("ix_folders_team_id", ["team_id"])
    connection = op.get_bind()
    members = connection.execute(
        sa.text(
            "SELECT m.user_id, t.id AS team_id, t.name FROM team_members m"
            " JOIN teams t ON t.id = m.team_id"
        )
    ).mappings()
    rows = [
        {**member, "id": uuid4().hex, "created_at": datetime.now(UTC)} for member in members.all()
    ]
    if rows:
        folders = sa.table(
            "folders",
            sa.column("id", sa.String),
            sa.column("user_id", sa.String),
            sa.column("team_id", sa.String),
            sa.column("name", sa.String),
            sa.column("created_at", sa.DateTime(timezone=True)),
        )
        op.bulk_insert(folders, rows)


def downgrade() -> None:
    with op.batch_alter_table("folders") as batch:
        batch.drop_index("ix_folders_team_id")
        batch.drop_constraint("folders_team_id_fkey", type_="foreignkey")
        batch.drop_column("team_id")
