import logging
from io import BytesIO

import dashboard_stats as dashboards
import stats_db as stats
from dashboard_stats import DashboardError
from flask import Blueprint, jsonify, request, send_file
from match_editor_catalog import list_player_team_memberships, list_team_roster_pool
from media_storage import get_media_storage
from mkc_registry import lookup_mkc_player
from models import TeamLogo
from standings_audit import get_standings_audit
from standings_service import get_division_standings
from tournament_analytics import analytics_session, tournament_analytics
from track_analytics import get_track_analytics, get_track_dashboard

from routes.common import (
    division_arg,
    error_response,
    explicit_league_arg,
    include_unaccounted_arg,
    league_arg,
    match_set_arg,
    minimum_races_arg,
    optional_int_arg,
    role_arg,
    season_arg,
)

logger = logging.getLogger(__name__)
public_api = Blueprint("public_api", __name__)


@public_api.get("/api/team-logos/<int:logo_id>/content")
def api_team_logo_content(logo_id):
    try:
        with stats.SessionLocal() as session:
            logo = session.get(TeamLogo, logo_id)
            if logo is None or not logo.asset_path.startswith("team-logos/"):
                return jsonify({"error": "Team logo not found."}), 404
            media = get_media_storage().read(logo.asset_path)
        response = send_file(
            BytesIO(media.content),
            mimetype=media.content_type,
            download_name=f"team-logo-{logo_id}.webp",
            conditional=True,
            etag=True,
            max_age=31536000,
        )
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response
    except FileNotFoundError:
        return jsonify({"error": "Team logo content not found."}), 404


@public_api.get("/api/player")
def player_stats():
    player_name = request.args.get("name")
    if not player_name:
        return jsonify({"error": "Player name is required"}), 400
    try:
        role = role_arg()
        results = stats.findtopplayertracks(
            player_name,
            min_races=2,
            division=division_arg(),
            season=season_arg(),
            role=role,
            match_set=match_set_arg(),
            league=league_arg(),
        )
        return jsonify({"player": player_name, "role": role, "results": results})
    except Exception as error:
        return error_response(error)


@public_api.get("/api/player-avg")
def player_avg():
    player_name = request.args.get("name")
    if not player_name:
        return jsonify({"error": "Player name is required"}), 400
    try:
        result = stats.findplayeravg(
            player_name,
            division=division_arg(),
            season=season_arg(),
            role=role_arg(),
            match_set=match_set_arg(),
            include_unaccounted=include_unaccounted_arg(),
            league=league_arg(),
        )
        return jsonify(result)
    except Exception as error:
        return error_response(error)


@public_api.get("/api/players")
def api_players():
    try:
        return jsonify(
            stats.list_players(
                season=season_arg(), division=division_arg(), league_code=league_arg()
            )
        )
    except Exception as error:
        logger.exception("Failed to list players")
        return error_response(error)


@public_api.get("/api/player-directory")
def api_player_directory():
    try:
        all_scopes = str(request.args.get("all_scopes") or "").lower() in {
            "1",
            "true",
            "yes",
        }
        return jsonify(
            stats.list_player_directory(
                season=season_arg(),
                division=division_arg(),
                league_code=league_arg(),
                all_scopes=all_scopes,
            )
        )
    except Exception as error:
        return error_response(error)


@public_api.get("/api/player-identities/batch")
def api_player_identities_batch():
    try:
        friend_codes = (request.args.get("friend_codes") or "").split(",")
        return jsonify(stats.find_player_identities_batch(friend_codes))
    except Exception as error:
        return error_response(error)


@public_api.get("/api/player-identities")
def api_player_identities():
    try:
        friend_code = request.args.get("friend_code")
        result = stats.find_player_identities(
            friend_code=friend_code,
            query=request.args.get("query"),
        )
        if friend_code and not result["results"]:
            result["mkc_lookup"] = lookup_mkc_player(friend_code)
        return jsonify(result)
    except Exception as error:
        return error_response(error)


@public_api.get("/api/team-roster-pool")
def api_team_roster_pool():
    try:
        with stats.SessionLocal() as session:
            return jsonify(
                list_team_roster_pool(
                    session,
                    request.args.get("league"),
                    request.args.get("season"),
                    request.args.get("division"),
                    request.args.get("team_id", type=int),
                    request.args.get("team_season_entry_id", type=int),
                )
            )
    except Exception as error:
        return error_response(error)


