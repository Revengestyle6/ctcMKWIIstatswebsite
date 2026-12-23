"""Store draft and published division schedules.

Revision ID: 20261222_0021
Revises: 20261122_0020
"""

import sqlalchemy as sa
from alembic import op

revision = "20261222_0021"
down_revision = "20261122_0020"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "division_schedules",
        sa.Column(
            "division_id", sa.Integer(), sa.ForeignKey("divisions.division_id"), primary_key=True
        ),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("draft", sa.JSON(), nullable=False),
        sa.Column("published", sa.JSON(none_as_null=True)),
        sa.Column("last_update_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade():
    op.drop_table("division_schedules")
