from collections import defaultdict
from dataclasses import dataclass

from analytics_eligibility import apply_analytics_race_filter
from competition_scope import league_match_filter, league_player
from database import get_session_factory
from match_sets import apply_match_set, normalize_match_set
from models import (
    Division,
    Match,
    MatchTeam,
    Player,
    PlayerAlias,
    PlayerFriendCode,
    PlayerSeasonEntry,
    Race,
    RacePlayerResult,
    Season,
    Team,
    TeamLogo,
    TeamSeasonEntry,
    Track,
)
from player_display_names import _display_names_for_players, league_alias_filter
from player_role_analytics import (
    bagger_counterpart_summary,
    confirmed_5v5_race_ids,
    normalize_role,
    role_coverage,
    summarize_role_rows,
    valid_placement,
    valid_race_score,
)
from sqlalchemy import and_, case, desc, or_, select
from tournament_analytics import analytics_session, participation, scope_labels
from unaccounted_matches import add_aggregate_metrics, aggregate_player_rows

SessionLocal = get_session_factory()
PLACEHOLDER_LOGO = "/media/shared/team-logo-placeholder.svg"


class DashboardError(ValueError):
    status_code = 400


class DashboardNotFound(DashboardError):
    status_code = 404


@dataclass(frozen=True)
class DashboardScope:
    league_code: str
    season_id: int | None
    season_code: str | None
    season_number: int | None
    division_id: int | None
    division_code: str | None
    tournament_id: int | None = None


def _normalize_code(value, prefix):
    if value is None or str(value).strip() == "":
        return None
    code = str(value).strip().lower()
    return code if code.startswith(prefix) else f"{prefix}{code}"


def _resolve_scope(session, league="ctc", season=None, division=None):
    if event := session.info.get("analytics_event"):
        return DashboardScope(
            event.host,
            None,
            event.name,
            None,
            None,
            session.info["analytics_round"],
            event.tournament_id,
        )
    league_code = str(league or "ctc").strip().lower()
    season_code = _normalize_code(season, "s")
    division_code = _normalize_code(division, "d")
    if division_code and not season_code:
        raise DashboardError("Division requires a season.")

    if not season_code:
        return DashboardScope(league_code, None, None, None, None, None)

    season_row = session.execute(
        select(Season.season_id, Season.season_code, Season.season_number).where(
            PlayerSeasonEntry.tournament_id == event.tournament_id
            if event
            else Season.league_code == league_code,
            Season.season_code == season_code,
        )
    ).first()
    if not season_row:
        raise DashboardError(f"Unknown season: {season_code}")

    if not division_code:
        return DashboardScope(
            league_code,
            season_row.season_id,
            season_row.season_code,
            season_row.season_number,
            None,
            None,
        )

    division_row = session.execute(
        select(Division.division_id, Division.division_code).where(
            Division.season_id == season_row.season_id,
            Division.division_code == division_code,
        )
    ).first()
    if not division_row:
        raise DashboardError(f"Unknown division for {season_code}: {division_code}")

    return DashboardScope(
        league_code,
        season_row.season_id,
        season_row.season_code,
        season_row.season_number,
        division_row.division_id,
        division_row.division_code,
    )


def _scope_payload(scope):
    return {
        "league": scope.league_code,
        "season": scope.season_code,
        "division": scope.division_code,
    }


def _round(value, digits=2):
    return round(float(value), digits) if value is not None else None


def _result(own_score, opponent_score):
    if own_score is None or opponent_score is None:
        return "unknown"
    if own_score > opponent_score:
        return "win"
    if own_score < opponent_score:
        return "loss"
    return "tie"


def _record_key(result):
    return {
        "win": "wins",
        "loss": "losses",
        "tie": "ties",
        "unknown": "unknown",
    }[result]


def _asset_url(asset_path):
    normalized = (asset_path or "").strip().lstrip("/")
    if not normalized.startswith("images/team-logos/"):
        return PLACEHOLDER_LOGO
    return f"/{normalized}"


def _stored_team_logo_url(logo):
    return (
        f"/api/team-logos/{logo.team_logo_id}/content"
        if logo.asset_path.startswith("team-logos/")
        else _asset_url(logo.asset_path)
    )


def _team_display_name(display_name, clan_tag, canonical_name):
    season_name = str(display_name or "").strip()
    season_tag = str(clan_tag or "").strip()
    if not season_name or season_name.casefold() == season_tag.casefold():
        return canonical_name
    return season_name


