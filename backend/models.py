import uuid
from datetime import datetime, timezone

from database import Base
from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    Column,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.orm import relationship


def utc_now():
    return datetime.now(timezone.utc)


def last_update_column():
    return Column(DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False)


class Tournament(Base):
    __tablename__ = "tournaments"
    tournament_id = Column(Integer, primary_key=True, autoincrement="ignore_fk")
    host = Column(Text, nullable=False)
    slug = Column(Text, nullable=False)
    name = Column(Text, nullable=False)
    short_name = Column(Text)
    logo_ref = Column(Text)
    accent = Column(Text, nullable=False)
    time_zone = Column(Text, nullable=False)
    status = Column(Text, nullable=False, default="draft")
    field_size = Column(Integer, nullable=False)
    revision = Column(Integer, nullable=False, default=1)
    published_revision = Column(Integer)
    confirmed_seeds = Column(JSON)
    standings_revision = Column(Integer)
    __table_args__ = (
        ForeignKeyConstraint(
            ["tournament_id", "published_revision"],
            ["tournament_definitions.tournament_id", "tournament_definitions.revision"],
            name="tournaments_tournament_id_published_revision_fkey",
            use_alter=True,
        ),
        UniqueConstraint("host", "slug"),
        CheckConstraint("host IN ('ctc','gsc') AND field_size >= 2"),
        CheckConstraint("status IN ('draft','upcoming','in_progress','completed')"),
        CheckConstraint("(confirmed_seeds IS NULL) = (standings_revision IS NULL)"),
    )


class TournamentDefinition(Base):
    __tablename__ = "tournament_definitions"
    tournament_id = Column(Integer, ForeignKey("tournaments.tournament_id"), primary_key=True)
    revision = Column(Integer, primary_key=True)
    settings = Column(JSON, nullable=False)


class TournamentPairing(Base):
    __tablename__ = "tournament_pairings"
    pairing_id = Column(Integer, primary_key=True)
    tournament_id = Column(Integer, ForeignKey("tournaments.tournament_id"), nullable=False)
    stage = Column(Text, nullable=False)
    round_number = Column(Integer, nullable=False)
    position = Column(Integer, nullable=False)
    starts_at = Column(DateTime(timezone=True))
    ends_at = Column(DateTime(timezone=True))
    home_source = Column(JSON, nullable=False)
    away_source = Column(JSON, nullable=False)
    __table_args__ = (
        UniqueConstraint("tournament_id", "pairing_id"),
        UniqueConstraint("tournament_id", "pairing_id", "stage"),
        UniqueConstraint("tournament_id", "stage", "round_number", "position"),
        CheckConstraint("stage IN ('round_robin','elimination','placement')"),
        CheckConstraint("round_number > 0 AND position > 0"),
    )


class Season(Base):
    __tablename__ = "seasons"

    season_id = Column(Integer, primary_key=True)
    league_code = Column(Text, nullable=False, default="ctc")
    season_code = Column(Text, nullable=False)
    season_number = Column(Integer)
    name = Column(Text, nullable=False)
    status = Column(Text, nullable=False, default="unknown")
    starts_on = Column(Date)
    ends_on = Column(Date)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    last_update_at = last_update_column()

    divisions = relationship("Division", back_populates="season")

    __table_args__ = (UniqueConstraint("league_code", "season_code", name="uq_season_league_code"),)


class Division(Base):
    __tablename__ = "divisions"

    division_id = Column(Integer, primary_key=True)
    season_id = Column(Integer, ForeignKey("seasons.season_id"), nullable=False)
    division_code = Column(Text, nullable=False)
    division_name = Column(Text, nullable=False)
    is_conference_based = Column(Boolean, nullable=False, default=False)
    last_update_at = last_update_column()

    season = relationship("Season", back_populates="divisions")
    conferences = relationship("DivisionConference", back_populates="division")

    __table_args__ = (
        UniqueConstraint("season_id", "division_id", name="uq_division_owner"),
        UniqueConstraint("season_id", "division_code", name="uq_division_season_code"),
    )


class DivisionConference(Base):
    __tablename__ = "division_conferences"

    division_conference_id = Column(Integer, primary_key=True)
    division_id = Column(Integer, ForeignKey("divisions.division_id"), nullable=False, index=True)
    conference_code = Column(Text, nullable=False)
    conference_name = Column(Text, nullable=False)
    sort_order = Column(Integer, nullable=False)
    last_update_at = last_update_column()

    division = relationship("Division", back_populates="conferences")

    __table_args__ = (
        UniqueConstraint("division_id", "conference_code", name="uq_division_conference_code"),
        UniqueConstraint("division_id", "sort_order", name="uq_division_conference_order"),
        CheckConstraint("sort_order IN (1, 2)", name="ck_division_conference_order"),
    )


