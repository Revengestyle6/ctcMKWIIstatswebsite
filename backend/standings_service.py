from collections import defaultdict

from analytics_eligibility import analytics_excluded_race_ids
from models import (
    Division,
    DivisionConference,
    DivisionPlayoffConfig,
    Match,
    MatchTeam,
    Player,
    Race,
    RacePlayerResult,
    Team,
    TeamSeasonEntry,
    Tournament,
    UnaccountedMatch,
)
from player_dashboard_stats import team_logo_urls_for_entries
from player_display_names import _display_names_for_players
from player_role_analytics import confirmed_5v5_race_ids, role_coverage, valid_race_score
from sqlalchemy import select
from stats_queries import _get_scope, list_playoff_series
from unaccounted_matches import aggregate_player_rows

LEADERBOARD_ROLES = ("runner", "bagger")


def _empty_record(entry, team, logo_url, conference=None):
    return {
        "team_id": entry.team_id,
        "team_season_entry_id": entry.team_season_entry_id,
        "name": entry.display_name or (team.canonical_name if team else entry.clan_tag),
        "tag": entry.clan_tag,
        "hex_color": entry.hex_color,
        "logo_url": logo_url,
        "status": entry.competition_status,
        "status_note": entry.competition_status_note,
        "unaccounted_matches": 0,
        "played": 0,
        "wins": 0,
        "ties": 0,
        "losses": 0,
        "points_for": 0,
        "points_against": 0,
        "point_differential": 0,
        "standings_points": 0,
        "bonus_points": 0,
        "head_to_head_differential": 0,
        "conference": (
            {
                "id": conference.division_conference_id,
                "code": conference.conference_code,
                "name": conference.conference_name,
                "sort_order": conference.sort_order,
            }
            if conference
            else None
        ),
    }


def _adjusted_match(team_rows, records, result_type):
    left, right = team_rows
    if result_type == "mutual_tie":
        return {left.team_season_entry_id: 0, right.team_season_entry_id: 0}, False, False
    left_inactive = records[left.team_season_entry_id]["status"] == "dropped"
    right_inactive = records[right.team_season_entry_id]["status"] == "dropped"
    if left_inactive and right_inactive:
        return {left.team_season_entry_id: 0, right.team_season_entry_id: 0}, True, True
    if left_inactive:
        return {left.team_season_entry_id: 0, right.team_season_entry_id: 150}, True, False
    if right_inactive:
        return {left.team_season_entry_id: 150, right.team_season_entry_id: 0}, True, False
    return (
        {
            left.team_season_entry_id: int(left.final_score or 0),
            right.team_season_entry_id: int(right.final_score or 0),
        },
        False,
        False,
    )


def _apply_result(records, team_rows, scores, both_inactive, result_type, *, points=(3, 2, 1, 20)):
    win, draw, bonus, threshold = points
    left, right = team_rows
    left_id = left.team_season_entry_id
    right_id = right.team_season_entry_id
    left_record = records[left_id]
    right_record = records[right_id]
    for record, score_for, score_against in (
        (left_record, scores[left_id], scores[right_id]),
        (right_record, scores[right_id], scores[left_id]),
    ):
        record["played"] += 1
        record["points_for"] += score_for
        record["points_against"] += score_against

    if result_type == "mutual_tie":
        left_record["ties"] += 1
        right_record["ties"] += 1
        return {left_id: 0, right_id: 0}, {left_id: "tie", right_id: "tie"}
    if both_inactive:
        left_record["losses"] += 1
        right_record["losses"] += 1
        return {left_id: 0, right_id: 0}, {left_id: "loss", right_id: "loss"}
    if scores[left_id] == scores[right_id]:
        for record in (left_record, right_record):
            record["ties"] += 1
            record["standings_points"] += draw
        return {left_id: draw, right_id: draw}, {left_id: "tie", right_id: "tie"}

    winner_id, loser_id = (
        (left_id, right_id) if scores[left_id] > scores[right_id] else (right_id, left_id)
    )
    records[winner_id]["wins"] += 1
    records[winner_id]["standings_points"] += win
    records[loser_id]["losses"] += 1
    awarded = {winner_id: win, loser_id: 0}
    if scores[winner_id] - scores[loser_id] <= threshold:
        records[loser_id]["bonus_points"] += bonus
        records[loser_id]["standings_points"] += bonus
        awarded[loser_id] = bonus
    return awarded, {winner_id: "win", loser_id: "loss"}