def _team_logo_url(
    session, team_id, season_id=None, team_season_entry_id=None, *, league_code=None
):
    if event := session.info.get("analytics_event"):
        from tournament_public import badge

        ref = session.scalar(
            select(TeamSeasonEntry.logo_ref).where(
                TeamSeasonEntry.team_id == team_id,
                TeamSeasonEntry.tournament_id == event.tournament_id,
            )
        )
        if ref:
            return badge(event, ref)
        season_id = None
        team_season_entry_id = None
    base = select(TeamLogo).where(
        TeamLogo.team_id == team_id,
        TeamLogo.is_active.is_(True),
    )
    if team_season_entry_id is not None:
        entry_asset = session.scalar(
            base.where(TeamLogo.team_season_entry_id == team_season_entry_id)
            .order_by(desc(TeamLogo.priority), desc(TeamLogo.team_logo_id))
            .limit(1)
        )
        if entry_asset:
            return _stored_team_logo_url(entry_asset)
    if season_id is not None:
        season_asset = session.scalar(
            base.where(
                TeamLogo.season_id == season_id,
                TeamLogo.team_season_entry_id.is_(None),
            )
            .order_by(desc(TeamLogo.priority), desc(TeamLogo.team_logo_id))
            .limit(1)
        )
        if season_asset:
            return _stored_team_logo_url(season_asset)

    default_asset = session.scalar(
        base.where(
            TeamLogo.season_id.is_(None),
            TeamLogo.team_season_entry_id.is_(None),
        )
        .order_by(desc(TeamLogo.priority), desc(TeamLogo.team_logo_id))
        .limit(1)
    )
    if default_asset:
        return _stored_team_logo_url(default_asset)
    if season_id is not None or event:
        return PLACEHOLDER_LOGO

    if league_code:
        base = base.where(Season.league_code == league_code)
    latest_scoped_asset = session.scalar(
        base.join(Season, Season.season_id == TeamLogo.season_id)
        .where(TeamLogo.season_id.is_not(None))
        .order_by(
            desc(Season.season_number).nulls_last(),
            desc(Season.season_id),
            case((TeamLogo.team_season_entry_id.is_(None), 0), else_=1),
            desc(TeamLogo.team_season_entry_id).nulls_last(),
            desc(TeamLogo.priority),
            desc(TeamLogo.team_logo_id),
        )
        .limit(1)
    )
    return _stored_team_logo_url(latest_scoped_asset) if latest_scoped_asset else PLACEHOLDER_LOGO


def team_logo_urls_for_entries(session, season_id, team_ids_by_entry_id):
    """Resolve logos for entries in one season using the scoped fallback order."""
    if not team_ids_by_entry_id:
        return {}

    logos = session.scalars(
        select(TeamLogo)
        .where(
            TeamLogo.team_id.in_(set(team_ids_by_entry_id.values())),
            TeamLogo.is_active.is_(True),
            or_(
                TeamLogo.team_season_entry_id.in_(team_ids_by_entry_id),
                and_(
                    TeamLogo.team_season_entry_id.is_(None),
                    or_(TeamLogo.season_id == season_id, TeamLogo.season_id.is_(None)),
                ),
            ),
        )
        .order_by(desc(TeamLogo.priority), desc(TeamLogo.team_logo_id))
    )
    entry_logos = {}
    season_logos = {}
    default_logos = {}
    for logo in logos:
        if logo.team_season_entry_id is not None:
            entry_logos.setdefault((logo.team_id, logo.team_season_entry_id), logo)
        elif logo.season_id is not None:
            season_logos.setdefault(logo.team_id, logo)
        else:
            default_logos.setdefault(logo.team_id, logo)

    urls = {}
    for entry_id, team_id in team_ids_by_entry_id.items():
        logo = (
            entry_logos.get((team_id, entry_id))
            or season_logos.get(team_id)
            or default_logos.get(team_id)
        )
        urls[entry_id] = _stored_team_logo_url(logo) if logo else PLACEHOLDER_LOGO
    return urls


