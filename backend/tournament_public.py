"""Public projection of the last published calendar and current official results."""

from models import (
    Match,
    MatchTeam,
    Player,
    Race,
    RacePlayerResult,
    RaceTeamResult,
    Tournament,
    TournamentDefinition,
    TournamentPairing,
    Track,
)
from player_role_analytics import confirmed_5v5_race_ids, role_coverage, valid_race_score
from sqlalchemy import select
from standings_service import _apply_result, _empty_record, _role_gp_average
from tournament_construction import accepted, pairing_key
from tournament_format import GROUP, plan, project, seed_order
from tournament_setup import registrations


def badge(event, ref):
    if ref and ref.startswith(f"/api/admin/tournaments/{event.host}/assets/"):
        return f"/api/tournaments/{event.host}/{event.slug}/logos/{ref.split('/')[-1]}"
    return ref


def card(event, *, active=False):
    return dict(
        id=event.tournament_id,
        slug=event.slug,
        host=event.host,
        name=event.name,
        logo=badge(event, event.logo_ref),
        accent=event.accent,
        status="in progress"
        if active and event.status == "upcoming"
        else event.status.replace("_", " "),
    )


def published(session, host, slug):
    # A shared lock keeps a projection coherent with concurrent publication or correction.
    event = session.scalar(
        select(Tournament)
        .where(
            Tournament.host == host,
            Tournament.slug == slug,
            Tournament.published_revision.is_not(None),
        )
        .with_for_update(read=True)
    )
    if event:
        session.info["verified_tournament_id"] = event.tournament_id
    return event


def results(session, event, keys, entries, config):
    records = {t.team_season_entry_id: _empty_record(t, None, None) for t in entries}
    lookup = {t.team_season_entry_id: t for t in entries}
    rules = config["points"]

    games = {}
    for mid, pair, n, count, kind, team, score, penalty in session.execute(
        select(
            Match.match_id,
            Match.pairing_id,
            Match.series_match_number,
            Match.races_played,
            Match.result_type,
            MatchTeam.team_season_entry_id,
            MatchTeam.final_score,
            MatchTeam.team_penalty_points,
        )
        .join(MatchTeam, MatchTeam.match_id == Match.match_id)
        .where(Match.tournament_id == event.tournament_id)
        .order_by(Match.match_id)
    ):
        game = games.setdefault(
            mid,
            dict(
                id=mid,
                result_type=kind,
                key=keys[pair],
                number=n or 1,
                scores={},
                penalties={},
                standings={},
                count=0,
            ),
        )
        game["count"] = count
        game["scores"][team] = score
        game["penalties"][team] = penalty

    groups = {g["key"] for g in config["fixtures"]}
    for game in games.values():
        if game["key"] in groups:
            game["standings"], _ = _apply_result(
                records,
                [lookup[t] for t in game["scores"]],
                game["scores"],
                False,
                game["result_type"],
                points=(rules["win"], rules["draw"], rules["bonus"], rules["threshold"]),
            )
    return list(games.values())


def race_data(session, event, match_ids):
    rows = session.execute(
        select(RacePlayerResult, Race, Player.canonical_name, Track.canonical_name)
        .select_from(Match)
        .join(Race, Race.match_id == Match.match_id)
        .join(RacePlayerResult, RacePlayerResult.race_id == Race.race_id)
        .join(Player, Player.player_id == RacePlayerResult.player_id)
        .join(Track, Track.track_id == Race.track_id)
        .where(
            Match.tournament_id == event.tournament_id,
            Track.league_code == event.host,
            Match.match_id.in_(match_ids),
        )
        .order_by(Match.match_id, Race.race_number, RacePlayerResult.position)
    ).all()
    scores = [r[0] for r in rows]
    _, roles = role_coverage(scores, confirmed_5v5_race_ids(session, scores))
    by_result = {row.race_player_result_id: role for row, role, _ in roles}
    races = {}
    for score, race, name, track in rows:
        if race.race_id not in races:
            races[race.race_id] = dict(
                number=race.race_number, track=track, trackId=race.track_id, players=[]
            )
            races[race.race_id]["match"] = race.match_id
        if score.position is None and score.score is None:
            continue
        races[race.race_id]["players"].append(
            dict(
                id=score.player_id,
                name=name or f"Player {score.player_id}",
                team=score.team_season_entry_id,
                role=by_result.get(score.race_player_result_id, "unknown"),
                points=score.score if valid_race_score(score.score) else 0,
                position=score.position,
            )
        )
    for race_id, team, score, reason in session.execute(
        select(
            RaceTeamResult.race_id,
            MatchTeam.team_season_entry_id,
            RaceTeamResult.score,
            RaceTeamResult.reason,
        )
        .join(MatchTeam, MatchTeam.match_team_id == RaceTeamResult.match_team_id)
        .where(RaceTeamResult.race_id.in_(races), RaceTeamResult.result_type == "missing_player")
        .order_by(RaceTeamResult.race_team_result_id)
    ):
        races[race_id].setdefault("missing", []).append(
            dict(team=team, points=score, reason=reason)
        )
    return list(races.values())