@public_api.get("/api/player-team-memberships")
def api_player_team_memberships():
    try:
        raw_player_ids = request.args.get("player_ids", "")
        player_ids = [int(value.strip()) for value in raw_player_ids.split(",") if value.strip()]
        if len(player_ids) > 100:
            raise ValueError("No more than 100 player IDs may be checked at once.")
        with stats.SessionLocal() as session:
            return jsonify(
                list_player_team_memberships(
                    session,
                    request.args.get("league"),
                    request.args.get("season"),
                    request.args.get("division"),
                    player_ids,
                )
            )
    except Exception as error:
        return error_response(error)


@public_api.get("/api/players/<int:player_id>/overview")
def api_player_dashboard_overview(player_id):
    try:
        return jsonify(
            dashboards.get_player_overview(
                player_id,
                league=league_arg(),
                season=season_arg(),
                division=division_arg(),
                team_id=optional_int_arg("team_id"),
                min_races=minimum_races_arg(),
                role=role_arg(),
                match_set=match_set_arg(),
                include_unaccounted=include_unaccounted_arg(),
            )
        )
    except Exception as error:
        return error_response(error)


@public_api.get("/api/players/<int:player_id>/performance")
def api_player_dashboard_performance(player_id):
    try:
        return jsonify(
            dashboards.get_player_performance(
                player_id,
                league=league_arg(),
                season=season_arg(),
                division=division_arg(),
                team_id=optional_int_arg("team_id"),
                role=role_arg(),
                match_set=match_set_arg(),
                include_unaccounted=include_unaccounted_arg(),
            )
        )
    except Exception as error:
        return error_response(error)


@public_api.get("/api/players/<int:player_id>/tracks")
def api_player_dashboard_tracks(player_id):
    try:
        return jsonify(
            dashboards.get_player_tracks(
                player_id,
                league=league_arg(),
                season=season_arg(),
                division=division_arg(),
                team_id=optional_int_arg("team_id"),
                min_races=minimum_races_arg(),
                role=role_arg(),
                match_set=match_set_arg(),
            )
        )
    except Exception as error:
        return error_response(error)


@public_api.get("/api/teams/<int:team_id>/overview")
def api_team_dashboard_overview(team_id):
    try:
        return jsonify(
            dashboards.get_team_overview(
                team_id,
                league=league_arg(),
                season=season_arg(),
                division=division_arg(),
                opponent_team_id=optional_int_arg("opponent_team_id"),
                min_races=minimum_races_arg(),
                match_set=match_set_arg(),
                include_unaccounted=include_unaccounted_arg(),
            )
        )
    except Exception as error:
        return error_response(error)


@public_api.get("/api/teams/<int:team_id>/roster")
def api_team_dashboard_roster(team_id):
    try:
        return jsonify(
            dashboards.get_team_roster(
                team_id,
                league=league_arg(),
                season=season_arg(),
                division=division_arg(),
                opponent_team_id=optional_int_arg("opponent_team_id"),
                min_races=minimum_races_arg(),
                role=role_arg(),
                match_set=match_set_arg(),
                include_unaccounted=include_unaccounted_arg(),
            )
        )
    except Exception as error:
        return error_response(error)


@public_api.get("/api/teams/<int:team_id>/tracks")
def api_team_dashboard_tracks(team_id):
    try:
        return jsonify(
            dashboards.get_team_tracks(
                team_id,
                league=league_arg(),
                season=season_arg(),
                division=division_arg(),
                opponent_team_id=optional_int_arg("opponent_team_id"),
                min_races=minimum_races_arg(),
                match_set=match_set_arg(),
            )
        )
    except Exception as error:
        return error_response(error)


@public_api.get("/api/track-search")
def api_track_search():
    try:
        include_other_leagues = str(request.args.get("include_other_leagues") or "").lower() in {
            "1",
            "true",
            "yes",
        }
        return jsonify(
            stats.search_tracks(
                query=request.args.get("query"),
                league_code=league_arg(),
                include_other_leagues=include_other_leagues,
            )
        )
    except Exception as error:
        return error_response(error)


@public_api.get("/api/seasons")
def api_seasons():
    try:
        return jsonify(stats.list_seasons(league_code=league_arg()))
    except Exception as error:
        logger.exception("Failed to list seasons")
        return error_response(error)


@public_api.get("/api/match-scopes")
def api_match_scopes():
    try:
        return jsonify(stats.list_match_scopes())
    except Exception as error:
        return error_response(error)


@public_api.get("/api/team-scopes")
def api_team_scopes():
    try:
        return jsonify(stats.list_team_scopes())
    except Exception as error:
        return error_response(error)


