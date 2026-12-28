"""League selection and ownership checks shared by analytics and match ingestion."""

from models import Match, Player, PlayerSeasonEntry, Season, Team, TeamSeasonEntry
from sqlalchemy import and_, select

SUPPORTED_LEAGUES = frozenset({"ctc", "gsc"})
TOURNAMENT_FIELDS = frozenset(
    {
        "tournament",
        "tournament_id",
        "tournament_slug",
        "event",
        "pairing_id",
        "tournament_key",
        "pairing_key",
    }
)


def require_league_scope(values):
    # Presence matters even for an empty slug. Falling back would target a league.
    if TOURNAMENT_FIELDS.intersection(values):
        raise ValueError("Tournament selection is unavailable for league requests.")


def validate_league_match(document, *, expected_league=None):
    require_league_scope(document)
    league = str(document.get("league", expected_league or "ctc") or "").strip().lower()
    if league not in SUPPORTED_LEAGUES:
        raise ValueError("League must be CTC or GSC.")
    if expected_league and league != str(expected_league).strip().lower():
        raise ValueError("Match league does not match its competition.")


def load_league_match(session, match_id, *, league_code=None, lock=False):
    """Legacy links may omit a host. Every league match must still have a season."""
    statement = (
        select(Match)
        .join(Season, Season.season_id == Match.season_id)
        .where(Match.tournament_id.is_(None), Match.match_id == match_id)
    )
    if league_code is not None:
        statement = statement.where(Season.league_code == str(league_code).strip().lower())
    if lock:
        statement = statement.with_for_update(of=Match)
    return session.scalar(statement)


def league_player(session, player_id, league_code):
    event = session.info.get("analytics_event")
    if event:
        membership = select(PlayerSeasonEntry.player_id).where(
            PlayerSeasonEntry.tournament_id == event.tournament_id
        )
        return session.scalar(
            select(Player).where(Player.player_id == player_id, Player.player_id.in_(membership))
        )
    membership = (
        select(PlayerSeasonEntry.player_id)
        .join(Season)
        .where(
            PlayerSeasonEntry.player_id == Player.player_id,
            Season.league_code == league_code,
        )
    )
    return session.scalar(select(Player).where(Player.player_id == player_id, membership.exists()))


def league_team(session, team_id, league_code):
    event = session.info.get("analytics_event")
    if event:
        membership = select(TeamSeasonEntry.team_id).where(
            TeamSeasonEntry.tournament_id == event.tournament_id
        )
        return session.scalar(
            select(Team).where(Team.team_id == team_id, Team.team_id.in_(membership))
        )
    membership = (
        select(TeamSeasonEntry.team_id)
        .join(Season)
        .where(
            TeamSeasonEntry.team_id == Team.team_id,
            Season.league_code == league_code,
        )
    )
    return session.scalar(select(Team).where(Team.team_id == team_id, membership.exists()))


def league_participation_filter():
    """Registration alone is available to the editor but does not count as play."""
    return and_(
        PlayerSeasonEntry.tournament_id.is_(None),
        PlayerSeasonEntry.first_seen_match_id.is_not(None),
    )


def league_match_filter(scope):
    """For queries joining Season through Match, including all-season dashboards."""
    if scope.tournament_id is not None:
        return Match.tournament_id == scope.tournament_id
    conditions = [Match.tournament_id.is_(None), Season.league_code == scope.league_code]
    if scope.season_id is not None:
        conditions.append(Match.season_id == scope.season_id)
    if scope.division_id is not None:
        conditions.append(Match.division_id == scope.division_id)
    return and_(*conditions)


def scope_statement(execution):
    """Apply ownership even to aliases and aggregate ORM reads in application sessions."""
    from models import DatabaseAdditionLog, PlayoffSeries, ReviewSubmission, SourceFile
    from sqlalchemy.orm import with_loader_criteria

    if not (execution.is_select or execution.is_update or execution.is_delete):
        return
    if not execution.is_orm_statement:
        return
    owner = execution.session.info.get("verified_tournament_id")
    if "analytics_matches" in execution.session.info:
        execution.statement = execution.statement.options(
            with_loader_criteria(
                Match,
                Match.match_id.in_(execution.session.info["analytics_matches"]),
                include_aliases=True,
            )
        )
    for entity in (
        Match,
        PlayoffSeries,
        SourceFile,
        PlayerSeasonEntry,
        TeamSeasonEntry,
        ReviewSubmission,
    ):
        execution.statement = execution.statement.options(
            with_loader_criteria(entity, entity.tournament_id == owner, include_aliases=True)
        )
    log_filter = DatabaseAdditionLog.match_id.in_(
        select(Match.match_id).where(Match.tournament_id == owner)
    )
    if owner is None:
        log_filter = log_filter | DatabaseAdditionLog.match_id.is_(None)
    execution.statement = execution.statement.options(
        with_loader_criteria(DatabaseAdditionLog, log_filter, include_aliases=True)
    )


def league_count(table):
    """Core counts bypass ORM loader filters. Trace child rows to their league match."""
    from models import MatchPlayer, MatchTeam, PlayoffSeries, Race
    from sqlalchemy import func

    query = select(func.count()).select_from(table)
    if "tournament_id" in table.c:
        return query.where(table.c.tournament_id.is_(None))
    if "match_id" in table.c:
        return query.where(
            table.c.match_id.in_(select(Match.match_id).where(Match.tournament_id.is_(None)))
        )
    if "race_id" in table.c:
        return query.where(
            table.c.race_id.in_(
                select(Race.race_id)
                .join(Match, Match.match_id == Race.match_id)
                .where(Match.tournament_id.is_(None))
            )
        )
    if "match_team_id" in table.c or "match_player_id" in table.c:
        teams = (
            select(MatchTeam.match_team_id)
            .join(Match, Match.match_id == MatchTeam.match_id)
            .where(Match.tournament_id.is_(None))
        )
        if "match_team_id" in table.c:
            return query.where(table.c.match_team_id.in_(teams))
        return query.where(
            table.c.match_player_id.in_(
                select(MatchPlayer.match_player_id).where(MatchPlayer.match_team_id.in_(teams))
            )
        )
    if "playoff_series_id" in table.c:
        return query.where(
            table.c.playoff_series_id.in_(
                select(PlayoffSeries.playoff_series_id).where(PlayoffSeries.tournament_id.is_(None))
            )
        )
    return query
