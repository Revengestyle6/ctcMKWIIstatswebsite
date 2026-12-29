"""Allow zero-race free wins in tournament series."""

from alembic import op

revision = "20261228_0025"
down_revision = "20261227_0024"


def replace_constraint(allowed):
    op.drop_constraint("ck_match_special_result", "matches", type_="check")
    op.create_check_constraint(
        "ck_match_special_result",
        "matches",
        f"result_type = 'played' OR (races_played = 0 AND ({allowed}))",
    )


def upgrade():
    # 0023 used an unnamed PostgreSQL CHECK. Its generated suffix depends on DDL history.
    op.execute("""
        DO $$
        DECLARE constraint_name text;
        BEGIN
          SELECT conname INTO STRICT constraint_name FROM pg_constraint
          WHERE conrelid = 'matches'::regclass AND contype = 'c'
            AND pg_get_constraintdef(oid) LIKE '%tournament_id IS NULL%result_type%played%';
          EXECUTE format('ALTER TABLE matches DROP CONSTRAINT %I', constraint_name);
        END $$;
    """)
    replace_constraint(
        "match_type = 'regular' OR (tournament_id IS NOT NULL AND result_type = 'free_win')"
    )


def downgrade():
    op.create_check_constraint(
        "ck_event_played", "matches", "tournament_id IS NULL OR result_type='played'"
    )
    replace_constraint("match_type = 'regular'")