@public_api.get("/api/divisions")
def api_divisions():
    try:
        return jsonify(stats.list_divisions(season=season_arg(), league_code=league_arg()))
    except Exception as error:
        logger.exception("Failed to list divisions")
        return error_response(error)


@public_api.get("/api/top-team-players")
def api_top_team_players():
    try:
        role = role_arg()
        min_races = minimum_races_arg()
    except (DashboardError, ValueError) as error:
        return error_response(error)
    try:
        return jsonify(
            stats.findtopteamplayers(
                request.args.get("team"),
                min_races,
                division=division_arg(),
                season=season_arg(),
                role=role,
                match_set=match_set_arg(),
                include_unaccounted=include_unaccounted_arg(),
                league=league_arg(),
            )
        )
    except Exception as error:
        logger.exception("Failed to rank team players")
        return error_response(error)


@public_api.get("/api/teams")
def api_teams():
    try:
        return jsonify(
            stats.list_teams(season=season_arg(), division=division_arg(), league_code=league_arg())
        )
    except Exception as error:
        logger.exception("Failed to list teams")
        return error_response(error)


@public_api.get("/api/matches")
def api_matches():
    try:
        return jsonify(
            stats.list_matches(
                league_code=league_arg(),
                season=season_arg(),
                division=division_arg(),
                team=request.args.get("team"),
                match_set=match_set_arg(),
            )
        )
    except Exception as error:
        logger.exception("Failed to list matches")
        return error_response(error)


@public_api.get("/api/standings")
def api_standings():
    try:
        with stats.SessionLocal() as session:
            return jsonify(
                get_division_standings(
                    session,
                    leaderboard_round=request.args.get("round", "regular"),
                    league=league_arg(),
                    season=season_arg(),
                    division=division_arg(),
                )
            )
    except Exception as error:
        logger.exception("Failed to build divisional standings")
        return error_response(error)


@public_api.get("/api/standings/audit")
def api_standings_audit():
    try:
        player_id = optional_int_arg("player_id")
        entry_id = optional_int_arg("team_season_entry_id")
        if not player_id or not entry_id:
            raise ValueError("player_id and team_season_entry_id are required.")
        with stats.SessionLocal() as session:
            return jsonify(
                get_standings_audit(
                    session,
                    leaderboard_round=request.args.get("round", "regular"),
                    league=league_arg(),
                    season=season_arg(),
                    division=division_arg(),
                    player_id=player_id,
                    team_season_entry_id=entry_id,
                )
            )
    except Exception as error:
        logger.exception("Failed to build leaderboard audit")
        return error_response(error)


@public_api.get("/api/playoff-series")
def api_playoff_series():
    try:
        return jsonify(
            stats.list_playoff_series(
                league_code=league_arg(),
                season=season_arg(),
                division=division_arg(),
                team=request.args.get("team"),
            )
        )
    except Exception as error:
        logger.exception("Failed to list playoff series")
        return error_response(error)


@public_api.get("/api/matches/<int:match_id>")
def api_match_detail(match_id):
    try:
        return jsonify(
            stats.get_match_detail(
                match_id,
                league_code=explicit_league_arg(),
                season=season_arg(),
                division=division_arg(),
            )
        )
    except Exception as error:
        logger.exception("Failed to load match %s", match_id)
        return error_response(error)


@public_api.get("/api/top-team-tracks")
def api_top_team_tracks():
    try:
        min_races = minimum_races_arg(default=2)
    except DashboardError as error:
        return error_response(error)
    try:
        return jsonify(
            stats.findtopteamtracks(
                request.args.get("team"),
                min_races=min_races,
                division=division_arg(),
                season=season_arg(),
                match_set=match_set_arg(),
                league=league_arg(),
            )
        )
    except Exception as error:
        logger.exception("Failed to rank team tracks")
        return error_response(error)


@public_api.get("/api/tracks")
def api_tracks():
    try:
        return jsonify(
            stats.list_tracks(
                league_code=league_arg(),
                season=season_arg(),
                division=division_arg(),
                match_set=match_set_arg(),
            )
        )
    except Exception as error:
        logger.exception("Failed to list tracks")
        return error_response(error)


@public_api.get("/api/track-analytics")
def api_track_analytics():
    try:
        with analytics_session(stats.SessionLocal) as session:
            return jsonify(
                get_track_analytics(
                    session,
                    league=league_arg(),
                    season=season_arg(),
                    division=division_arg(),
                    team_id=optional_int_arg("team_id"),
                    min_plays=minimum_races_arg(default=2),
                )
            )
    except Exception as error:
        logger.exception("Failed to build track analytics")
        return error_response(error)