class DivisionSchedule(Base):
    __tablename__ = "division_schedules"

    division_id = Column(Integer, ForeignKey("divisions.division_id"), primary_key=True)
    revision = Column(Integer, nullable=False)
    draft = Column(JSON, nullable=False)
    published = Column(JSON(none_as_null=True))
    last_update_at = last_update_column()


class DivisionPlayoffConfig(Base):
    __tablename__ = "division_playoff_configs"

    division_id = Column(Integer, ForeignKey("divisions.division_id"), primary_key=True)
    format_code = Column(Text, nullable=False)
    playoff_team_count = Column(Integer, nullable=False)
    semifinal_series_count = Column(Integer, nullable=False)
    finals_bye_count = Column(Integer, nullable=False, default=0)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    updated_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    last_update_at = last_update_column()

    __table_args__ = (
        CheckConstraint("playoff_team_count >= 2", name="ck_playoff_config_team_count"),
        CheckConstraint("semifinal_series_count >= 0", name="ck_playoff_config_semifinal_count"),
        CheckConstraint("finals_bye_count >= 0", name="ck_playoff_config_bye_count"),
    )


class PlayoffSeries(Base):
    __tablename__ = "playoff_series"
    tournament_id = Column(Integer, ForeignKey("tournaments.tournament_id"), index=True)
    pairing_id = Column(Integer)

    playoff_series_id = Column(Integer, primary_key=True)
    season_id = Column(Integer, ForeignKey("seasons.season_id"))
    division_id = Column(Integer, ForeignKey("divisions.division_id"))
    stage = Column(Text, nullable=False)
    series_number = Column(Integer, nullable=False, default=1)
    best_of = Column(Integer, nullable=False, default=3)
    display_label = Column(Text)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    last_update_at = last_update_column()

    __table_args__ = (
        UniqueConstraint("pairing_id"),
        UniqueConstraint("tournament_id", "pairing_id", "playoff_series_id"),
        ForeignKeyConstraint(
            ["tournament_id", "pairing_id", "stage"],
            [
                "tournament_pairings.tournament_id",
                "tournament_pairings.pairing_id",
                "tournament_pairings.stage",
            ],
        ),
        Index("uq_event_series", "tournament_id", "series_number", unique=True),
        ForeignKeyConstraint(
            ["tournament_id", "pairing_id"],
            ["tournament_pairings.tournament_id", "tournament_pairings.pairing_id"],
        ),
        ForeignKeyConstraint(
            ["season_id", "division_id"], ["divisions.season_id", "divisions.division_id"]
        ),
        CheckConstraint(
            "(tournament_id IS NULL AND season_id IS NOT NULL AND division_id IS NOT NULL) OR "
            "(tournament_id IS NOT NULL AND season_id IS NULL AND division_id IS NULL)"
        ),
        UniqueConstraint(
            "division_id", "stage", "series_number", name="uq_playoff_series_division_stage"
        ),
        CheckConstraint(
            "(tournament_id IS NULL AND stage IN ('semifinals', 'finals')) OR (tournament_id IS NOT NULL AND stage IN ('elimination','placement'))",
            name="ck_playoff_series_stage",
        ),
        CheckConstraint("series_number >= 1", name="ck_playoff_series_number"),
        CheckConstraint("best_of >= 1 AND best_of % 2 = 1", name="ck_playoff_series_best_of"),
        Index("ix_playoff_series_scope", "season_id", "division_id"),
    )


class PlayoffSeriesParticipant(Base):
    __tablename__ = "playoff_series_participants"

    playoff_series_participant_id = Column(Integer, primary_key=True)
    playoff_series_id = Column(
        Integer, ForeignKey("playoff_series.playoff_series_id"), nullable=False
    )
    team_id = Column(Integer, ForeignKey("teams.team_id"), nullable=False)
    team_season_entry_id = Column(
        Integer, ForeignKey("team_season_entries.team_season_entry_id"), nullable=False
    )
    participant_slot = Column(Integer, nullable=False)
    last_update_at = last_update_column()

    __table_args__ = (
        ForeignKeyConstraint(
            ["team_season_entry_id", "team_id"],
            ["team_season_entries.team_season_entry_id", "team_season_entries.team_id"],
        ),
        UniqueConstraint(
            "playoff_series_id", "team_season_entry_id", name="uq_playoff_series_participant_entry"
        ),
        UniqueConstraint(
            "playoff_series_id", "participant_slot", name="uq_playoff_series_participant_slot"
        ),
        CheckConstraint("participant_slot IN (1, 2)", name="ck_playoff_series_participant_slot"),
    )