def overview(session, event):
    definition = session.get(TournamentDefinition, (event.tournament_id, event.published_revision))
    entries = registrations(session, event)
    pairs = session.scalars(
        select(TournamentPairing).where(TournamentPairing.tournament_id == event.tournament_id)
    ).all()
    seeds = event.confirmed_seeds or {}
    view = plan(
        entries,
        definition.settings["construction"],
        event.time_zone,
        {},
        recorded=accepted(session, event, pairs),
        confirmed=seeds.get("entries"),
        order=seeds.get("order"),
        reason=seeds.get("reason", ""),
    )
    # Only completed, unambiguous groups can project the schedule before sign-off.
    # The entry service continues to require the recorded seed decision.
    if view["group_complete"] and view["table"] and view["series"] and not view["seeds"]:
        limit = view["config"]["qualifiers"]
        if not any(row["shared"] for row in view["table"][:limit]):
            ranked = seed_order(view["table"], limit, None, "")
            project(view["series"], view["config"]["rounds"], ranked, {}, {})
    games = results(
        session, event, {p.pairing_id: pairing_key(p) for p in pairs}, entries, view["config"]
    )
    from player_dashboard_stats import team_logo_urls_for_entries

    logos = team_logo_urls_for_entries(
        session, None, {t.team_season_entry_id: t.team_id for t in entries if not t.logo_ref}
    )
    teams = [
        dict(
            id=t.team_season_entry_id,
            team_id=t.team_id,
            name=t.display_name,
            tag=t.clan_tag,
            logo=badge(event, t.logo_ref) or logos[t.team_season_entry_id],
        )
        for t in entries
    ]
    status = event.status.replace("_", " ")
    if view["champion"] or (view["group_complete"] and not view["series"]):
        status = "completed"
    elif games:
        status = "in progress"
    return card(event) | dict(
        status=status,
        teams=teams,
        matches=games,
        zone=event.time_zone,
        fixtures=view["config"]["fixtures"],
        rounds=view["config"]["rounds"],
        points=view["config"]["points"],
        groupComplete=view["group_complete"],
        qualifiers=view["config"]["qualifiers"],
        **{key: view[key] for key in ("series", "calendar", "table", "byes", "champion", "seeds")},
    )


def analytics_match_ids(session, event, stage):
    """Use the published pairing stages without projecting standings or media."""
    from tournament_format import construct

    statement = select(Match.match_id).where(
        Match.tournament_id == event.tournament_id, Match.result_type == "played"
    )
    if stage != "total":
        definition = session.get(
            TournamentDefinition, (event.tournament_id, event.published_revision)
        )
        ids = [entry.team_season_entry_id for entry in registrations(session, event)]
        config, series, _, _ = construct(ids, definition.settings["construction"])
        pairs = session.scalars(
            select(TournamentPairing).where(TournamentPairing.tournament_id == event.tournament_id)
        )
        view = {
            "fixtures": config["fixtures"],
            "series": series,
            "matches": [{"id": pair.pairing_id, "key": pairing_key(pair)} for pair in pairs],
        }
        pairing_ids = [pair["id"] for pair in round_games(view, stage)]
        statement = statement.where(Match.pairing_id.in_(pairing_ids))
    return tuple(session.scalars(statement.order_by(Match.match_id)))


def round_games(view, stage):
    rounds = {g["key"]: GROUP for g in view["fixtures"]}
    rounds.update({g["key"]: g["round"] for g in view["series"]})
    if stage not in {"total", "playoffs", *rounds.values()}:
        raise ValueError("Unknown round.")
    return [
        g
        for g in view["matches"]
        if stage == "total"
        or rounds[g["key"]] == stage
        or (stage == "playoffs" and rounds[g["key"]] != GROUP)
    ]


def analytics(session, event, view, stage, minimum, *, match_id=None, summary=False):
    games = round_games(view, stage)
    if match_id is not None:
        games = [game for game in games if game["id"] == match_id]
        if not games:
            raise LookupError("No match in this tournament round.")
    match_ids = [game["id"] for game in games if game["result_type"] == "played"]
    if summary:
        from standings_service import _player_leaderboard

        return dict(
            leaderboard=_player_leaderboard(session, event, {}, selected_matches=match_ids),
            players=[],
            minimum=str(minimum),
            races=[],
        )
    races = race_data(session, event, match_ids)
    counts = {t["id"]: 0 for t in view["teams"]}
    team_awards = {entry: 0 for entry in counts}
    for game in games:
        for team in game["scores"]:
            counts[team] += game["count"]
    totals = {}
    for race in races:
        for award in race.get("missing", []):
            team_awards[award["team"]] += award["points"]
        for player in race["players"]:
            team = player["team"]
            for role in ("all", player["role"]):
                key = (team, player["id"], role)
                row = totals.setdefault(
                    key,
                    dict(
                        team=team,
                        id=player["id"],
                        name=player["name"],
                        role=role,
                        races=0,
                        points=0,
                    ),
                )
                row["races"] += 1
                row["points"] += player["points"]
    for row in totals.values():
        team_count = counts[row["team"]]
        row.update(
            teamRaces=team_count,
            eligible=team_count > 0
            and row["races"] * minimum.denominator >= team_count * minimum.numerator,
            average=_role_gp_average(row["points"], row["races"]),
        )

    return dict(
        leaderboard=[],
        races=races,
        missing_player_points=team_awards,
        players=sorted(totals.values(), key=lambda x: (-x["average"], -x["points"], x["id"])),
        minimum=str(minimum),
    )