@public_api.get("/api/tracks/<int:track_id>/analytics")
def api_track_dashboard(track_id):
    try:
        with analytics_session(stats.SessionLocal) as session:
            return jsonify(
                get_track_dashboard(
                    session,
                    track_id,
                    league=league_arg(),
                    season=season_arg(),
                    division=division_arg(),
                    team_id=optional_int_arg("team_id"),
                    min_plays=minimum_races_arg(default=2),
                )
            )
    except Exception as error:
        logger.exception("Failed to build track dashboard for %s", track_id)
        return error_response(error)


@public_api.get("/api/top-tracks")
def api_top_tracks():
    track = request.args.get("track")
    if not track:
        return jsonify({"error": "Track name is required"}), 400
    try:
        role = role_arg()
        min_races = minimum_races_arg(default=2)
    except (DashboardError, ValueError) as error:
        return error_response(error)
    try:
        return jsonify(
            stats.findtoptracks(
                track,
                min_races=min_races,
                division=division_arg(),
                season=season_arg(),
                role=role,
                match_set=match_set_arg(),
                league=league_arg(),
            )
        )
    except Exception as error:
        logger.exception("Failed to rank track players")
        return error_response(error)


@public_api.get("/api/top-teams-on-track")
def api_top_teams_on_track():
    track = request.args.get("track")
    if not track:
        return jsonify({"error": "Track name is required"}), 400
    try:
        min_races = minimum_races_arg(default=2)
        return jsonify(
            stats.findtopteamsontrack(
                track,
                min_races=min_races,
                division=division_arg(),
                season=season_arg(),
                match_set=match_set_arg(),
                league=league_arg(),
            )
        )
    except Exception as error:
        logger.exception("Failed to rank teams on track")
        return error_response(error)


@public_api.get("/api/tournaments/<host>")
def tournament_list(host):
    from competition_scope import SUPPORTED_LEAGUES
    from models import Match, Tournament
    from sqlalchemy import select
    from tournament_public import card

    if (
        host not in SUPPORTED_LEAGUES
        or set(request.args) - {"league"}
        or request.args.get("league", host) != host
    ):
        return jsonify(error="Unknown host."), 400
    with stats.SessionLocal() as session:
        events = session.execute(
            select(
                Tournament,
                select(Match.__table__.c.match_id)
                .where(Match.__table__.c.tournament_id == Tournament.tournament_id)
                .exists(),
            )
            .where(Tournament.host == host, Tournament.published_revision.is_not(None))
            .order_by(Tournament.name)
        )
        return jsonify([card(event, active=active) for event, active in events])


@public_api.get("/api/tournaments/<host>/<slug>")
@public_api.get("/api/tournaments/<host>/<slug>/logos/<digest>")
def tournament_overview(host, slug, digest=None):
    from tournament_public import overview, published
    from tournament_setup import registrations

    if set(request.args) - {"league"}:
        return jsonify(error="Use the published event route."), 400
    with stats.SessionLocal() as session:
        event = published(session, host, slug)
        if event is None:
            return jsonify(error="Competition unavailable."), 404
        if digest is None:
            return jsonify(overview(session, event))
        ref = f"/api/admin/tournaments/{host}/assets/{digest}"
        if ref not in [event.logo_ref, *(t.logo_ref for t in registrations(session, event))]:
            return jsonify(error="Unknown logo."), 404
        try:
            media = get_media_storage().read(f"tournament-logos/{host}/{digest}.webp")
        except FileNotFoundError:
            return jsonify(error="Missing logo."), 404
        return send_file(BytesIO(media.content), mimetype="image/webp", max_age=31536000)


@public_api.get("/api/tournaments/<host>/<slug>/stats")
def public_tournament_stats(host, slug):
    from fractions import Fraction

    from tournament_public import analytics, overview, published

    if set(request.args) - {"league", "round", "minimum", "match", "summary"} or any(
        len(request.args.getlist(k)) > 1 for k in request.args
    ):
        return jsonify(error="Choose one event and round."), 400
    try:
        fraction = request.args.get("minimum", "2/3")
        if len(fraction) > 12 or not all(part.isdigit() for part in fraction.split("/")):
            raise ValueError
        minimum = Fraction(fraction)
        if not 0 <= minimum <= 1:
            raise ValueError
        with stats.SessionLocal() as session:
            event = published(session, host, slug)
            if not event:
                return jsonify(error="Event unavailable."), 404
            view = overview(session, event)
            match_id = int(request.args["match"]) if "match" in request.args else None
            if request.args.get("summary", "0") not in ("0", "1"):
                raise ValueError
            return jsonify(
                analytics(
                    session,
                    event,
                    view,
                    request.args.get("round", "total"),
                    minimum,
                    match_id=match_id,
                    summary=request.args.get("summary") == "1",
                )
            )
    except LookupError:
        return jsonify(error="Match unavailable."), 404
    except (ValueError, ZeroDivisionError):
        return jsonify(error="Choose a valid round and minimum participation fraction."), 400