class SourceFile(Base):
    __tablename__ = "source_files"
    tournament_id = Column(Integer, ForeignKey("tournaments.tournament_id"), index=True)

    source_file_id = Column(Integer, primary_key=True)
    season_id = Column(Integer, ForeignKey("seasons.season_id"))
    division_id = Column(Integer, ForeignKey("divisions.division_id"))
    source_path = Column(Text, nullable=False)
    original_source_path = Column(
        Text,
        nullable=False,
        default=lambda context: context.get_current_parameters().get("source_path"),
    )
    source_filename = Column(Text, nullable=False)
    file_sha256 = Column(Text, nullable=False)
    json_shape = Column(Text, nullable=False)
    storage_provider = Column(Text, nullable=False, default="local")
    storage_object_key = Column(Text)
    archive_status = Column(Text, nullable=False, default="complete")
    storage_generation = Column(Text)
    accepted_by_admin_user_id = Column(Integer, ForeignKey("admin_users.admin_user_id"))
    review_submission_id = Column(Text, ForeignKey("review_submissions.submission_id"))
    archived_at = Column(DateTime(timezone=True))
    archive_attempts = Column(Integer, nullable=False, default=0)
    last_archive_error_code = Column(Text)
    imported_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    last_update_at = last_update_column()

    __table_args__ = (
        UniqueConstraint("tournament_id", "source_file_id"),
        ForeignKeyConstraint(
            ["season_id", "division_id"], ["divisions.season_id", "divisions.division_id"]
        ),
        CheckConstraint(
            "(tournament_id IS NULL AND season_id IS NOT NULL AND division_id IS NOT NULL) OR "
            "(tournament_id IS NOT NULL AND season_id IS NULL AND division_id IS NULL)"
        ),
        UniqueConstraint("source_path", name="uq_source_file_path"),
        UniqueConstraint("file_sha256", name="uq_source_file_sha256"),
        CheckConstraint(
            "storage_provider IN ('local', 'gcs')", name="ck_source_file_storage_provider"
        ),
        CheckConstraint(
            "archive_status IN ('pending', 'complete', 'repair_required')",
            name="ck_source_file_archive_status",
        ),
    )


class DatabaseAdditionLog(Base):
    __tablename__ = "database_addition_logs"

    addition_log_id = Column(Integer, primary_key=True)
    match_id = Column(Integer, ForeignKey("matches.match_id"), index=True)
    operation_type = Column(Text, nullable=False, default="addition")
    admin_user_id = Column(Integer, ForeignKey("admin_users.admin_user_id"))
    admin_email = Column(Text)
    entity_type = Column(Text, nullable=False, index=True)
    entity_id = Column(Integer, nullable=False)
    summary = Column(Text, nullable=False)
    details_json = Column(Text, nullable=False, default="{}")
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False, index=True)

    __table_args__ = (
        CheckConstraint("operation_type IN ('addition', 'edit')", name="ck_addition_log_operation"),
    )


class Team(Base):
    __tablename__ = "teams"

    team_id = Column(Integer, primary_key=True)
    canonical_name = Column(Text, nullable=False)
    canonical_tag = Column(Text, nullable=False)
    canonical_identity_override = Column(Boolean, nullable=False, default=False)
    canonical_league_preference = Column(Text)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    last_update_at = last_update_column()