def _player_identity(session, player, league_code="ctc"):
    event = session.info.get("analytics_event")
    # Registration codes are private on the public tournament routes.
    codes = []
    if not event:
        codes = list(
            session.scalars(
                select(PlayerFriendCode.friend_code)
                .where(PlayerFriendCode.player_id == player.player_id)
                .order_by(PlayerFriendCode.friend_code)
            )
        )
    alias_rows = session.execute(
        select(
            PlayerAlias.alias_type,
            PlayerAlias.alias_value,
            PlayerAlias.last_seen_match_id,
            PlayerAlias.player_alias_id,
        )
        .where(
            PlayerAlias.player_id == player.player_id,
            league_alias_filter(league_code, session=session),
        )
        .order_by(PlayerAlias.alias_type, PlayerAlias.alias_value)
    ).all()
    aliases = defaultdict(list)
    for row in alias_rows:
        if row.alias_value not in aliases[row.alias_type]:
            aliases[row.alias_type].append(row.alias_value)

    entry_rows = session.execute(
        select(
            Season.season_id,
            *scope_labels(session),
            Season.season_number,
            Team.team_id,
            Team.canonical_name,
            TeamSeasonEntry.display_name,
            TeamSeasonEntry.clan_tag,
            PlayerSeasonEntry.flag,
            PlayerSeasonEntry.first_seen_match_id,
            PlayerSeasonEntry.last_seen_match_id,
            PlayerSeasonEntry.player_season_entry_id,
            TeamSeasonEntry.team_season_entry_id,
        )
        .outerjoin(Season, Season.season_id == PlayerSeasonEntry.season_id)
        .outerjoin(Division, Division.division_id == PlayerSeasonEntry.division_id)
        .join(
            TeamSeasonEntry,
            TeamSeasonEntry.team_season_entry_id == PlayerSeasonEntry.team_season_entry_id,
        )
        .join(Team, Team.team_id == TeamSeasonEntry.team_id)
        .where(
            participation(session),
            PlayerSeasonEntry.player_id == player.player_id,
            PlayerSeasonEntry.tournament_id == event.tournament_id
            if event
            else Season.league_code == league_code,
        )
    ).all()
    entries = sorted(
        entry_rows,
        key=lambda row: (
            row.season_number or 0,
            row.last_seen_match_id or 0,
            row.player_season_entry_id,
        ),
        reverse=True,
    )
    latest = entries[0] if entries else None

    recent_lounge_alias = max(
        (row for row in alias_rows if row.alias_type == "lounge_name"),
        key=lambda row: (row.last_seen_match_id or 0, row.player_alias_id),
        default=None,
    )
    display_name = (
        player.canonical_name
        or (recent_lounge_alias.alias_value if recent_lounge_alias else None)
        or next((row.alias_value for row in alias_rows if row.alias_type == "table_name"), None)
        or next((row.alias_value for row in alias_rows if row.alias_type == "mii_name"), None)
        or f"Player {player.player_id}"
    )

    return {
        "player_id": player.player_id,
        "name": display_name,
        "canonical_name": player.canonical_name,
        "primary_friend_code": None if event else player.primary_friend_code,
        "friend_codes": codes,
        "aliases": dict(aliases),
        "flag": latest.flag if latest else None,
        "current_team": (
            {
                "team_id": latest.team_id,
                "name": _team_display_name(
                    latest.display_name, latest.clan_tag, latest.canonical_name
                ),
                "tag": latest.clan_tag,
                "season": latest.season_code,
                "division": latest.division_code,
                "logo_url": _team_logo_url(
                    session,
                    latest.team_id,
                    latest.season_id,
                    latest.team_season_entry_id,
                ),
            }
            if latest
            else None
        ),
        "appearances": [
            {
                "season": row.season_code,
                "division": row.division_code,
                "team_id": row.team_id,
                "team_name": _team_display_name(row.display_name, row.clan_tag, row.canonical_name),
                "team_tag": row.clan_tag,
                "first_seen_match_id": row.first_seen_match_id,
                "last_seen_match_id": row.last_seen_match_id,
            }
            for row in entries
        ],
    }


