"""the folder that a literature review is for

Revision ID: 20261231_10
Revises: 20261231_09
Create Date: 2026-12-31 12:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261231_10"
down_revision: str | None = "20261231_09"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("literature_reviews") as batch:
        batch.add_column(sa.Column("folder_id", sa.String(length=32), nullable=True))
        batch.create_foreign_key(
            "fk_literature_reviews_folder_id_folders",
            "folders",
            ["folder_id"],
            ["id"],
            ondelete="SET NULL",
        )
        batch.create_index("ix_literature_reviews_folder_id", ["folder_id"])


def downgrade() -> None:
    with op.batch_alter_table("literature_reviews") as batch:
        batch.drop_index("ix_literature_reviews_folder_id")
        batch.drop_constraint("fk_literature_reviews_folder_id_folders", type_="foreignkey")
        batch.drop_column("folder_id")
