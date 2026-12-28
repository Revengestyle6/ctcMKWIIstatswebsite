import re

from competition_scope import SUPPORTED_LEAGUES, require_league_scope, validate_league_match
from dashboard_stats import DashboardError
from flask import jsonify, request

# Keep these imports available for existing tools; workflow code imports match_review.
from match_review import (
    duplicate_commit_response as duplicate_commit_response,
)
from match_review import (
    mkc_profiles_from_entries as mkc_profiles_from_entries,
)
from match_review import (
    unapproved_entries as unapproved_entries,
)
from match_sets import normalize_match_set
from player_role_analytics import normalize_role
from stats_db import AmbiguousPlayerError


class InvalidCompetitionScope(ValueError):
    pass


def check_competition_scope():
    try:
        event_path = "/tournaments/" in (
            request.url_rule.rule if request.url_rule else ""
        ) and "slug" in (request.view_args or {})
        if event_path:
            if not request.view_args["slug"].isascii() or not re.fullmatch(
                "[a-z0-9]+(?:-[a-z0-9]+)*", request.view_args["slug"]
            ):
                raise ValueError("Choose an event slug.")
            if request.method in {"POST", "PUT", "PATCH"} and "/construction" not in request.path:
                request_data = request.get_json(silent=True)
                if (
                    isinstance(request_data, dict)
                    and {
                        "league",
                        "season",
                        "division",
                        "tournament",
                        "tournament_id",
                        "tournament_slug",
                    }
                    & request_data.keys()
                ):
                    raise ValueError(
                        "Select competition ownership through the explicit event route."
                    )
            if (
                request.args.get("league", request.view_args["host"]) != request.view_args["host"]
                or {"season", "division"} & request.args.keys()
            ):
                raise ValueError("Tournament host and route must agree.")
        require_league_scope(request.args)
        if len(request.args.getlist("league")) > 1:
            raise ValueError("Select a single league.")
        if (
            "league" in request.args
            and request.args["league"].strip().lower() not in SUPPORTED_LEAGUES
        ):
            raise ValueError("League must be CTC or GSC.")
    except ValueError as error:
        return error_response(error)


def season_arg():
    return request.args.get("season")


def division_arg():
    return request.args.get("division")


def explicit_league_arg():
    return league_arg() if "league" in request.args else None


def league_arg():
    if request.endpoint and request.endpoint.endswith(".tournament_metrics"):
        return request.view_args["host"]
    return str(request.args.get("league") or "ctc").strip().lower()


def match_set_arg():
    if request.endpoint and request.endpoint.endswith(".tournament_metrics"):
        return "all"
    return normalize_match_set(request.args.get("match_set"))


def role_arg():
    return normalize_role(request.args.get("role"))


def error_response(error):
    if isinstance(error, DashboardError):
        return jsonify({"error": str(error)}), error.status_code
    if isinstance(error, AmbiguousPlayerError):
        return jsonify(
            {
                "error": "Ambiguous player alias",
                "query": error.query,
                "season": error.season_code,
                "division": error.division_code,
                "candidates": error.candidates,
            }
        ), 400
    return jsonify({"error": str(error)}), 400


def optional_int_arg(name):
    value = request.args.get(name)
    if value is None or value.strip() == "":
        return None
    try:
        return int(value)
    except ValueError as error:
        raise DashboardError(f"{name} must be an integer.") from error


def minimum_races_arg(default=12):
    value = optional_int_arg("min_races")
    value = default if value is None else value
    if value < 1 or value > 500:
        raise DashboardError("min_races must be between 1 and 500.")
    return value


def competition_host(payload):
    require_league_scope(payload)
    host = request.args.get("league")
    if "league" in payload and str(payload["league"]).strip().lower() not in SUPPORTED_LEAGUES:
        raise ValueError("League must be CTC or GSC.")
    if host and "league" in payload and str(payload["league"]).strip().lower() != league_arg():
        raise ValueError("Match league does not match the selected league.")
    return host or payload.get("league")


def check_match_scope(payload, match_data):
    validate_league_match(match_data, expected_league=competition_host(payload))


def match_request_payload():
    payload = request.get_json(silent=True)
    match_data = (
        payload.get("match")
        if isinstance(payload, dict) and isinstance(payload.get("match"), dict)
        else payload
    )
    if not isinstance(match_data, dict):
        return None, set(), payload
    try:
        check_match_scope(payload, match_data)
    except ValueError as error:
        raise InvalidCompetitionScope(str(error)) from error
    approved_keys = (
        set(payload.get("approved_new_entries") or []) if isinstance(payload, dict) else set()
    )
    return match_data, approved_keys, payload


def player_identity_links_from_payload(payload):
    if not isinstance(payload, dict):
        return {}
    links = payload.get("player_identity_links") or {}
    if not isinstance(links, dict):
        raise ValueError("Player identity links must be an object keyed by friend code.")
    return links


def team_identity_resolutions_from_payload(payload):
    if not isinstance(payload, dict):
        return {}
    resolutions = payload.get("team_identity_resolutions") or {}
    if not isinstance(resolutions, dict):
        raise ValueError("Team identity resolutions must be an object keyed by review entry.")
    return resolutions


def include_unaccounted_arg():
    value = str(request.args.get("include_unaccounted") or "false").lower()
    if value not in {"true", "false", "1", "0"}:
        raise DashboardError("include_unaccounted must be true or false.")
    return value in {"true", "1"}