def _tied_match_metrics(entry_ids, matches, *, cross_conference):
    tied = set(entry_ids)
    metrics = {
        entry_id: {
            "points": 0,
            "wins": 0,
            "ties": 0,
            "losses": 0,
            "differential": 0,
            "series_wins": 0,
            "series_average_differential": 0.0,
        }
        for entry_id in entry_ids
    }
    series = defaultdict(lambda: defaultdict(lambda: {"differential": 0, "matches": 0}))
    for match in matches:
        teams = match["teams"]
        ids = {team["team_season_entry_id"] for team in teams}
        if len(ids) != 2 or not ids.issubset(tied):
            continue
        for team in teams:
            entry_id = team["team_season_entry_id"]
            opponent_id = next(
                candidate["team_season_entry_id"]
                for candidate in teams
                if candidate["team_season_entry_id"] != entry_id
            )
            metric = metrics[entry_id]
            metric["points"] += team["standings_points"]
            outcome_field = {"win": "wins", "tie": "ties", "loss": "losses"}[team["outcome"]]
            metric[outcome_field] += 1
            differential = team["adjusted_score"] - team["adjusted_opponent_score"]
            metric["differential"] += differential
            series[entry_id][opponent_id]["differential"] += differential
            series[entry_id][opponent_id]["matches"] += 1

    if cross_conference:
        for entry_id, opponents in series.items():
            for result in opponents.values():
                if result["differential"] > 0:
                    metrics[entry_id]["series_wins"] += 1
                metrics[entry_id]["series_average_differential"] += (
                    result["differential"] / result["matches"]
                )
    return metrics


def _rank_records(records, matches, *, rank_field="rank", force_general=False):
    for record in records.values():
        record["point_differential"] = record["points_for"] - record["points_against"]

    primary_groups = defaultdict(list)
    for entry_id, record in records.items():
        primary_groups[
            (
                record["standings_points"],
                record["wins"],
                record["ties"],
                record["losses"],
            )
        ].append(entry_id)
    tie_keys = {}
    for entry_ids in primary_groups.values():
        conference_ids = {
            records[entry_id]["conference"]["id"]
            for entry_id in entry_ids
            if records[entry_id]["conference"] is not None
        }
        cross_conference = not force_general and len(entry_ids) >= 3 and len(conference_ids) > 1
        metrics = _tied_match_metrics(entry_ids, matches, cross_conference=cross_conference)
        for entry_id in entry_ids:
            metric = metrics[entry_id]
            if rank_field == "rank":
                records[entry_id]["head_to_head_differential"] = metric["differential"]
            if cross_conference:
                tie_keys[entry_id] = (
                    metric["series_wins"],
                    metric["series_average_differential"],
                    records[entry_id]["point_differential"],
                )
            else:
                tie_keys[entry_id] = (
                    metric["points"],
                    metric["wins"],
                    metric["ties"],
                    -metric["losses"],
                    metric["differential"],
                    records[entry_id]["point_differential"],
                )
            if rank_field == "rank":
                records[entry_id]["tiebreak"] = {
                    "mode": "cross_conference_series" if cross_conference else "head_to_head",
                    **metric,
                }

    ordered = sorted(
        records.values(),
        key=lambda row: (
            -row["standings_points"],
            -row["wins"],
            -row["ties"],
            row["losses"],
            *(-value for value in tie_keys[row["team_season_entry_id"]]),
            row["name"].casefold(),
        ),
    )
    prior_key = None
    rank = 0
    for index, record in enumerate(ordered, start=1):
        key = (
            record["standings_points"],
            record["wins"],
            record["ties"],
            record["losses"],
            tie_keys[record["team_season_entry_id"]],
        )
        if key != prior_key:
            rank = index
            prior_key = key
        record[rank_field] = rank
    return ordered