def _player_race_rows(
    session, player_id, scope, team_id=None, match_set="regular", team_season_entry_id=None
):
    statement = (
        select(
            RacePlayerResult.race_id,
            RacePlayerResult.match_team_id,
            RacePlayerResult.score,
            RacePlayerResult.position,
            RacePlayerResult.role,
            RacePlayerResult.role_source,
            Race.race_number,
            Track.track_id,
            Track.canonical_name.label("track_name"),
            Match.match_id,
            Match.match_label,
            Match.format,
            Match.match_number,
            Match.races_played,
            Season.season_id,
            *scope_labels(session),
            Season.season_number,
            Team.team_id,
            Team.canonical_name.label("team_name"),
            TeamSeasonEntry.clan_tag,
        )
        .join(Race, Race.race_id == RacePlayerResult.race_id)
        .join(Track, Track.track_id == Race.track_id)
        .join(Match, Match.match_id == Race.match_id)
        .outerjoin(Season, Season.season_id == Match.season_id)
        .outerjoin(Division, Division.division_id == Match.division_id)
        .join(MatchTeam, MatchTeam.match_team_id == RacePlayerResult.match_team_id)
        .join(
            TeamSeasonEntry,
            TeamSeasonEntry.team_season_entry_id == MatchTeam.team_season_entry_id,
        )
        .join(Team, Team.team_id == TeamSeasonEntry.team_id)
        .where(
            RacePlayerResult.player_id == player_id,
            league_match_filter(scope),
        )
    )
    if team_id is not None:
        statement = statement.where(Team.team_id == team_id)
    if team_season_entry_id is not None:
        statement = statement.where(TeamSeasonEntry.team_season_entry_id == team_season_entry_id)
    statement = apply_match_set(statement, match_set)
    statement = apply_analytics_race_filter(statement, session)
    return session.execute(statement.order_by(Match.match_id, Race.race_number)).all()


def _match_team_rows(session, match_ids):
    if not match_ids:
        return []
    return session.execute(
        select(
            MatchTeam.match_id,
            MatchTeam.match_team_id,
            MatchTeam.final_score,
            MatchTeam.raw_total_score,
            MatchTeam.team_penalty_points,
            Team.team_id,
            Team.canonical_name,
            TeamSeasonEntry.display_name,
            TeamSeasonEntry.clan_tag,
            TeamSeasonEntry.team_season_entry_id,
        )
        .join(
            TeamSeasonEntry,
            TeamSeasonEntry.team_season_entry_id == MatchTeam.team_season_entry_id,
        )
        .join(Team, Team.team_id == TeamSeasonEntry.team_id)
        .where(MatchTeam.match_id.in_(match_ids))
        .order_by(MatchTeam.match_id, MatchTeam.match_team_id)
    ).all()


def _final_score(row):
    if row.final_score is not None:
        return int(row.final_score)
    return int(row.raw_total_score or 0) - int(row.team_penalty_points or 0)


def _player_ranking(
    session,
    player_id,
    scope,
    min_races,
    role,
    team_id=None,
    match_set="regular",
    include_unaccounted=False,
    team_season_entry_id=None,
):
    if not scope.tournament_id and (scope.season_id is None or scope.division_id is None):
        return None
    statement = (
        select(
            RacePlayerResult.player_id,
            RacePlayerResult.race_id,
            RacePlayerResult.match_team_id,
            RacePlayerResult.score,
            RacePlayerResult.position,
            RacePlayerResult.role,
            RacePlayerResult.role_source,
        )
        .join(Race, Race.race_id == RacePlayerResult.race_id)
        .join(Match, Match.match_id == Race.match_id)
        .join(MatchTeam, MatchTeam.match_team_id == RacePlayerResult.match_team_id)
        .join(
            TeamSeasonEntry,
            TeamSeasonEntry.team_season_entry_id == MatchTeam.team_season_entry_id,
        )
        .where(
            Match.season_id == scope.season_id,
            Match.division_id == scope.division_id,
        )
    )
    if team_id is not None:
        statement = statement.where(TeamSeasonEntry.team_id == team_id)
    if team_season_entry_id is not None:
        statement = statement.where(TeamSeasonEntry.team_season_entry_id == team_season_entry_id)
    statement = apply_match_set(statement, match_set)
    statement = apply_analytics_race_filter(statement, session)
    rows = list(session.execute(statement).all())
    confirmed = confirmed_5v5_race_ids(session, rows)
    _, classified = role_coverage(rows, confirmed)
    by_player = defaultdict(list)
    for classified_row in classified:
        by_player[classified_row[0].player_id].append(classified_row)

    aggregates = (
        aggregate_player_rows(
            session, scope, match_set, team_id=team_id, team_season_entry_id=team_season_entry_id
        )
        if include_unaccounted
        else []
    )
    aggregates_by_player = defaultdict(list)
    for row in aggregates:
        aggregates_by_player[row.player_id].append(row)
        by_player.setdefault(row.player_id, [])
    values = {}
    for current_player_id, player_rows in by_player.items():
        metrics = add_aggregate_metrics(
            summarize_role_rows(player_rows, role), aggregates_by_player[current_player_id], role
        )
        if metrics["scored_races"] < min_races:
            continue
        multiplier = 12 if role == "runner" else 1
        values[current_player_id] = metrics["total_points"] / metrics["scored_races"] * multiplier
    target = values.get(player_id)
    if target is None:
        return {"eligible": False, "minimum_races": min_races, "population": len(values)}
    rank = 1 + sum(1 for value in values.values() if value > target)
    return {
        "eligible": True,
        "rank": rank,
        "population": len(values),
        "minimum_races": min_races,
        "metric": "12_race_pace" if role == "runner" else "bagger_points_per_race",
        "value": _round(target),
    }


