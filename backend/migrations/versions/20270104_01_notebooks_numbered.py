"""whether a notebook numbers its figures, tables and equations

Revision ID: 20270104_01
Revises: 20270103_01
Create Date: 2027-01-04 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20270104_01"
down_revision: str | None = "20270103_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("notebooks") as batch:
        batch.add_column(
            sa.Column("numbered", sa.Boolean(), server_default=sa.false(), nullable=False)
        )


def downgrade() -> None:
    with op.batch_alter_table("notebooks") as batch:
        batch.drop_column("numbered")