def _race_equivalent_gps(race_count):
    return race_count / 4


def _role_eligibility(status, role, role_races, team_races):
    if status == "dropped":
        return False, f"Team {status}"
    if team_races <= 0 or role_races * 3 < team_races * 2:
        return (
            False,
            f"Played {role_races} of {team_races} team races as {role}; at least 2/3 required",
        )
    return True, None


def _role_gp_average(points, role_race_count):
    role_gps = _race_equivalent_gps(role_race_count)
    return round(points / role_gps, 2) if role_gps else None


def _leaderboard_player(player_id, entry_id, team_id, tag, status):
    return {
        "player_id": player_id,
        "team_id": team_id,
        "team_season_entry_id": entry_id,
        "team_tag": tag,
        "team_status": status,
        "races_played": 0,
        "unaccounted_match_ids": set(),
        "runner_points": 0,
        "runner_races": 0,
        "bagger_points": 0,
        "bagger_races": 0,
    }


def leaderboard_aggregates(session, scope, selected_matches, *, team_season_entry_id=None):
    if isinstance(scope, Tournament):
        return []
    return aggregate_player_rows(
        session,
        scope,
        match_set="regular" if selected_matches is None else "all",
        match_ids=selected_matches,
        team_season_entry_id=team_season_entry_id,
    )


def league_round_matches(session, scope, stage, playoff_data=None):
    """None uses the original regular-season filter. An empty set selects no matches."""
    if stage == "regular":
        return None
    if playoff_data is None:
        playoff_data = list_playoff_series(
            league_code=scope.league_code,
            season=scope.season_code,
            division=scope.division_code,
            session=session,
        )
    rounds = {series["stage"] for series in playoff_data["series"]}
    if stage not in {"total", "playoffs", *rounds}:
        raise ValueError("Unknown leaderboard round.")
    selected = {
        match["match_id"]
        for series in playoff_data["series"]
        if stage in {"total", "playoffs", series["stage"]}
        for match in series["matches"]
    }
    if stage == "total":
        selected.update(
            session.scalars(
                select(Match.match_id).where(
                    Match.season_id == scope.season_id,
                    Match.division_id == scope.division_id,
                    Match.match_type == "regular",
                )
            )
        )
    return selected


