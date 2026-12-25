"""Distinguish manual registration, removal and match-discovered participation."""

import sqlalchemy as sa
from alembic import op

revision = "20261225_0022"
down_revision = "20261222_0021"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("player_season_entries", sa.Column("roster_active", sa.Boolean(), nullable=True))


def downgrade():
    op.drop_column("player_season_entries", "roster_active")