class TeamLeagueIdentity(Base):
    """A league-scoped tag that explicitly resolves to one canonical team."""

    __tablename__ = "team_league_identities"

    team_league_identity_id = Column(Integer, primary_key=True)
    team_id = Column(
        Integer, ForeignKey("teams.team_id", ondelete="CASCADE"), nullable=False, index=True
    )
    league_code = Column(Text, nullable=False)
    tag = Column(Text, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    last_update_at = last_update_column()

    __table_args__ = (
        Index(
            "uq_team_league_identity_code_tag_ci",
            func.lower(league_code),
            tag,
            unique=True,
        ),
    )


class TeamLogo(Base):
    __tablename__ = "team_logos"

    team_logo_id = Column(Integer, primary_key=True)
    team_id = Column(Integer, ForeignKey("teams.team_id"), nullable=False, index=True)
    season_id = Column(Integer, ForeignKey("seasons.season_id"), index=True)
    team_season_entry_id = Column(
        Integer,
        ForeignKey("team_season_entries.team_season_entry_id", ondelete="CASCADE"),
        index=True,
    )
    asset_path = Column(Text, nullable=False)
    alt_text = Column(Text, nullable=False)
    priority = Column(Integer, nullable=False, default=0)
    is_active = Column(Boolean, nullable=False, default=True)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    last_update_at = last_update_column()

    __table_args__ = (
        UniqueConstraint(
            "team_id",
            "season_id",
            "team_season_entry_id",
            "asset_path",
            name="uq_team_logo_asset",
        ),
    )


class TeamSeasonEntry(Base):
    __tablename__ = "team_season_entries"
    tournament_id = Column(Integer, ForeignKey("tournaments.tournament_id"), index=True)
    starting_order = Column(Integer)
    logo_ref = Column(Text)

    team_season_entry_id = Column(Integer, primary_key=True)
    team_id = Column(Integer, ForeignKey("teams.team_id"), nullable=False)
    season_id = Column(Integer, ForeignKey("seasons.season_id"))
    division_id = Column(Integer, ForeignKey("divisions.division_id"))
    conference_id = Column(Integer, ForeignKey("division_conferences.division_conference_id"))
    display_name = Column(Text, nullable=False)
    clan_tag = Column(Text, nullable=False)
    hex_color = Column(Text)
    competition_status = Column(Text, nullable=False, default="active")
    competition_status_note = Column(Text)
    competition_status_updated_at = Column(DateTime(timezone=True))
    last_update_at = last_update_column()

    __table_args__ = (
        UniqueConstraint("tournament_id", "team_season_entry_id"),
        UniqueConstraint("team_season_entry_id", "team_id"),
        UniqueConstraint("tournament_id", "team_id"),
        UniqueConstraint("tournament_id", "starting_order"),
        Index("uq_event_tag", "tournament_id", text("TRIM(BOTH FROM clan_tag)"), unique=True),
        ForeignKeyConstraint(
            ["season_id", "division_id"], ["divisions.season_id", "divisions.division_id"]
        ),
        CheckConstraint(
            "(tournament_id IS NULL AND season_id IS NOT NULL AND division_id IS NOT NULL) OR "
            "(tournament_id IS NOT NULL AND season_id IS NULL AND division_id IS NULL)"
        ),
        UniqueConstraint(
            "season_id", "division_id", "clan_tag", name="uq_team_entry_season_division_tag"
        ),
        CheckConstraint(
            "competition_status IN ('active', 'dropped')",
            name="ck_team_season_entry_competition_status",
        ),
    )


class TeamAlias(Base):
    __tablename__ = "team_aliases"

    team_alias_id = Column(Integer, primary_key=True)
    team_id = Column(Integer, ForeignKey("teams.team_id"), nullable=False)
    alias_value = Column(Text, nullable=False)
    last_update_at = last_update_column()

    __table_args__ = (UniqueConstraint("alias_value", name="uq_team_alias_value"),)


class Player(Base):
    __tablename__ = "players"

    player_id = Column(Integer, primary_key=True)
    canonical_name = Column(Text)
    canonical_name_override = Column(Boolean, nullable=False, default=False)
    primary_friend_code = Column(Text)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    last_update_at = last_update_column()


class PlayerFriendCode(Base):
    __tablename__ = "player_friend_codes"

    player_friend_code_id = Column(Integer, primary_key=True)
    player_id = Column(Integer, ForeignKey("players.player_id"), nullable=False)
    friend_code = Column(Text, nullable=False)
    first_seen_match_id = Column(Integer, ForeignKey("matches.match_id"))
    last_seen_match_id = Column(Integer, ForeignKey("matches.match_id"))
    origin = Column(Text, nullable=False, default="admin")
    last_update_at = last_update_column()

    __table_args__ = (
        UniqueConstraint("friend_code", name="uq_player_friend_code"),
        CheckConstraint("origin IN ('match_import', 'admin')", name="ck_player_friend_code_origin"),
    )


class PlayerAlias(Base):
    __tablename__ = "player_aliases"

    player_alias_id = Column(Integer, primary_key=True)
    player_id = Column(Integer, ForeignKey("players.player_id"), nullable=False)
    alias_type = Column(Text, nullable=False)
    alias_value = Column(Text, nullable=False)
    first_seen_match_id = Column(Integer, ForeignKey("matches.match_id"))
    last_seen_match_id = Column(Integer, ForeignKey("matches.match_id"))
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    last_observed_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    origin = Column(Text, nullable=False, default="admin")
    last_update_at = last_update_column()

    __table_args__ = (
        UniqueConstraint("player_id", "alias_type", "alias_value", name="uq_player_alias_value"),
        CheckConstraint("origin IN ('match_import', 'admin')", name="ck_player_alias_origin"),
    )


class PlayerSeasonEntry(Base):
    __tablename__ = "player_season_entries"
    tournament_id = Column(Integer, ForeignKey("tournaments.tournament_id"), index=True)

    player_season_entry_id = Column(Integer, primary_key=True)
    player_id = Column(Integer, ForeignKey("players.player_id"), nullable=False)
    team_season_entry_id = Column(
        Integer, ForeignKey("team_season_entries.team_season_entry_id"), nullable=False
    )
    season_id = Column(Integer, ForeignKey("seasons.season_id"))
    division_id = Column(Integer, ForeignKey("divisions.division_id"))
    # NULL follows match discovery. Explicit choices survive match corrections.
    roster_active = Column(Boolean)
    primary_lounge_name = Column(Text)
    primary_mii_name = Column(Text)
    flag = Column(Text)
    first_seen_match_id = Column(Integer, ForeignKey("matches.match_id"))
    last_seen_match_id = Column(Integer, ForeignKey("matches.match_id"))
    last_update_at = last_update_column()

    __table_args__ = (
        ForeignKeyConstraint(
            ["tournament_id", "team_season_entry_id"],
            ["team_season_entries.tournament_id", "team_season_entries.team_season_entry_id"],
        ),
        ForeignKeyConstraint(
            ["season_id", "division_id"], ["divisions.season_id", "divisions.division_id"]
        ),
        CheckConstraint(
            "(tournament_id IS NULL AND season_id IS NOT NULL AND division_id IS NOT NULL) OR "
            "(tournament_id IS NOT NULL AND season_id IS NULL AND division_id IS NULL)"
        ),
        UniqueConstraint("player_id", "team_season_entry_id", name="uq_player_entry_team"),
    )


class Match(Base):
    __tablename__ = "matches"
    tournament_id = Column(Integer, ForeignKey("tournaments.tournament_id"), index=True)
    pairing_id = Column(Integer)

    match_id = Column(Integer, primary_key=True)
    season_id = Column(Integer, ForeignKey("seasons.season_id"))
    division_id = Column(Integer, ForeignKey("divisions.division_id"))
    source_file_id = Column(Integer, ForeignKey("source_files.source_file_id"), nullable=False)
    match_index_in_source = Column(Integer, nullable=False, default=0)
    match_type = Column(Text, nullable=False, default="regular")
    result_type = Column(Text, nullable=False, default="played")
    match_number = Column(Integer)
    playoff_series_id = Column(Integer, ForeignKey("playoff_series.playoff_series_id"))
    series_match_number = Column(Integer)
    match_label = Column(Text, nullable=False)
    title_str = Column(Text)
    format = Column(Text)
    races_played = Column(Integer, nullable=False)
    raw_json = Column(Text)
    import_status = Column(Text, nullable=False, default="imported")
    review_notes = Column(Text)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    last_update_at = last_update_column()

    __table_args__ = (
        UniqueConstraint("tournament_id", "pairing_id", "match_id"),
        ForeignKeyConstraint(
            ["tournament_id", "source_file_id"],
            ["source_files.tournament_id", "source_files.source_file_id"],
        ),
        ForeignKeyConstraint(
            ["tournament_id", "pairing_id", "playoff_series_id"],
            [
                "playoff_series.tournament_id",
                "playoff_series.pairing_id",
                "playoff_series.playoff_series_id",
            ],
        ),
        Index(
            "uq_event_regular",
            "pairing_id",
            unique=True,
            postgresql_where=text("match_type='regular'"),
        ),
        ForeignKeyConstraint(
            ["tournament_id", "pairing_id"],
            ["tournament_pairings.tournament_id", "tournament_pairings.pairing_id"],
        ),
        ForeignKeyConstraint(
            ["season_id", "division_id"], ["divisions.season_id", "divisions.division_id"]
        ),
        CheckConstraint(
            "(tournament_id IS NULL AND season_id IS NOT NULL AND division_id IS NOT NULL) OR "
            "(tournament_id IS NOT NULL AND season_id IS NULL AND division_id IS NULL)"
        ),
        UniqueConstraint("source_file_id", "match_index_in_source", name="uq_match_source_index"),
        CheckConstraint(
            "import_status IN ('imported', 'needs_review')", name="ck_match_import_status"
        ),
        CheckConstraint("match_type IN ('regular', 'playoff')", name="ck_match_type"),
        CheckConstraint(
            "result_type IN ('played', 'free_win', 'mutual_tie')", name="ck_match_result_type"
        ),
        CheckConstraint(
            "(result_type = 'played') OR (races_played = 0 AND "
            "(match_type = 'regular' OR (tournament_id IS NOT NULL AND result_type = 'free_win')))",
            name="ck_match_special_result",
        ),
        CheckConstraint(
            "(match_type = 'regular' AND playoff_series_id IS NULL "
            "AND series_match_number IS NULL) OR "
            "(match_type = 'playoff' AND match_number IS NULL "
            "AND playoff_series_id IS NOT NULL AND series_match_number >= 1)",
            name="ck_match_competition_metadata",
        ),
        UniqueConstraint(
            "playoff_series_id", "series_match_number", name="uq_match_playoff_series_number"
        ),
        Index("ix_matches_match_type", "match_type"),
    )


class MatchTableRef(Base):
    __tablename__ = "match_table_refs"

    match_table_ref_id = Column(Integer, primary_key=True)
    match_id = Column(Integer, ForeignKey("matches.match_id"), nullable=False)
    ref_value = Column(Text, nullable=False)
    ref_order = Column(Integer, nullable=False)
    last_update_at = last_update_column()

    __table_args__ = (UniqueConstraint("match_id", "ref_order", name="uq_match_ref_order"),)


class MatchTeam(Base):
    __tablename__ = "match_teams"

    match_team_id = Column(Integer, primary_key=True)
    match_id = Column(Integer, ForeignKey("matches.match_id"), nullable=False)
    team_season_entry_id = Column(
        Integer, ForeignKey("team_season_entries.team_season_entry_id"), nullable=False
    )
    raw_team_key = Column(Text, nullable=False)
    table_tag_str = Column(Text)
    hex_color = Column(Text)
    raw_total_score = Column(Integer, nullable=False, default=0)
    team_penalty_points = Column(Integer, nullable=False, default=0)
    table_penalty_str = Column(Text)
    final_score = Column(Integer)
    last_update_at = last_update_column()

    __table_args__ = (UniqueConstraint("match_id", "raw_team_key", name="uq_match_team_key"),)


class MatchPlayer(Base):
    __tablename__ = "match_players"

    match_player_id = Column(Integer, primary_key=True)
    match_team_id = Column(Integer, ForeignKey("match_teams.match_team_id"), nullable=False)
    player_id = Column(Integer, ForeignKey("players.player_id"), nullable=False)
    player_season_entry_id = Column(
        Integer, ForeignKey("player_season_entries.player_season_entry_id")
    )
    friend_code_raw = Column(Text, nullable=False)
    lounge_name_raw = Column(Text)
    mii_name_raw = Column(Text)
    table_name_raw = Column(Text)
    tag_raw = Column(Text)
    flag = Column(Text)
    table_str = Column(Text)
    raw_total_score = Column(Integer, nullable=False, default=0)
    player_penalty_points = Column(Integer, nullable=False, default=0)
    had_penalties = Column(Boolean, nullable=False, default=False)
    subbed_out = Column(Boolean, nullable=False, default=False)
    gp_scores_json = Column(Text)
    last_update_at = last_update_column()

    __table_args__ = (
        UniqueConstraint("match_team_id", "friend_code_raw", name="uq_match_player_friend_code"),
    )


class UnaccountedMatch(Base):
    __tablename__ = "unaccounted_matches"

    match_id = Column(Integer, ForeignKey("matches.match_id"), primary_key=True)
    entry_mode = Column(Text, nullable=False)

    __table_args__ = (
        CheckConstraint("entry_mode IN ('gp', 'totals')", name="ck_unaccounted_entry_mode"),
    )


class UnaccountedPlayerScore(Base):
    __tablename__ = "unaccounted_player_scores"

    unaccounted_player_score_id = Column(Integer, primary_key=True)
    match_player_id = Column(Integer, ForeignKey("match_players.match_player_id"), nullable=False)
    gp_number = Column(Integer, nullable=False)
    role = Column(Text, nullable=False)
    points = Column(Integer, nullable=False)
    races = Column(Integer, nullable=False)
    disconnection_points = Column(Integer, nullable=False, default=0)

    __table_args__ = (
        UniqueConstraint(
            "match_player_id", "gp_number", "role", name="uq_unaccounted_player_period_role"
        ),
        CheckConstraint("gp_number >= 0", name="ck_unaccounted_player_period"),
        CheckConstraint("role IN ('runner', 'bagger')", name="ck_unaccounted_player_role"),
        CheckConstraint(
            "races >= 0 AND points >= 0 AND points <= races * 15",
            name="ck_unaccounted_player_score",
        ),
        CheckConstraint(
            "disconnection_points >= 0 AND disconnection_points <= points",
            name="ck_unaccounted_disconnect",
        ),
    )


class UnaccountedTeamAward(Base):
    __tablename__ = "unaccounted_team_awards"

    unaccounted_team_award_id = Column(Integer, primary_key=True)
    match_team_id = Column(Integer, ForeignKey("match_teams.match_team_id"), nullable=False)
    gp_number = Column(Integer, nullable=False)
    points = Column(Integer, nullable=False)
    reason = Column(Text, nullable=False)

    __table_args__ = (
        CheckConstraint("gp_number >= 0 AND points >= 0", name="ck_unaccounted_team_award"),
        CheckConstraint(
            "reason IN ('short_roster', 'unreplaced_disconnect', 'unknown')",
            name="ck_unaccounted_award_reason",
        ),
    )


class Track(Base):
    __tablename__ = "tracks"

    track_id = Column(Integer, primary_key=True)
    league_code = Column(Text, nullable=False, default="ctc", index=True)
    canonical_name = Column(Text, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    last_update_at = last_update_column()

    __table_args__ = (
        UniqueConstraint("league_code", "canonical_name", name="uq_track_league_name"),
    )


class TrackAlias(Base):
    __tablename__ = "track_aliases"

    track_alias_id = Column(Integer, primary_key=True)
    track_id = Column(Integer, ForeignKey("tracks.track_id"), nullable=False)
    alias_value = Column(Text, nullable=False)
    last_update_at = last_update_column()

    __table_args__ = (UniqueConstraint("track_id", "alias_value", name="uq_track_alias_value"),)


class Race(Base):
    __tablename__ = "races"

    race_id = Column(Integer, primary_key=True)
    match_id = Column(Integer, ForeignKey("matches.match_id"), nullable=False)
    race_number = Column(Integer, nullable=False)
    track_id = Column(Integer, ForeignKey("tracks.track_id"), nullable=False)
    track_name_raw = Column(Text, nullable=False)
    has_penalty = Column(Boolean, nullable=False, default=False)
    last_update_at = last_update_column()

    __table_args__ = (UniqueConstraint("match_id", "race_number", name="uq_race_match_number"),)


class RaceTeamResult(Base):
    __tablename__ = "race_team_results"

    race_team_result_id = Column(Integer, primary_key=True)
    race_id = Column(Integer, ForeignKey("races.race_id"), nullable=False)
    match_team_id = Column(Integer, ForeignKey("match_teams.match_team_id"), nullable=False)
    score = Column(Integer, nullable=False)
    result_type = Column(Text, nullable=False, default="missing_player")
    reason = Column(Text, nullable=False, default="unknown")
    last_update_at = last_update_column()

    __table_args__ = (
        CheckConstraint("result_type IN ('missing_player')", name="ck_team_result_type"),
        CheckConstraint(
            "reason IN ('short_roster', 'unreplaced_disconnect', 'unknown')",
            name="ck_team_result_reason",
        ),
    )


class RacePlayerResult(Base):
    __tablename__ = "race_player_results"

    race_player_result_id = Column(Integer, primary_key=True)
    race_id = Column(Integer, ForeignKey("races.race_id"), nullable=False)
    match_player_id = Column(Integer, ForeignKey("match_players.match_player_id"), nullable=False)
    player_id = Column(Integer, ForeignKey("players.player_id"), nullable=False)
    match_team_id = Column(Integer, ForeignKey("match_teams.match_team_id"), nullable=False)
    team_season_entry_id = Column(
        Integer, ForeignKey("team_season_entries.team_season_entry_id"), nullable=False
    )
    score = Column(Integer)
    position = Column(Integer)
    role = Column(Text, nullable=False, default="unknown")
    role_source = Column(Text, nullable=False, default="unknown")
    is_subbed_out_result = Column(Boolean, nullable=False, default=False)
    last_update_at = last_update_column()

    __table_args__ = (
        UniqueConstraint("race_id", "match_player_id", name="uq_race_player_result"),
        CheckConstraint("role IN ('runner', 'bagger', 'unknown')", name="ck_result_role"),
        CheckConstraint(
            "role_source IN ('manual', 'inferred', 'unknown')", name="ck_result_role_source"
        ),
    )


class Penalty(Base):
    __tablename__ = "penalties"

    penalty_id = Column(Integer, primary_key=True)
    match_id = Column(Integer, ForeignKey("matches.match_id"), nullable=False)
    race_id = Column(Integer, ForeignKey("races.race_id"))
    match_team_id = Column(Integer, ForeignKey("match_teams.match_team_id"))
    match_player_id = Column(Integer, ForeignKey("match_players.match_player_id"))
    penalty_scope = Column(Text, nullable=False)
    penalty_points = Column(Integer, nullable=False)
    raw_penalty_text = Column(Text)
    source_field = Column(Text, nullable=False)
    last_update_at = last_update_column()

    __table_args__ = (
        CheckConstraint(
            "penalty_scope IN ('team', 'player', 'race', 'unknown')", name="ck_penalty_scope"
        ),
    )


class AdminUser(Base):
    __tablename__ = "admin_users"

    admin_user_id = Column(Integer, primary_key=True)
    firebase_uid = Column(Text, unique=True)
    email = Column(Text, nullable=False)
    normalized_email = Column(Text, nullable=False, unique=True)
    role = Column(Text, nullable=False, default="admin")
    status = Column(Text, nullable=False, default="invited")
    github_username = Column(Text)
    database_access_status = Column(Text, nullable=False, default="not_requested")
    repository_access_status = Column(Text, nullable=False, default="not_requested")
    created_by_admin_user_id = Column(Integer, ForeignKey("admin_users.admin_user_id"))
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    activated_at = Column(DateTime(timezone=True))
    revoked_at = Column(DateTime(timezone=True))
    last_login_at = Column(DateTime(timezone=True))
    last_update_at = last_update_column()

    __table_args__ = (
        CheckConstraint("role IN ('owner', 'admin')", name="ck_admin_user_role"),
        CheckConstraint("status IN ('invited', 'active', 'revoked')", name="ck_admin_user_status"),
        CheckConstraint(
            "database_access_status IN ('not_requested', 'provisioned', 'revoked')",
            name="ck_admin_user_database_access",
        ),
        CheckConstraint(
            "repository_access_status IN ('not_requested', 'provisioned', 'revoked')",
            name="ck_admin_user_repository_access",
        ),
    )


class ReviewSubmission(Base):
    __tablename__ = "review_submissions"
    tournament_id = Column(Integer, ForeignKey("tournaments.tournament_id"), index=True)
    pairing_id = Column(Integer)

    submission_id = Column(Text, primary_key=True, default=lambda: str(uuid.uuid4()))
    fingerprint = Column(Text, nullable=False)
    queue_object_key = Column(Text, nullable=False, unique=True)
    original_filename = Column(Text, nullable=False)
    match_label = Column(Text)
    content_length = Column(Integer, nullable=False)
    validation_version = Column(Text, nullable=False)
    warnings_json = Column(Text, nullable=False, default="[]")
    warnings_acknowledged = Column(Boolean, nullable=False, default=False)
    status = Column(Text, nullable=False, default="pending")
    claimed_by_admin_user_id = Column(Integer, ForeignKey("admin_users.admin_user_id"))
    claimed_at = Column(DateTime(timezone=True))
    reviewed_by_admin_user_id = Column(Integer, ForeignKey("admin_users.admin_user_id"))
    reviewed_at = Column(DateTime(timezone=True))
    decision_note = Column(Text)
    accepted_match_id = Column(
        Integer,
        ForeignKey(
            "matches.match_id",
            name="fk_review_submissions_accepted_match_id",
            use_alter=True,
        ),
    )
    submitted_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    expires_at = Column(DateTime(timezone=True), nullable=False)
    updated_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    last_update_at = last_update_column()

    __table_args__ = (
        ForeignKeyConstraint(
            ["tournament_id", "pairing_id", "accepted_match_id"],
            ["matches.tournament_id", "matches.pairing_id", "matches.match_id"],
            name="review_submissions_tournament_id_pairing_id_accepted_match_fkey",
            use_alter=True,
        ),
        ForeignKeyConstraint(
            ["tournament_id", "pairing_id"],
            ["tournament_pairings.tournament_id", "tournament_pairings.pairing_id"],
        ),
        CheckConstraint(
            "status IN ('pending', 'in_review', 'accepted', 'rejected', 'expired', 'failed')",
            name="ck_review_submission_status",
        ),
        Index("ix_review_submissions_status_submitted", "status", "submitted_at"),
        Index("ix_review_submissions_fingerprint", "fingerprint"),
        Index(
            "uq_review_submissions_active_fingerprint",
            "fingerprint",
            unique=True,
            postgresql_where=text("status IN ('pending', 'in_review')"),
        ),
    )


class SubmissionRateLimit(Base):
    __tablename__ = "submission_rate_limits"

    network_key = Column(Text, primary_key=True)
    window_started_at = Column(DateTime(timezone=True), primary_key=True)
    request_count = Column(Integer, nullable=False, default=1)
    expires_at = Column(DateTime(timezone=True), nullable=False, index=True)


class HealthIssueReview(Base):
    __tablename__ = "health_issue_reviews"

    issue_key = Column(Text, primary_key=True)
    status = Column(Text, nullable=False)
    note = Column(Text, nullable=False, default="")
    reviewed_by_admin_user_id = Column(
        Integer, ForeignKey("admin_users.admin_user_id"), nullable=False
    )
    reviewed_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    last_update_at = last_update_column()

    __table_args__ = (
        CheckConstraint("status IN ('open', 'dismissed')", name="ck_health_issue_review_status"),
    )


class AdminAuditLog(Base):
    __tablename__ = "admin_audit_logs"

    admin_audit_log_id = Column(Integer, primary_key=True)
    admin_user_id = Column(Integer, ForeignKey("admin_users.admin_user_id"))
    action = Column(Text, nullable=False, index=True)
    target_type = Column(Text)
    target_id = Column(Text)
    request_id = Column(Text, nullable=False, index=True)
    details_json = Column(Text, nullable=False, default="{}")
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False, index=True)


class MkcRefreshPreview(Base):
    __tablename__ = "mkc_refresh_previews"

    preview_id = Column(Text, primary_key=True, default=lambda: str(uuid.uuid4()))
    scope = Column(Text, nullable=False)
    player_id = Column(Integer, ForeignKey("players.player_id"))
    status = Column(Text, nullable=False, default="pending")
    requested_by_admin_user_id = Column(Integer, ForeignKey("admin_users.admin_user_id"))
    applied_by_admin_user_id = Column(Integer, ForeignKey("admin_users.admin_user_id"))
    results_json = Column(Text, nullable=False)
    summary_json = Column(Text, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False, index=True)
    expires_at = Column(DateTime(timezone=True), nullable=False, index=True)
    decided_at = Column(DateTime(timezone=True))
    last_update_at = last_update_column()

    __table_args__ = (
        CheckConstraint("scope IN ('bulk', 'individual')", name="ck_mkc_refresh_preview_scope"),
        CheckConstraint(
            "status IN ('pending', 'applied', 'rejected')",
            name="ck_mkc_refresh_preview_status",
        ),
    )