def _player_leaderboard(session, scope, records, *, selected_matches=None):
    excluded_races = analytics_excluded_race_ids(session)
    rows = session.execute(
        select(
            RacePlayerResult,
            Race.match_id,
            Race.race_number,
            TeamSeasonEntry.team_season_entry_id,
            TeamSeasonEntry.team_id,
            TeamSeasonEntry.clan_tag,
            TeamSeasonEntry.competition_status,
            Player.canonical_name,
        )
        .join(Race, Race.race_id == RacePlayerResult.race_id)
        .join(Match, Match.match_id == Race.match_id)
        .join(
            TeamSeasonEntry,
            TeamSeasonEntry.team_season_entry_id == RacePlayerResult.team_season_entry_id,
        )
        .join(Player, Player.player_id == RacePlayerResult.player_id)
        .where(
            *(
                (Match.match_id.in_(selected_matches),)
                if selected_matches is not None
                else (
                    Match.season_id == scope.season_id,
                    Match.division_id == scope.division_id,
                    Match.match_type == "regular",
                )
            ),
            Match.result_type == "played",
        )
        .order_by(Race.match_id, Race.race_number)
    ).all()
    rows = [row for row in rows if row[0].race_id not in excluded_races]
    result_objects = [row[0] for row in rows]
    confirmed_ids = confirmed_5v5_race_ids(session, result_objects)
    _, classified = role_coverage(result_objects, confirmed_ids)
    classification = {row.race_player_result_id: role for row, role, _source in classified}

    team_races = defaultdict(set)
    player_data = {}
    canonical_names = {}
    for row in rows:
        result = row[0]
        team_races[row.team_season_entry_id].add(result.race_id)
        key = (result.player_id, row.team_season_entry_id)
        data = player_data.setdefault(
            key,
            _leaderboard_player(
                result.player_id,
                row.team_season_entry_id,
                row.team_id,
                row.clan_tag,
                row.competition_status,
            ),
        )
        participated = result.position is not None or result.score is not None
        role = classification.get(result.race_player_result_id, "unknown")
        if participated:
            data["races_played"] += 1
            if role in LEADERBOARD_ROLES:
                data[f"{role}_races"] += 1
        if role in {"runner", "bagger"} and valid_race_score(result.score):
            data[f"{role}_points"] += int(result.score)
        canonical_names[result.player_id] = row.canonical_name

    aggregate_team_matches = {}
    aggregate_rows = leaderboard_aggregates(session, scope, selected_matches)
    for row in aggregate_rows:
        score = row.UnaccountedPlayerScore
        entry_id = row.team_season_entry_id
        aggregate_team_matches[(entry_id, row.match_id)] = row.races_played
        key = (row.player_id, entry_id)
        data = player_data.setdefault(
            key,
            _leaderboard_player(
                row.player_id, entry_id, row.team_id, row.clan_tag, row.competition_status
            ),
        )
        data[f"{score.role}_points"] += score.points
        data[f"{score.role}_races"] += score.races
        data["unaccounted_match_ids"].add(row.match_id)
        data["races_played"] += score.races
        canonical_names[row.player_id] = row.canonical_name
    aggregate_team_races = defaultdict(int)
    for (entry_id, _match_id), count in aggregate_team_matches.items():
        aggregate_team_races[entry_id] += count

    display_names = _display_names_for_players(
        session,
        canonical_names.keys(),
        canonical_names,
        league_code=scope.host if isinstance(scope, Tournament) else scope.league_code,
    )
    leaderboard = []
    for data in player_data.values():
        entry_id = data["team_season_entry_id"]
        team_race_count = len(team_races[entry_id]) + aggregate_team_races[entry_id]
        team_gp_count = _race_equivalent_gps(team_race_count)
        played_races = data["races_played"]
        played_gps = _race_equivalent_gps(played_races)
        data["unaccounted_matches"] = len(data.pop("unaccounted_match_ids"))
        role_gp_counts = {
            role: _race_equivalent_gps(data[f"{role}_races"]) for role in LEADERBOARD_ROLES
        }
        required_gps = team_race_count / 6
        status_eligible = data["team_status"] != "dropped"
        participation_eligible = team_race_count > 0 and played_races * 3 >= team_race_count * 2
        role_eligibility = {
            role: _role_eligibility(
                data["team_status"], role, data[f"{role}_races"], team_race_count
            )
            for role in LEADERBOARD_ROLES
        }
        data.update(
            {
                "name": display_names.get(data["player_id"], f"Player {data['player_id']}"),
                "team_gps": team_gp_count,
                "team_races": team_race_count,
                "required_races": team_race_count * 2 / 3,
                "gps_played": played_gps,
                "required_gps": required_gps,
                "eligible": status_eligible and participation_eligible,
                "eligibility_reason": (
                    f"Team {data['team_status']}"
                    if not status_eligible
                    else None
                    if participation_eligible
                    else f"Played {played_races} of {team_race_count} team races; at least 2/3 required"
                ),
                "runner_gps_played": role_gp_counts["runner"],
                "runner_eligible": role_eligibility["runner"][0],
                "runner_eligibility_reason": role_eligibility["runner"][1],
                "bagger_gps_played": role_gp_counts["bagger"],
                "bagger_eligible": role_eligibility["bagger"][0],
                "bagger_eligibility_reason": role_eligibility["bagger"][1],
                "runner_gp_average": _role_gp_average(data["runner_points"], data["runner_races"]),
                "bagger_gp_average": _role_gp_average(data["bagger_points"], data["bagger_races"]),
            }
        )
        leaderboard.append(data)
    leaderboard.sort(
        key=lambda row: (
            -(row["runner_gp_average"] if row["runner_gp_average"] is not None else -1),
            -row["runner_points"],
            row["name"].casefold(),
        )
    )
    return leaderboard


