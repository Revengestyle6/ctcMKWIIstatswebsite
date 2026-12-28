"""Stage event ownership before relaxing league columns."""

from alembic import op

revision = "20261226_0023"
down_revision = "20261225_0022"

owned = (
    "team_season_entries",
    "player_season_entries",
    "source_files",
    "playoff_series",
    "matches",
)
paired = ("matches", "playoff_series", "review_submissions")


def upgrade():
    op.execute("""
    CREATE TABLE tournaments (
        tournament_id serial PRIMARY KEY, host text NOT NULL CHECK(host IN ('ctc','gsc')),
        slug text NOT NULL, name text NOT NULL, short_name text, logo_ref text,
        accent text NOT NULL, time_zone text NOT NULL, field_size int NOT NULL CHECK(field_size>=2),
        status text NOT NULL CHECK(status IN ('draft','upcoming','in_progress','completed')),
        revision int NOT NULL, published_revision int, confirmed_seeds json, standings_revision int,
        CHECK ((confirmed_seeds IS NULL) = (standings_revision IS NULL)), UNIQUE(host,slug)
    );
    CREATE TABLE tournament_definitions (
        tournament_id int REFERENCES tournaments, revision int, settings json NOT NULL,
        PRIMARY KEY(tournament_id,revision)
    );
    ALTER TABLE tournaments ADD FOREIGN KEY(tournament_id,published_revision)
        REFERENCES tournament_definitions(tournament_id,revision);
    CREATE TABLE tournament_pairings (
        pairing_id serial PRIMARY KEY, tournament_id int NOT NULL REFERENCES tournaments,
        stage text NOT NULL CHECK(stage IN ('round_robin','elimination','placement')),
        round_number int NOT NULL CHECK(round_number>0), position int NOT NULL CHECK(position>0),
        starts_at timestamptz, ends_at timestamptz, home_source json NOT NULL, away_source json NOT NULL,
        UNIQUE(tournament_id,stage,round_number,position), UNIQUE(tournament_id,pairing_id)
    );
    ALTER TABLE team_season_entries ADD starting_order int CHECK(starting_order>0), ADD logo_ref text;
    ALTER TABLE divisions ADD CONSTRAINT uq_division_owner UNIQUE(season_id,division_id);
    """)
    for table in (*owned, "review_submissions"):
        op.execute(f"ALTER TABLE {table} ADD tournament_id int REFERENCES tournaments")
        op.execute(f"CREATE INDEX ix_{table}_tournament_id ON {table}(tournament_id)")
    for table in paired:
        op.execute(f"""ALTER TABLE {table} ADD pairing_id int,
            ADD CHECK ((tournament_id IS NULL) = (pairing_id IS NULL)),
            ADD FOREIGN KEY(tournament_id,pairing_id) REFERENCES tournament_pairings(tournament_id,pairing_id)""")
    for table in owned:
        op.execute(f"""ALTER TABLE {table} ADD CONSTRAINT ck_{table}_owner CHECK (
            (tournament_id IS NULL AND season_id IS NOT NULL AND division_id IS NOT NULL) OR
            (tournament_id IS NOT NULL AND season_id IS NULL AND division_id IS NULL)) NOT VALID,
            ADD CONSTRAINT fk_{table}_division_owner FOREIGN KEY(season_id,division_id)
            REFERENCES divisions(season_id,division_id) NOT VALID""")
        op.execute(f"ALTER TABLE {table} VALIDATE CONSTRAINT fk_{table}_division_owner")
        op.execute(f"ALTER TABLE {table} VALIDATE CONSTRAINT ck_{table}_owner")
    op.execute("""
    ALTER TABLE team_season_entries ADD UNIQUE(tournament_id,team_id),
        ADD UNIQUE(tournament_id,starting_order), ADD UNIQUE(tournament_id,team_season_entry_id),
        ADD CHECK(tournament_id IS NULL OR conference_id IS NULL);
    CREATE UNIQUE INDEX uq_event_tag ON team_season_entries(tournament_id,lower(trim(clan_tag)));
    ALTER TABLE player_season_entries ADD FOREIGN KEY(tournament_id,team_season_entry_id)
        REFERENCES team_season_entries(tournament_id,team_season_entry_id);
    ALTER TABLE source_files ADD UNIQUE(tournament_id,source_file_id);
    ALTER TABLE playoff_series DROP CONSTRAINT ck_playoff_series_stage,
        ADD CONSTRAINT ck_playoff_series_stage CHECK (
          (tournament_id IS NULL AND stage IN ('semifinals','finals')) OR
          (tournament_id IS NOT NULL AND stage IN ('elimination','placement'))),
        ADD UNIQUE(pairing_id), ADD UNIQUE(tournament_id,pairing_id,playoff_series_id);
    ALTER TABLE matches ADD FOREIGN KEY(tournament_id,source_file_id)
        REFERENCES source_files(tournament_id,source_file_id),
        ADD FOREIGN KEY(tournament_id,pairing_id,playoff_series_id)
        REFERENCES playoff_series(tournament_id,pairing_id,playoff_series_id),
        ADD CHECK(tournament_id IS NULL OR result_type='played'),
        ADD CHECK(match_type <> 'playoff' OR series_match_number IS NOT NULL);
    CREATE UNIQUE INDEX uq_event_regular ON matches(pairing_id) WHERE match_type='regular';
    CREATE UNIQUE INDEX uq_event_series ON playoff_series(tournament_id,series_number);
    ALTER TABLE matches ADD UNIQUE(tournament_id,pairing_id,match_id);
    ALTER TABLE review_submissions ADD FOREIGN KEY(tournament_id,pairing_id,accepted_match_id)
        REFERENCES matches(tournament_id,pairing_id,match_id);
    ALTER TABLE source_files ADD CHECK(tournament_id IS NULL OR
        source_path LIKE 'tournaments/' || tournament_id || '/%');
    ALTER TABLE tournament_pairings ADD UNIQUE(tournament_id,pairing_id,stage);
    ALTER TABLE playoff_series ADD FOREIGN KEY(tournament_id,pairing_id,stage)
        REFERENCES tournament_pairings(tournament_id,pairing_id,stage);
    ALTER TABLE team_season_entries ADD UNIQUE(team_season_entry_id,team_id);
    ALTER TABLE playoff_series_participants ADD FOREIGN KEY(team_season_entry_id,team_id)
        REFERENCES team_season_entries(team_season_entry_id,team_id);
    ALTER TABLE matches ADD CHECK(tournament_id IS NULL OR match_number IS NULL);
    ALTER TABLE tournaments ADD CHECK(status='draft' OR published_revision IS NOT NULL);
    CREATE FUNCTION verify_competition_link() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE left_owner record; right_owner record;
    BEGIN
      IF TG_TABLE_NAME='review_submissions' THEN
        IF EXISTS (SELECT FROM matches WHERE match_id=NEW.accepted_match_id
           AND (tournament_id,pairing_id) IS DISTINCT FROM (NEW.tournament_id,NEW.pairing_id)) THEN
          RAISE EXCEPTION 'Wrong accepted match' USING ERRCODE='23514';
        END IF;
      ELSIF TG_TABLE_NAME='race_team_results' THEN
        IF NOT EXISTS (SELECT FROM races r JOIN match_teams t USING(match_id)
          WHERE r.race_id=NEW.race_id AND t.match_team_id=NEW.match_team_id FOR SHARE) THEN
          RAISE EXCEPTION 'Wrong race team' USING ERRCODE='23514';
        END IF;
      ELSIF TG_TABLE_NAME='race_player_results' THEN
        IF NOT EXISTS (SELECT FROM races r JOIN match_teams t USING(match_id)
          JOIN match_players p USING(match_team_id)
          WHERE r.race_id=NEW.race_id AND t.match_team_id=NEW.match_team_id
            AND t.team_season_entry_id=NEW.team_season_entry_id
            AND p.match_player_id=NEW.match_player_id AND p.player_id=NEW.player_id FOR SHARE) THEN
          RAISE EXCEPTION 'Wrong race player' USING ERRCODE='23514';
        END IF;
      ELSIF TG_TABLE_NAME='penalties' THEN
        IF EXISTS (SELECT FROM races WHERE race_id=NEW.race_id AND match_id<>NEW.match_id)
          OR EXISTS (SELECT FROM match_teams WHERE match_team_id=NEW.match_team_id AND match_id<>NEW.match_id)
          OR EXISTS (SELECT FROM match_players JOIN match_teams USING(match_team_id)
              WHERE match_player_id=NEW.match_player_id AND match_id<>NEW.match_id) THEN
          RAISE EXCEPTION 'Wrong penalty match' USING ERRCODE='23514';
        END IF;
      ELSIF TG_TABLE_NAME='match_teams' THEN
        IF TG_OP='UPDATE' AND OLD.team_season_entry_id<>NEW.team_season_entry_id
          AND EXISTS (SELECT FROM match_players mp JOIN player_season_entries p USING(player_season_entry_id)
            WHERE mp.match_team_id=NEW.match_team_id AND p.team_season_entry_id<>NEW.team_season_entry_id) THEN
          RAISE EXCEPTION 'Wrong registered team' USING ERRCODE='23514';
        END IF;
        SELECT tournament_id,division_id INTO left_owner FROM matches WHERE match_id=NEW.match_id FOR SHARE;
        SELECT tournament_id,division_id INTO right_owner FROM team_season_entries
          WHERE team_season_entry_id=NEW.team_season_entry_id FOR SHARE;
      ELSIF TG_TABLE_NAME='playoff_series_participants' THEN
        SELECT tournament_id,division_id INTO left_owner FROM playoff_series WHERE playoff_series_id=NEW.playoff_series_id FOR SHARE;
        SELECT tournament_id,division_id INTO right_owner FROM team_season_entries
          WHERE team_season_entry_id=NEW.team_season_entry_id FOR SHARE;
      ELSIF TG_TABLE_NAME='match_players' THEN
        IF NEW.player_season_entry_id IS NULL AND EXISTS (
          SELECT FROM match_teams JOIN matches USING(match_id)
          WHERE match_team_id=NEW.match_team_id AND tournament_id IS NOT NULL
        ) THEN RAISE EXCEPTION 'Missing registration' USING ERRCODE='23514'; END IF;
        IF NEW.player_season_entry_id IS NOT NULL AND NOT EXISTS (
          SELECT FROM match_teams t JOIN player_season_entries p USING(team_season_entry_id)
          WHERE t.match_team_id=NEW.match_team_id AND p.player_id=NEW.player_id
          AND p.player_season_entry_id=NEW.player_season_entry_id FOR SHARE
        ) THEN RAISE EXCEPTION 'Wrong player registration' USING ERRCODE='23514'; END IF;
      ELSE
        -- Legacy division keys are globally unique. Compare both dimensions without
        -- assuming that two NULL tournament ids imply a shared league.
        SELECT NEW.tournament_id,NEW.division_id INTO left_owner;
        IF OLD.tournament_id IS DISTINCT FROM NEW.tournament_id AND TG_OP='UPDATE' THEN
          RAISE EXCEPTION 'Immutable competition' USING ERRCODE='23514';
        END IF;
        IF TG_TABLE_NAME='matches' THEN
          IF NEW.tournament_id IS NOT NULL AND EXISTS (SELECT FROM tournament_pairings
              WHERE pairing_id=NEW.pairing_id AND (stage='round_robin')<>(NEW.match_type='regular')) THEN
            RAISE EXCEPTION 'Wrong pairing stage' USING ERRCODE='23514';
          END IF;
          SELECT tournament_id,division_id INTO right_owner FROM source_files WHERE source_file_id=NEW.source_file_id FOR SHARE;
        ELSIF TG_TABLE_NAME='player_season_entries' THEN
          SELECT tournament_id,division_id INTO right_owner FROM team_season_entries
            WHERE team_season_entry_id=NEW.team_season_entry_id FOR SHARE;
          IF TG_OP='UPDATE' AND EXISTS (SELECT FROM match_players mp JOIN match_teams t USING(match_team_id)
               WHERE mp.player_season_entry_id=NEW.player_season_entry_id AND
               (mp.player_id<>NEW.player_id OR t.team_season_entry_id<>NEW.team_season_entry_id)) THEN
            RAISE EXCEPTION 'Referenced player registration' USING ERRCODE='23514';
          END IF;
          IF EXISTS (SELECT FROM matches WHERE match_id IN (NEW.first_seen_match_id,NEW.last_seen_match_id)
                     AND ROW(tournament_id,division_id) IS DISTINCT FROM ROW(NEW.tournament_id,NEW.division_id)) THEN
            RAISE EXCEPTION 'Wrong participation' USING ERRCODE='23514';
          END IF;
        ELSE
          RETURN NEW;
        END IF;
      END IF;
      IF TG_TABLE_NAME NOT IN ('matches','player_season_entries','match_teams','playoff_series_participants') THEN
        RETURN NEW;
      END IF;
      IF left_owner IS DISTINCT FROM right_owner THEN
        RAISE EXCEPTION 'Competition mismatch' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END $$;
    """)
    for table in (
        *owned,
        "review_submissions",
        "race_player_results",
        "race_team_results",
        "penalties",
        "match_teams",
        "match_players",
        "playoff_series_participants",
    ):
        op.execute(f"""CREATE CONSTRAINT TRIGGER verify_owner AFTER INSERT OR UPDATE ON {table}
            DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION verify_competition_link()""")
    for table in owned:
        op.execute(
            f"ALTER TABLE {table} ALTER season_id DROP NOT NULL, ALTER division_id DROP NOT NULL"
        )


def downgrade():
    raise RuntimeError("Restore the pre-tournament backup to remove ownership columns.")
