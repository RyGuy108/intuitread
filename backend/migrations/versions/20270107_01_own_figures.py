"""the reader's own figures

Revision ID: 20270107_01
Revises: 20270106_01
Create Date: 2027-01-07 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20270107_01"
down_revision: str | None = "20270106_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("notebook_images") as batch:
        batch.add_column(sa.Column("kept", sa.Boolean(), server_default=sa.false(), nullable=False))
        batch.add_column(sa.Column("caption", sa.Text(), server_default="", nullable=False))
        batch.add_column(sa.Column("folder_id", sa.String(length=32), nullable=True))
        batch.create_foreign_key(
            "fk_notebook_images_folder_id", "folders", ["folder_id"], ["id"], ondelete="SET NULL"
        )
        batch.create_index("ix_notebook_images_folder_id", ["folder_id"])


def downgrade() -> None:
    with op.batch_alter_table("notebook_images") as batch:
        batch.drop_index("ix_notebook_images_folder_id")
        batch.drop_constraint("fk_notebook_images_folder_id", type_="foreignkey")
        batch.drop_column("folder_id")
        batch.drop_column("caption")
        batch.drop_column("kept")