def _player_match_summary(
    first, teams, player_score, role_races, scored_races, excluded_score_rows
):
    match_id = first.match_id
    own_team = next(
        (team for team in teams if team.match_team_id == first.match_team_id),
        None,
    )
    opponents = [
        team for team in teams if not own_team or team.match_team_id != own_team.match_team_id
    ]
    own_final = _final_score(own_team) if own_team else None
    opponent_final = max((_final_score(team) for team in opponents), default=None)
    match_result = _result(own_final, opponent_final)
    return {
        "match_id": match_id,
        "label": first.match_label,
        "season": first.season_code,
        "season_number": first.season_number,
        "division": first.division_code,
        "match_number": first.match_number,
        "team": {
            "team_id": first.team_id,
            "name": first.team_name,
            "tag": first.clan_tag,
            "score": own_final,
        },
        "opponents": [
            {
                "team_id": team.team_id,
                "name": _team_display_name(team.display_name, team.clan_tag, team.canonical_name),
                "tag": team.clan_tag,
                "score": _final_score(team),
            }
            for team in opponents
        ],
        "result": match_result,
        "player_score": player_score,
        "role_races": role_races,
        "scored_role_races": scored_races,
        "excluded_score_rows": excluded_score_rows,
    }


def player_report(session, player_id, league, role, match_set, include_unaccounted):
    """Share race classification across the two statistics panels."""
    scope = _resolve_scope(session, league=league)
    rows = _player_race_rows(session, player_id, scope, match_set=match_set)
    _, classified = role_coverage(rows, confirmed_5v5_race_ids(session, rows))
    metrics, _, _, _ = _player_summary(
        session, scope, player_id, rows, classified, role, match_set, include_unaccounted
    )
    return metrics, summarize_tracks(classified, role, 2)


