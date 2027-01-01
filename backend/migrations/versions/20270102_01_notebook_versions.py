"""earlier versions of a notebook, and a trash

Revision ID: 20270102_01
Revises: 20270101_02
Create Date: 2027-01-02 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20270102_01"
down_revision: str | None = "20270101_02"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("notebooks") as batch:
        batch.add_column(sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True))
        batch.create_index("ix_notebooks_deleted_at", ["deleted_at"])
    op.create_table(
        "notebook_versions",
        sa.Column("id", sa.String(length=32), nullable=False),
        sa.Column("notebook_id", sa.String(length=32), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("content", sa.JSON(), nullable=False),
        sa.Column("words", sa.Integer(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("written_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("user_id", sa.String(length=32), nullable=False),
        sa.ForeignKeyConstraint(["notebook_id"], ["notebooks.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_notebook_versions_notebook_id", "notebook_versions", ["notebook_id"])
    op.create_index("ix_notebook_versions_user_id", "notebook_versions", ["user_id"])


def downgrade() -> None:
    op.drop_table("notebook_versions")
    # Without the column they would be back among the others: what was deleted stays deleted.
    op.execute("DELETE FROM notebooks WHERE deleted_at IS NOT NULL")
    with op.batch_alter_table("notebooks") as batch:
        batch.drop_index("ix_notebooks_deleted_at")
        batch.drop_column("deleted_at")
