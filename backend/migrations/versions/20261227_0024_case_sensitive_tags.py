"""Allow team tags that differ only in case."""

from alembic import op

revision = "20261227_0024"
down_revision = "20261226_0023"


def _replace_indexes(tag, event_tag):
    op.execute("DROP INDEX uq_team_league_identity_code_tag_ci")
    op.execute(
        "CREATE UNIQUE INDEX uq_team_league_identity_code_tag_ci "
        f"ON team_league_identities (lower(league_code), {tag})"
    )
    op.execute("DROP INDEX uq_event_tag")
    op.execute(
        f"CREATE UNIQUE INDEX uq_event_tag ON team_season_entries (tournament_id, {event_tag})"
    )


def upgrade():
    _replace_indexes("tag", "trim(clan_tag)")


def downgrade():
    _replace_indexes("lower(tag)", "lower(trim(clan_tag))")