def _player_summary(
    session,
    scope,
    player_id,
    rows,
    classified,
    role,
    match_set,
    include_unaccounted,
    team_id=None,
    team_season_entry_id=None,
):
    selected = [item for item in classified if item[1] == role]
    available_aggregates = aggregate_player_rows(
        session,
        scope,
        match_set,
        player_id=player_id,
        team_id=team_id,
        team_season_entry_id=team_season_entry_id,
    )
    aggregates = available_aggregates if include_unaccounted else []
    metrics = add_aggregate_metrics(summarize_role_rows(classified, role), aggregates, role)
    if role == "bagger":
        metrics.update(bagger_counterpart_summary(session, player_id, classified))

    match_groups = defaultdict(list)
    for row in rows:
        match_groups[row.match_id].append(row)
    selected_by_match = defaultdict(list)
    for row, _classified_role, _source in selected:
        selected_by_match[row.match_id].append(row)
    aggregate_groups = defaultdict(list)
    for row in aggregates:
        aggregate_groups[row.match_id].append(row)
    match_ids = list(set(match_groups) | set(aggregate_groups))
    teams_by_match = defaultdict(list)
    for row in _match_team_rows(session, match_ids):
        teams_by_match[row.match_id].append(row)

    recent_matches = []
    match_scores = []
    for match_id, match_rows in match_groups.items():
        first = match_rows[0]
        role_rows = selected_by_match[match_id]
        valid_scores = [row.score for row in role_rows if valid_race_score(row.score)]
        player_score = sum(valid_scores) if valid_scores else None
        excluded_score_rows = sum(
            1 for row in role_rows if row.score is not None and not valid_race_score(row.score)
        )
        recent_matches.append(
            _player_match_summary(
                first,
                teams_by_match[match_id],
                player_score,
                len({row.race_id for row in role_rows}),
                len(valid_scores),
                excluded_score_rows,
            )
        )
        if player_score is not None:
            match_scores.append(player_score)

    for match_id, aggregate_rows in aggregate_groups.items():
        first = aggregate_rows[0]
        selected_scores = [
            row.UnaccountedPlayerScore
            for row in aggregate_rows
            if row.UnaccountedPlayerScore.role == role
        ]
        count = sum(row.races for row in selected_scores)
        score = sum(row.points for row in selected_scores) if count else None
        recent_matches.append(
            {
                **_player_match_summary(first, teams_by_match[match_id], score, count, count, 0),
                "score_source": "unaccounted",
                "entry_mode": first.entry_mode,
            }
        )
        if score is not None:
            match_scores.append(score)

    recent_matches.sort(
        key=lambda row: (
            row["season_number"] or 0,
            row["match_number"] or 0,
            row["match_id"],
        ),
        reverse=True,
    )

    gp_scores = []
    for match_rows in selected_by_match.values():
        gp_groups = defaultdict(list)
        for row in match_rows:
            gp_groups[(int(row.race_number) - 1) // 4].append(row)
        for gp_index, gp_rows in gp_groups.items():
            expected = set(range(gp_index * 4 + 1, gp_index * 4 + 5))
            race_numbers = {int(row.race_number) for row in gp_rows if valid_race_score(row.score)}
            if race_numbers == expected:
                gp_scores.append(sum(row.score for row in gp_rows if valid_race_score(row.score)))

    for aggregate_rows in aggregate_groups.values():
        by_gp = defaultdict(list)
        for row in aggregate_rows:
            score = row.UnaccountedPlayerScore
            if score.gp_number and score.role == role:
                by_gp[score.gp_number].append(score)
        gp_scores.extend(
            sum(row.points for row in scores)
            for scores in by_gp.values()
            if sum(row.races for row in scores) == 4
        )

    record = {"wins": 0, "losses": 0, "ties": 0, "unknown": 0}
    for row in recent_matches:
        record[_record_key(row["result"])] += 1

    metrics.update(
        {
            "matches": len(match_ids),
            "seasons": len({row.season_id for row in [*rows, *aggregates]}),
            "teams": len({row.team_id for row in [*rows, *aggregates]}),
            "best_match_score": max(match_scores, default=None),
            "best_gp_score": max(gp_scores, default=None),
        }
    )
    return metrics, available_aggregates, record, recent_matches


def get_player_overview(
    player_id,
    league="ctc",
    season=None,
    division=None,
    team_id=None,
    min_races=12,
    role="runner",
    match_set="regular",
    session=None,
    include_unaccounted=False,
    team_season_entry_id=None,
):
    role = normalize_role(role)
    match_set = normalize_match_set(match_set)
    if session is None:
        with analytics_session(SessionLocal) as owned_session:
            return get_player_overview(
                player_id,
                league=league,
                season=season,
                division=division,
                team_id=team_id,
                team_season_entry_id=team_season_entry_id,
                min_races=min_races,
                role=role,
                match_set=match_set,
                session=owned_session,
                include_unaccounted=include_unaccounted,
            )

    scope = _resolve_scope(session, league=league, season=season, division=division)
    player = league_player(session, player_id, scope.league_code)
    if not player:
        raise DashboardNotFound("Player not found.")
    if team_id is not None and not session.get(Team, team_id):
        raise DashboardError("Unknown team filter.")

    rows = _player_race_rows(
        session,
        player_id,
        scope,
        team_id=team_id,
        match_set=match_set,
        team_season_entry_id=team_season_entry_id,
    )
    confirmed = confirmed_5v5_race_ids(session, rows)
    coverage, classified = role_coverage(rows, confirmed)
    metrics, available_aggregates, record, recent_matches = _player_summary(
        session,
        scope,
        player_id,
        rows,
        classified,
        role,
        match_set,
        include_unaccounted,
        team_id,
        team_season_entry_id,
    )
    identity = _player_identity(session, player, scope.league_code)
    return {
        "identity": identity,
        "role": role,
        "scope": {
            **_scope_payload(scope),
            "team_id": team_id,
            "match_set": match_set,
            "include_unaccounted": include_unaccounted,
            "has_unaccounted_matches": bool(available_aggregates),
        },
        "metrics": metrics,
        "role_coverage": coverage,
        "record": record,
        "ranking": _player_ranking(
            session,
            player_id,
            scope,
            min_races,
            role,
            team_id=team_id,
            team_season_entry_id=team_season_entry_id,
            match_set=match_set,
            include_unaccounted=include_unaccounted,
        ),
        "recent_matches": recent_matches[:5],
        "score_trend": [
            {
                "match_id": row["match_id"],
                "label": row["label"],
                "score": row["player_score"],
                "role_races": row["role_races"],
                "scored_role_races": row["scored_role_races"],
                "excluded_score_rows": row["excluded_score_rows"],
            }
            for row in reversed(recent_matches[:10])
        ],
    }


def get_player_performance(
    player_id,
    league="ctc",
    season=None,
    division=None,
    team_id=None,
    role="runner",
    match_set="regular",
    session=None,
    include_unaccounted=False,
    team_season_entry_id=None,
):
    role = normalize_role(role)
    match_set = normalize_match_set(match_set)
    if session is None:
        with analytics_session(SessionLocal) as owned_session:
            return get_player_performance(
                player_id,
                league=league,
                season=season,
                division=division,
                team_id=team_id,
                team_season_entry_id=team_season_entry_id,
                role=role,
                match_set=match_set,
                session=owned_session,
                include_unaccounted=include_unaccounted,
            )
    scope = _resolve_scope(session, league=league, season=season, division=division)
    if not league_player(session, player_id, scope.league_code):
        raise DashboardNotFound("Player not found.")
    if team_id is not None and not session.get(Team, team_id):
        raise DashboardError("Unknown team filter.")
    rows = _player_race_rows(
        session,
        player_id,
        scope,
        team_id=team_id,
        match_set=match_set,
        team_season_entry_id=team_season_entry_id,
    )
    confirmed = confirmed_5v5_race_ids(session, rows)
    coverage, classified = role_coverage(rows, confirmed)
    selected_rows = [row for row, classified_role, _source in classified if classified_role == role]
    aggregates = (
        aggregate_player_rows(
            session,
            scope,
            match_set,
            player_id=player_id,
            team_id=team_id,
            team_season_entry_id=team_season_entry_id,
        )
        if include_unaccounted
        else []
    )
    metrics = add_aggregate_metrics(summarize_role_rows(classified, role), aggregates, role)
    if role == "bagger":
        metrics.update(bagger_counterpart_summary(session, player_id, classified))

    score_distribution = defaultdict(int)
    placement_distribution = defaultdict(int)
    by_race_number = defaultdict(list)
    by_gp_number = defaultdict(list)
    for row in selected_rows:
        if valid_race_score(row.score):
            score_distribution[row.score] += 1
            by_race_number[int(row.race_number)].append(row.score)
            by_gp_number[((int(row.race_number) - 1) // 4) + 1].append(row.score)
        if valid_placement(row.position):
            placement_distribution[int(row.position)] += 1

    gp_totals = {gp: [sum(scores), len(scores)] for gp, scores in by_gp_number.items()}
    for row in aggregates:
        score = row.UnaccountedPlayerScore
        if score.role == role and score.gp_number and score.races:
            totals = gp_totals.setdefault(score.gp_number, [0, 0])
            totals[0] += score.points
            totals[1] += score.races
    return {
        "player_id": player_id,
        "role": role,
        "scope": {
            **_scope_payload(scope),
            "team_id": team_id,
            "match_set": match_set,
            "include_unaccounted": include_unaccounted,
        },
        "metrics": metrics,
        "role_coverage": coverage,
        "score_distribution": [
            {"score": score, "races": races} for score, races in sorted(score_distribution.items())
        ],
        "placement_distribution": [
            {"position": position, "races": races}
            for position, races in sorted(placement_distribution.items())
        ],
        "by_race_number": [
            {
                "race_number": race_number,
                "average": _round(sum(scores) / len(scores)),
                "races": len(scores),
            }
            for race_number, scores in sorted(by_race_number.items())
        ],
        "by_gp_number": [
            {
                "gp_number": gp_number,
                "average": _round(totals[0] / totals[1]),
                "races": totals[1],
            }
            for gp_number, totals in sorted(gp_totals.items())
        ],
    }


def get_player_tracks(
    player_id,
    league="ctc",
    season=None,
    division=None,
    team_id=None,
    min_races=12,
    role="runner",
    match_set="regular",
    session=None,
    team_season_entry_id=None,
):
    role = normalize_role(role)
    match_set = normalize_match_set(match_set)
    if session is None:
        with analytics_session(SessionLocal) as owned_session:
            return get_player_tracks(
                player_id,
                league=league,
                season=season,
                division=division,
                team_id=team_id,
                team_season_entry_id=team_season_entry_id,
                min_races=min_races,
                role=role,
                match_set=match_set,
                session=owned_session,
            )
    scope = _resolve_scope(session, league=league, season=season, division=division)
    if not league_player(session, player_id, scope.league_code):
        raise DashboardNotFound("Player not found.")
    if team_id is not None and not session.get(Team, team_id):
        raise DashboardError("Unknown team filter.")
    rows = _player_race_rows(
        session,
        player_id,
        scope,
        team_id=team_id,
        match_set=match_set,
        team_season_entry_id=team_season_entry_id,
    )
    confirmed = confirmed_5v5_race_ids(session, rows)
    coverage, classified = role_coverage(rows, confirmed)
    return {
        "player_id": player_id,
        "role": role,
        "scope": {**_scope_payload(scope), "team_id": team_id, "match_set": match_set},
        "minimum_races": min_races,
        "role_coverage": coverage,
        "tracks": summarize_tracks(classified, role, min_races),
    }


def summarize_tracks(classified, role, min_races):
    tracks = defaultdict(list)
    names = {}
    for item in classified:
        row, classified_role, _source = item
        if classified_role != role:
            continue
        tracks[row.track_id].append(item)
        names[row.track_id] = row.track_name

    results = []
    for track_id, track_rows in tracks.items():
        track_metrics = summarize_role_rows(track_rows, role)
        if track_metrics["scored_races"] < min_races:
            continue
        track_metrics.pop("role")
        results.append(
            {
                "track_id": track_id,
                "name": names[track_id],
                "role": role,
                **track_metrics,
            }
        )
    results.sort(
        key=lambda row: (
            row["points_per_race"] is None,
            -(row["points_per_race"] or 0),
            -row["races"],
            row["name"].lower(),
        )
    )
    return results


def get_track_player_rankings(
    track_id,
    season,
    division,
    league="ctc",
    role="runner",
    min_races=2,
    match_set="regular",
    session=None,
):
    role = normalize_role(role)
    match_set = normalize_match_set(match_set)
    if session is None:
        with analytics_session(SessionLocal) as owned_session:
            return get_track_player_rankings(
                track_id,
                season=season,
                division=division,
                league=league,
                role=role,
                min_races=min_races,
                match_set=match_set,
                session=owned_session,
            )

    scope = _resolve_scope(session, league=league, season=season, division=division)
    if not scope.tournament_id and (scope.season_id is None or scope.division_id is None):
        raise DashboardError("Track player rankings require season and division.")
    if not session.get(Track, track_id):
        raise DashboardNotFound("Track not found.")

    statement = (
        select(
            RacePlayerResult.player_id,
            RacePlayerResult.race_id,
            RacePlayerResult.match_team_id,
            RacePlayerResult.score,
            RacePlayerResult.position,
            RacePlayerResult.role,
            RacePlayerResult.role_source,
            Player.canonical_name,
        )
        .join(Race, Race.race_id == RacePlayerResult.race_id)
        .join(Match, Match.match_id == Race.match_id)
        .join(Player, Player.player_id == RacePlayerResult.player_id)
        .where(
            Race.track_id == track_id,
            Match.season_id == scope.season_id,
            Match.division_id == scope.division_id,
        )
        .order_by(RacePlayerResult.player_id, Race.race_id)
    )
    statement = apply_match_set(statement, match_set)
    statement = apply_analytics_race_filter(statement, session)
    rows = list(session.execute(statement).all())
    confirmed = confirmed_5v5_race_ids(session, rows)
    _, classified = role_coverage(rows, confirmed)
    by_player = defaultdict(list)
    for item in classified:
        by_player[item[0].player_id].append(item)

    display_names = _display_names_for_players(
        session,
        by_player,
        {row.player_id: row.canonical_name for row in rows if row.canonical_name},
        league_code=scope.league_code,
    )

    players = []
    exact_sort_values = {}
    for player_id, player_rows in by_player.items():
        metrics = summarize_role_rows(player_rows, role)
        if metrics["scored_races"] < min_races:
            continue
        coverage, _ = role_coverage([item[0] for item in player_rows], confirmed)
        name = display_names.get(player_id) or f"Player {player_id}"
        exact_sort_values[player_id] = (
            metrics["total_points"] / metrics["scored_races"] * (12 if role == "runner" else 1)
        )
        players.append(
            {
                "player_id": player_id,
                "name": name,
                "role": role,
                "metrics": metrics,
                "role_coverage": coverage,
            }
        )

    players.sort(
        key=lambda row: (
            -exact_sort_values[row["player_id"]],
            -row["metrics"]["races"],
            row["name"].lower(),
            row["player_id"],
        )
    )
    return {
        "role": role,
        "scope": _scope_payload(scope),
        "track_id": track_id,
        "minimum_races": min_races,
        "players": players,
    }