@public_api.get("/api/tournaments/<host>/<slug>/matches/<int:match_id>")
def public_event_result(host, slug, match_id):
    from tournament_public import published

    if set(request.args) - {"league"}:
        return jsonify(error="Choose one competition."), 400
    with stats.SessionLocal() as session:
        event = published(session, host, slug)
        if not event:
            return jsonify(error="Event unavailable."), 404
        try:
            from stats_queries import tournament_detail

            detail = tournament_detail(session, host, slug, match_id)
        except LookupError:
            return jsonify(error="Unknown match."), 404
        for team in detail["teams"]:
            for player in team["players"]:
                player["friend_code"] = ""
        return jsonify(detail)


@public_api.get("/api/tournaments/<host>/<slug>/audit")
def public_tournament_audit(host, slug):
    from standings_audit import audit_entry
    from tournament_public import overview, published, round_games

    allowed = {"league", "round", "player_id", "team_season_entry_id", "_refresh"}
    if set(request.args) - allowed or any(len(request.args.getlist(k)) != 1 for k in request.args):
        return jsonify(error="Select one event and round."), 400
    try:
        pid = optional_int_arg("player_id")
        entry = optional_int_arg("team_season_entry_id")
        if not pid or not entry:
            raise ValueError("Select a player and team entry.")
        with stats.SessionLocal() as session:
            event = published(session, host, slug)
            if not event:
                return jsonify(error="Event unavailable."), 404
            view = overview(session, event)
            stage = request.args.get("round", "total")
            selected = [g["id"] for g in round_games(view, stage)]
            return jsonify(audit_entry(session, event, pid, entry, selected, stage))
    except ValueError as error:
        return jsonify(error=str(error)), 400


def tournament_player_report():
    name = request.args.get("name")
    if not name:
        return jsonify(error="Player name is required"), 400
    try:
        return jsonify(
            stats.tournament_player_report(
                name, role_arg(), league_arg(), include_unaccounted_arg()
            )
        )
    except Exception as error:
        return error_response(error)


# Only these read-only metrics can execute in a published competition.
_EVENT_ANALYTICS = {
    "player-report": tournament_player_report,
    "player": player_stats,
    "player-avg": player_avg,
    "players": api_players,
    "player-directory": api_player_directory,
    "team-scopes": api_team_scopes,
    "top-team-players": api_top_team_players,
    "teams": api_teams,
    "top-team-tracks": api_top_team_tracks,
    "tracks": api_tracks,
    "track-analytics": api_track_analytics,
    "top-tracks": api_top_tracks,
    "top-teams-on-track": api_top_teams_on_track,
}
_EVENT_DETAILS = {
    ("players", "overview"): api_player_dashboard_overview,
    ("players", "performance"): api_player_dashboard_performance,
    ("players", "tracks"): api_player_dashboard_tracks,
    ("teams", "overview"): api_team_dashboard_overview,
    ("teams", "roster"): api_team_dashboard_roster,
    ("teams", "tracks"): api_team_dashboard_tracks,
    ("tracks", "analytics"): api_track_dashboard,
}


@public_api.get("/api/tournaments/<host>/<slug>/analytics/<metric>")
@public_api.get("/api/tournaments/<host>/<slug>/analytics/<entity>/<int:item_id>/<metric>")
def tournament_metrics(host, slug, metric, entity=None, item_id=None):
    from tournament_public import analytics_match_ids, published

    reader = _EVENT_DETAILS.get((entity, metric)) if entity else _EVENT_ANALYTICS.get(metric)
    if not reader:
        return jsonify(error="Unknown analytics page."), 404
    if "match_set" in request.args or len(request.args.getlist("round")) > 1:
        return jsonify(error="Select a single tournament round."), 400
    try:
        with stats.SessionLocal() as session:
            event = published(session, host, slug)
            if event is None:
                return jsonify(error="Competition unavailable."), 404
            stage = request.args.get("round", "total")
            match_ids = analytics_match_ids(session, event, stage)
            with tournament_analytics(session, event, stage, match_ids):
                return reader(item_id) if entity else reader()
    except ValueError as error:
        return error_response(error)