def regular_match_rows(session, season_id, division_id):
    return session.execute(
        select(
            Match.match_id,
            Match.match_number,
            Match.match_label,
            Match.result_type,
            MatchTeam.match_team_id,
            MatchTeam.team_season_entry_id,
            MatchTeam.final_score,
        )
        .join(MatchTeam, MatchTeam.match_id == Match.match_id)
        .where(
            Match.season_id == season_id,
            Match.division_id == division_id,
            Match.match_type == "regular",
        )
        .order_by(Match.match_number, Match.match_id, MatchTeam.match_team_id)
    ).all()


def get_division_standings(session, *, league, season, division, leaderboard_round="regular"):
    scope = _get_scope(session, season=season, division=division, league_code=league)
    division_record = session.get(Division, scope.division_id)
    conference_rows = session.scalars(
        select(DivisionConference)
        .where(DivisionConference.division_id == scope.division_id)
        .order_by(DivisionConference.sort_order)
    ).all()
    conferences_by_id = {
        conference.division_conference_id: conference for conference in conference_rows
    }
    team_rows = session.execute(
        select(TeamSeasonEntry, Team)
        .join(Team, Team.team_id == TeamSeasonEntry.team_id)
        .where(
            TeamSeasonEntry.season_id == scope.season_id,
            TeamSeasonEntry.division_id == scope.division_id,
        )
        .order_by(TeamSeasonEntry.display_name, TeamSeasonEntry.clan_tag)
    ).all()
    logo_urls = team_logo_urls_for_entries(
        session,
        scope.season_id,
        {entry.team_season_entry_id: team.team_id for entry, team in team_rows},
    )
    records = {
        entry.team_season_entry_id: _empty_record(
            entry,
            team,
            logo_urls[entry.team_season_entry_id],
            conferences_by_id.get(entry.conference_id),
        )
        for entry, team in team_rows
    }
    match_rows = regular_match_rows(session, scope.season_id, scope.division_id)
    by_match = defaultdict(list)
    match_metadata = {}
    for row in match_rows:
        by_match[row.match_id].append(row)
        match_metadata[row.match_id] = row

    unaccounted_ids = set(
        session.scalars(
            select(UnaccountedMatch.match_id).where(UnaccountedMatch.match_id.in_(by_match))
        )
    )
    matches = []
    for match_id, teams in by_match.items():
        teams = [team for team in teams if team.team_season_entry_id in records]
        if len(teams) != 2:
            continue
        original_scores = {team.team_season_entry_id: int(team.final_score or 0) for team in teams}
        metadata = match_metadata[match_id]
        adjusted_scores, adjusted, both_inactive = _adjusted_match(
            teams, records, metadata.result_type
        )
        awarded, outcomes = _apply_result(
            records, teams, adjusted_scores, both_inactive, metadata.result_type
        )
        match_teams = []
        for team, opponent in ((teams[0], teams[1]), (teams[1], teams[0])):
            entry_id = team.team_season_entry_id
            opponent_id = opponent.team_season_entry_id
            record = records[entry_id]
            if match_id in unaccounted_ids:
                record["unaccounted_matches"] += 1
            match_teams.append(
                {
                    "team_id": record["team_id"],
                    "team_season_entry_id": entry_id,
                    "tag": record["tag"],
                    "name": record["name"],
                    "status": record["status"],
                    "original_score": original_scores[entry_id],
                    "original_opponent_score": original_scores[opponent_id],
                    "adjusted_score": adjusted_scores[entry_id],
                    "adjusted_opponent_score": adjusted_scores[opponent_id],
                    "standings_points": awarded[entry_id],
                    "outcome": outcomes[entry_id],
                }
            )
        matches.append(
            {
                "match_id": match_id,
                "match_number": metadata.match_number,
                "label": metadata.match_label,
                "score_source": "unaccounted" if match_id in unaccounted_ids else "accounted",
                "result_type": metadata.result_type,
                "standings_adjusted": adjusted,
                "teams": match_teams,
            }
        )

    ordered = _rank_records(records, matches)
    conference_standings = []
    if division_record.is_conference_based:
        for conference in conference_rows:
            conference_records = {
                entry_id: record
                for entry_id, record in records.items()
                if record["conference"]
                and record["conference"]["id"] == conference.division_conference_id
            }
            ranked = _rank_records(
                conference_records, matches, rank_field="conference_rank", force_general=True
            )
            conference_standings.append(
                {
                    "id": conference.division_conference_id,
                    "code": conference.conference_code,
                    "name": conference.conference_name,
                    "standings": ranked,
                }
            )

    active_ordered = [record for record in ordered if record["status"] != "dropped"]
    playoff_config = session.get(DivisionPlayoffConfig, scope.division_id)
    playoff_team_count = playoff_config.playoff_team_count if playoff_config else None
    qualifiers = []
    if division_record.is_conference_based and len(conference_standings) == 2:
        winners = [
            conference["standings"][0]
            for conference in conference_standings
            if conference["standings"] and conference["standings"][0]["status"] != "dropped"
        ]
        winners = _rank_records(
            {record["team_season_entry_id"]: record for record in winners},
            matches,
            rank_field="playoff_seed_rank",
            force_general=True,
        )
        winner_ids = {record["team_season_entry_id"] for record in winners}
        wildcard_records = {
            record["team_season_entry_id"]: record
            for record in active_ordered
            if record["team_season_entry_id"] not in winner_ids
        }
        wildcards = _rank_records(wildcard_records, matches, rank_field="wildcard_rank")[:2]
        qualifiers = winners[:2] + wildcards
        playoff_team_count = 4
    elif playoff_team_count in {3, 4}:
        qualifiers = active_ordered[:playoff_team_count]
    elif len(active_ordered) in {5, 6}:
        playoff_team_count = 3
        qualifiers = active_ordered[:3]

    qualification = [
        {
            "seed": index,
            "team_id": record["team_id"],
            "team_season_entry_id": record["team_season_entry_id"],
            "tag": record["tag"],
            "name": record["name"],
            "qualification": (
                "conference_winner"
                if division_record.is_conference_based and index <= 2
                else "wild_card"
                if division_record.is_conference_based
                else "league_table"
            ),
        }
        for index, record in enumerate(qualifiers, start=1)
    ]
    playoff_data = list_playoff_series(
        league_code=league, season=scope.season_code, division=scope.division_code, session=session
    )
    selected = league_round_matches(session, scope, leaderboard_round, playoff_data)
    leaderboard = _player_leaderboard(session, scope, records, selected_matches=selected)
    return {
        "league": league,
        "season": scope.season_code,
        "division": scope.division_code,
        "rules": {
            "win_points": 3,
            "tie_points": 2,
            "close_loss_points": 1,
            "close_loss_max_margin": 20,
            "eligibility_fraction": "2/3",
            "tiebreaks": [
                "standings_points",
                "overall_wdl",
                "points_vs_tied_opponents",
                "wdl_vs_tied_opponents",
                "point_differential_vs_tied_opponents",
                "overall_point_differential",
            ],
            "cross_conference_tiebreaks": [
                "standings_points",
                "overall_wdl",
                "head_to_head_series_wins",
                "sum_of_average_series_differentials",
                "overall_point_differential",
            ],
        },
        "standings": ordered,
        "conferences": conference_standings,
        "conference_config": {
            "enabled": division_record.is_conference_based,
            "valid": (
                not division_record.is_conference_based
                or (
                    len(conference_standings) == 2
                    and len(records) == 8
                    and all(len(item["standings"]) == 4 for item in conference_standings)
                )
            ),
            "same_conference_matches": 2,
            "cross_conference_matches": 1,
        },
        "playoff_qualification": {
            "team_count": playoff_team_count,
            "seeds": qualification,
            "semifinals": (
                [[1, 4], [2, 3]]
                if playoff_team_count == 4
                else [[2, 3]]
                if playoff_team_count == 3
                else []
            ),
        },
        "matches": matches,
        "leaderboard": leaderboard,
        "playoffs": playoff_data,
    }
