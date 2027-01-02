"""recordings and files beside the reader's own figures

Revision ID: 20270109_01
Revises: 20270108_01
Create Date: 2027-01-09 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20270109_01"
down_revision: str | None = "20270108_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("notebook_images") as batch:
        batch.add_column(sa.Column("kind", sa.String(20), server_default="picture", nullable=False))
        batch.add_column(sa.Column("name", sa.String(300), server_default="", nullable=False))
        batch.add_column(sa.Column("size", sa.Integer(), server_default="0", nullable=False))


def downgrade() -> None:
    # Only a picture can be read by what came before.
    op.execute("DELETE FROM notebook_images WHERE kind != 'picture'")
    with op.batch_alter_table("notebook_images") as batch:
        batch.drop_column("size")
        batch.drop_column("name")
        batch.drop_column("kind")
