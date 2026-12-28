import json
import logging
import uuid
from datetime import datetime, timezone

import alias_management
import competition_setup
import database_health as database_health_service
import match_management
import mkc_name_sync
import roster_management
import stats_db as stats
import team_competition
import team_identity_management
import team_logo_management
from acceptance_service import accept_match
from admin_auth import record_audit, require_admin
from archive_storage import accepted_object_key, get_archive_storage
from competition_scope import load_league_match
from database_health_reviews import set_issue_review
from extensions import cache
from flask import Blueprint, g, jsonify, request
from import_json_to_db import detect_new_entries, import_preview_match
from match_editor_catalog import roster_players
from match_review import mkc_profiles_from_entries, unapproved_entries
from match_upload import (
    prepare_upload_document,
    serialize_addition_log,
    validate_committable_match,
)
from models import DatabaseAdditionLog, Match, Season, SourceFile
from sqlalchemy import func, select

from routes.common import (
    competition_host,
    error_response,
    explicit_league_arg,
    match_request_payload,
    player_identity_links_from_payload,
    team_identity_resolutions_from_payload,
)

logger = logging.getLogger(__name__)
admin_api = Blueprint("admin_api", __name__)


def _alias_error(error):
    if isinstance(error, LookupError):
        return jsonify({"error": str(error)}), 404
    if isinstance(error, ValueError):
        return jsonify({"error": str(error)}), 400
    logger.exception("Alias management failed")
    return jsonify({"error": "Alias management failed."}), 500


def _team_logo_error(error):
    if isinstance(error, LookupError):
        return jsonify({"error": str(error)}), 404
    if isinstance(error, ValueError):
        return jsonify({"error": str(error)}), 400
    logger.exception("Team logo management failed")
    return jsonify({"error": "Team logo management failed."}), 500


def _team_identity_error(error):
    if isinstance(error, LookupError):
        return jsonify({"error": str(error)}), 404
    if isinstance(error, ValueError):
        return jsonify({"error": str(error)}), 400
    logger.exception("Team identity management failed")
    return jsonify({"error": "Team identity management failed."}), 500


def _competition_setup_error(error):
    if isinstance(error, LookupError):
        return jsonify({"error": str(error)}), 404
    if isinstance(error, ValueError):
        return jsonify({"error": str(error)}), 400
    logger.exception("Competition setup failed")
    return jsonify({"error": "Competition setup failed."}), 500


@admin_api.get("/api/admin/competition-setup")
@require_admin
def api_competition_setup_catalog():
    try:
        with stats.SessionLocal() as session:
            return jsonify(competition_setup.get_catalog(session, request.args.get("league", "")))
    except Exception as error:
        return _competition_setup_error(error)


@admin_api.get("/api/admin/competition-setup/team-season-entries/<int:entry_id>/roster")
@require_admin
def api_team_roster(entry_id):
    try:
        with stats.SessionLocal() as session:
            roster_management.roster_target(session, entry_id, request.args.to_dict())
            return jsonify(players=roster_players(session, entry_id, include_inactive=True))
    except Exception as error:
        return _competition_setup_error(error)


@admin_api.post("/api/admin/competition-setup/team-season-entries/<int:entry_id>/roster/preview")
@require_admin
def api_preview_roster(entry_id):
    try:
        payload = request.get_json(silent=True) or {}
        competition_host(payload)
        with stats.SessionLocal() as session:
            team = roster_management.roster_target(session, entry_id, payload)
            return jsonify(
                rows=roster_management.preview_roster(session, team, payload.get("codes"))
            )
    except Exception as error:
        return _competition_setup_error(error)


@admin_api.post("/api/admin/competition-setup/team-season-entries/<int:entry_id>/roster")
@require_admin
def api_change_roster(entry_id):
    try:
        payload = request.get_json(silent=True) or {}
        competition_host(payload)
        with stats.SessionLocal.begin() as session:
            team = roster_management.roster_target(session, entry_id, payload, lock=True)
            result = roster_management.change_roster(session, team, payload)
            if result["changed"]:
                record_audit(
                    session,
                    g.admin_actor,
                    "roster.updated",
                    target_type="team_season_entry",
                    target_id=entry_id,
                    details={
                        "action": payload["action"],
                        "player_ids": result["changed"],
                        "season_id": team.season_id,
                        "division_id": team.division_id,
                        "team_id": team.team_id,
                    },
                )
        cache.clear()
        return jsonify(result)
    except Exception as error:
        return _competition_setup_error(error)


@admin_api.post("/api/admin/aliases/players")
@require_admin
def api_register_player():
    try:
        with stats.SessionLocal.begin() as session:
            player = roster_management.register_player(session, request.get_json(silent=True) or {})
            record_audit(
                session,
                g.admin_actor,
                "player.created",
                target_type="player",
                target_id=player["id"],
                details={"canonical_name": player["name"]},
            )
        cache.clear()
        return jsonify(player), 201
    except Exception as error:
        return _competition_setup_error(error)


@admin_api.post("/api/admin/competition-setup/seasons")
@require_admin
def api_competition_setup_season_create():
    try:
        payload = request.get_json(silent=True) or {}
        competition_host(payload)
        with stats.SessionLocal.begin() as session:
            season = competition_setup.create_season(session, payload)
            record_audit(
                session,
                g.admin_actor,
                "season.created",
                target_type="season",
                target_id=season.season_id,
                details={
                    "league": season.league_code,
                    "code": season.season_code,
                    "name": season.name,
                    "status": season.status,
                },
            )
            created_id = season.season_id
        cache.clear()
        with stats.SessionLocal() as session:
            catalog = competition_setup.get_catalog(session, payload.get("league"))
        return jsonify({"created_id": created_id, "catalog": catalog}), 201
    except Exception as error:
        return _competition_setup_error(error)


@admin_api.patch("/api/admin/competition-setup/seasons/<int:season_id>")
@require_admin
def api_competition_setup_season_update(season_id):
    try:
        payload = request.get_json(silent=True) or {}
        competition_host(payload)
        with stats.SessionLocal.begin() as session:
            season, previous = competition_setup.update_season(session, season_id, payload)
            current = {
                "code": season.season_code,
                "number": season.season_number,
                "name": season.name,
                "status": season.status,
                "starts_on": season.starts_on.isoformat() if season.starts_on else None,
                "ends_on": season.ends_on.isoformat() if season.ends_on else None,
            }
            record_audit(
                session,
                g.admin_actor,
                "season.updated",
                target_type="season",
                target_id=season_id,
                details={"previous": previous, "current": current},
            )
            league = season.league_code
        cache.clear()
        with stats.SessionLocal() as session:
            catalog = competition_setup.get_catalog(session, league)
        return jsonify({"updated_id": season_id, "catalog": catalog})
    except Exception as error:
        return _competition_setup_error(error)


@admin_api.post("/api/admin/competition-setup/divisions")
@require_admin
def api_competition_setup_division_create():
    try:
        payload = request.get_json(silent=True) or {}
        competition_host(payload)
        with stats.SessionLocal.begin() as session:
            division = competition_setup.create_division(session, payload)
            season = session.get(Season, division.season_id)
            record_audit(
                session,
                g.admin_actor,
                "division.created",
                target_type="division",
                target_id=division.division_id,
                details={
                    "season_id": division.season_id,
                    "code": division.division_code,
                    "name": division.division_name,
                },
            )
            created_id = division.division_id
            league = season.league_code
        cache.clear()
        with stats.SessionLocal() as session:
            catalog = competition_setup.get_catalog(session, league)
        return jsonify({"created_id": created_id, "catalog": catalog}), 201
    except Exception as error:
        return _competition_setup_error(error)


@admin_api.patch("/api/admin/competition-setup/divisions/<int:division_id>")
@require_admin
def api_competition_setup_division_update(division_id):
    try:
        payload = request.get_json(silent=True) or {}
        competition_host(payload)
        with stats.SessionLocal.begin() as session:
            division, previous = competition_setup.update_division(session, division_id, payload)
            season = session.get(Season, division.season_id)
            current = {
                "id": division.division_id,
                "code": division.division_code,
                "name": division.division_name,
            }
            record_audit(
                session,
                g.admin_actor,
                "division.updated",
                target_type="division",
                target_id=division_id,
                details={"previous": previous, "current": current},
            )
            league = season.league_code
        cache.clear()
        with stats.SessionLocal() as session:
            catalog = competition_setup.get_catalog(session, league)
        return jsonify({"updated_id": division_id, "catalog": catalog})
    except Exception as error:
        return _competition_setup_error(error)


@admin_api.post("/api/admin/competition-setup/teams")
@require_admin
def api_competition_setup_team_create():
    try:
        payload = request.get_json(silent=True) or {}
        competition_host(payload)
        with stats.SessionLocal.begin() as session:
            team = competition_setup.create_team(session, payload)
            record_audit(
                session,
                g.admin_actor,
                "team.created",
                target_type="team",
                target_id=team.team_id,
                details={
                    "canonical_name": team.canonical_name,
                    "canonical_tag": team.canonical_tag,
                    "league": payload.get("league"),
                },
            )
            created_id = team.team_id
        cache.clear()
        with stats.SessionLocal() as session:
            catalog = competition_setup.get_catalog(session, payload.get("league"))
        return jsonify({"created_id": created_id, "catalog": catalog}), 201
    except Exception as error:
        return _competition_setup_error(error)


@admin_api.post("/api/admin/competition-setup/team-season-entries")
@require_admin
def api_competition_setup_team_entry_create():
    try:
        payload = request.get_json(silent=True) or {}
        competition_host(payload)
        with stats.SessionLocal.begin() as session:
            entry, team, season, division = competition_setup.create_team_season_entry(
                session, payload
            )
            record_audit(
                session,
                g.admin_actor,
                "team_season_entry.created",
                target_type="team_season_entry",
                target_id=entry.team_season_entry_id,
                details={
                    "team_id": team.team_id,
                    "season_id": season.season_id,
                    "division_id": division.division_id,
                    "display_name": entry.display_name,
                    "clan_tag": entry.clan_tag,
                },
            )
            created_id = entry.team_season_entry_id
            league = season.league_code
        cache.clear()
        with stats.SessionLocal() as session:
            catalog = competition_setup.get_catalog(session, league)
        return jsonify({"created_id": created_id, "catalog": catalog}), 201
    except Exception as error:
        return _competition_setup_error(error)


@admin_api.post("/api/admin/competition-setup/team-season-entries/with-logo")
@require_admin
def api_competition_setup_team_entry_with_logo_create():
    try:
        competition_host(request.form)
        payload = {
            "team_id": request.form.get("team_id"),
            "season_id": request.form.get("season_id"),
            "division_id": request.form.get("division_id"),
            "conference_id": request.form.get("conference_id"),
            "display_name": request.form.get("display_name"),
            "clan_tag": request.form.get("clan_tag"),
            "hex_color": request.form.get("hex_color"),
        }
        logo_mode = str(request.form.get("logo_mode") or "none").strip().casefold()
        logo_scope = str(request.form.get("logo_scope") or "season").strip().casefold()
        if logo_mode not in {"none", "existing", "upload"}:
            raise ValueError("Initial logo choice is invalid.")
        if logo_scope not in {"season", "career"}:
            raise ValueError("Logo scope must be this season or default/career.")

        with stats.SessionLocal.begin() as session:
            entry, team, season, division = competition_setup.create_team_season_entry(
                session, payload
            )
            record_audit(
                session,
                g.admin_actor,
                "team_season_entry.created",
                target_type="team_season_entry",
                target_id=entry.team_season_entry_id,
                details={
                    "team_id": team.team_id,
                    "season_id": season.season_id,
                    "division_id": division.division_id,
                    "conference_id": entry.conference_id,
                    "display_name": entry.display_name,
                    "clan_tag": entry.clan_tag,
                },
            )

            logo = None
            target_entry_id = entry.team_season_entry_id if logo_scope == "season" else None
            if logo_mode == "existing":
                try:
                    source_logo_id = int(str(request.form.get("existing_logo_id") or ""))
                except ValueError as error:
                    raise ValueError("Choose an existing logo.") from error
                _, logo = team_logo_management.reuse_team_logo(
                    session,
                    team.team_id,
                    source_logo_id,
                    team_season_entry_id=target_entry_id,
                    alt_text=request.form.get("alt_text", ""),
                )
            elif logo_mode == "upload":
                image = request.files.get("image")
                if image is None:
                    raise ValueError("Choose an image to upload.")
                _, logo = team_logo_management.create_team_logo(
                    session,
                    team.team_id,
                    image.read(team_logo_management.MAX_UPLOAD_BYTES + 1),
                    team_season_entry_id=target_entry_id,
                    alt_text=request.form.get("alt_text", ""),
                )

            if logo is not None:
                record_audit(
                    session,
                    g.admin_actor,
                    "team_logo.created" if logo_mode == "upload" else "team_logo.reused",
                    target_type="team_logo",
                    target_id=logo.team_logo_id,
                    details={
                        "team_id": team.team_id,
                        "season_id": logo.season_id,
                        "team_season_entry_id": logo.team_season_entry_id,
                        "asset_path": logo.asset_path,
                        "source_logo_id": (
                            request.form.get("existing_logo_id")
                            if logo_mode == "existing"
                            else None
                        ),
                    },
                )

            created_id = entry.team_season_entry_id
            league = season.league_code
        cache.clear()
        with stats.SessionLocal() as session:
            catalog = competition_setup.get_catalog(session, league)
        return jsonify({"created_id": created_id, "catalog": catalog}), 201
    except Exception as error:
        return _competition_setup_error(error)


@admin_api.patch("/api/admin/team-season-entries/<int:entry_id>/status")
@require_admin
def api_team_competition_status_update(entry_id):
    try:
        with stats.SessionLocal.begin() as session:
            result, previous = team_competition.update_team_competition_status(
                session, entry_id, request.get_json(silent=True) or {}
            )
            record_audit(
                session,
                g.admin_actor,
                "team_season_entry.competition_status_updated",
                target_type="team_season_entry",
                target_id=entry_id,
                details={"previous": previous, "current": result},
            )
        cache.clear()
        return jsonify(result)
    except LookupError as error:
        return jsonify({"error": str(error)}), 404
    except ValueError as error:
        return jsonify({"error": str(error)}), 400


@admin_api.get("/api/admin/aliases/<entity_type>")
@require_admin
def api_alias_entities(entity_type):
    try:
        limit = min(max(request.args.get("limit", type=int) or 200, 1), 500)
        with stats.SessionLocal() as session:
            return jsonify(
                alias_management.list_entities(
                    session,
                    entity_type,
                    query=request.args.get("query", ""),
                    limit=limit,
                    league_code=request.args.get("league"),
                )
            )
    except Exception as error:
        return _alias_error(error)


@admin_api.get("/api/admin/aliases/<entity_type>/<int:entity_id>")
@require_admin
def api_alias_detail(entity_type, entity_id):
    try:
        with stats.SessionLocal() as session:
            return jsonify(alias_management.get_entity(session, entity_type, entity_id))
    except Exception as error:
        return _alias_error(error)


@admin_api.post("/api/admin/aliases/<entity_type>/<int:entity_id>")
@require_admin
def api_alias_add(entity_type, entity_id):
    try:
        with stats.SessionLocal.begin() as session:
            detail, alias = alias_management.add_alias(
                session, entity_type, entity_id, request.get_json(silent=True) or {}
            )
            record_audit(
                session,
                g.admin_actor,
                "alias.created",
                target_type=f"{entity_type[:-1]}_alias",
                target_id=alias.player_alias_id
                if entity_type == "players"
                else alias.team_alias_id
                if entity_type == "teams"
                else alias.track_alias_id,
                details={
                    "entity_id": entity_id,
                    "alias_type": getattr(alias, "alias_type", "alias"),
                    "value": alias.alias_value,
                },
            )
        cache.clear()
        return jsonify(detail), 201
    except Exception as error:
        return _alias_error(error)


@admin_api.patch("/api/admin/aliases/players/<int:player_id>/canonical-name")
@require_admin
def api_player_canonical_name_update(player_id):
    try:
        with stats.SessionLocal.begin() as session:
            detail, previous_name = alias_management.update_player_canonical_name(
                session, player_id, request.get_json(silent=True) or {}
            )
            record_audit(
                session,
                g.admin_actor,
                "player.canonical_name_updated",
                target_type="player",
                target_id=player_id,
                details={
                    "previous_name": previous_name,
                    "canonical_name": detail["canonical_name"],
                },
            )
        cache.clear()
        return jsonify(detail)
    except Exception as error:
        return _alias_error(error)


@admin_api.patch("/api/admin/aliases/players/<int:player_id>/canonical-name-override")
@require_admin
def api_player_canonical_name_override_update(player_id):
    try:
        with stats.SessionLocal.begin() as session:
            detail, previous = alias_management.update_player_canonical_override(
                session, player_id, request.get_json(silent=True) or {}
            )
            record_audit(
                session,
                g.admin_actor,
                "player.canonical_name_override_updated",
                target_type="player",
                target_id=player_id,
                details={
                    "previous": previous,
                    "enabled": detail["canonical_name_override"],
                    "canonical_name": detail["canonical_name"],
                },
            )
        cache.clear()
        return jsonify(detail)
    except Exception as error:
        return _alias_error(error)


@admin_api.post("/api/admin/aliases/players/<int:player_id>/friend-codes")
@require_admin
def api_player_friend_code_add(player_id):
    try:
        with stats.SessionLocal.begin() as session:
            detail, friend_code = alias_management.add_player_friend_code(
                session, player_id, request.get_json(silent=True) or {}
            )
            record_audit(
                session,
                g.admin_actor,
                "player.friend_code_added",
                target_type="player_friend_code",
                target_id=friend_code.player_friend_code_id,
                details={"player_id": player_id, "friend_code": friend_code.friend_code},
            )
        cache.clear()
        return jsonify(detail), 201
    except Exception as error:
        return _alias_error(error)


@admin_api.delete("/api/admin/aliases/players/<int:player_id>/friend-codes/<int:friend_code_id>")
@require_admin
def api_player_friend_code_delete(player_id, friend_code_id):
    try:
        with stats.SessionLocal.begin() as session:
            detail, deleted = alias_management.delete_player_friend_code(
                session, player_id, friend_code_id
            )
            record_audit(
                session,
                g.admin_actor,
                "player.friend_code_deleted",
                target_type="player_friend_code",
                target_id=friend_code_id,
                details={"player_id": player_id, **deleted},
            )
        cache.clear()
        return jsonify(detail)
    except Exception as error:
        return _alias_error(error)


@admin_api.get("/api/admin/aliases/players/<int:player_id>/merge-comparison")
@require_admin
def api_player_merge_comparison(player_id):
    try:
        target_player_id = int(request.args.get("target_player_id", ""))
        with stats.SessionLocal() as session:
            comparison = alias_management.player_merge_comparison(
                session, player_id, target_player_id
            )
        return jsonify(comparison)
    except Exception as error:
        return _alias_error(error)


@admin_api.post("/api/admin/aliases/players/<int:player_id>/merge")
@require_admin
def api_player_merge(player_id):
    try:
        with stats.SessionLocal.begin() as session:
            result = alias_management.merge_player(
                session, player_id, request.get_json(silent=True) or {}
            )
            record_audit(
                session,
                g.admin_actor,
                "player.merged",
                target_type="player",
                target_id=result["target"]["id"],
                details={
                    "source_player": result["merged"],
                    "target_player_id": result["target"]["id"],
                    "friend_codes_moved": result["friend_codes_moved"],
                    "aliases_moved": result["aliases_moved"],
                    "aliases_consolidated": result["aliases_consolidated"],
                    "season_entries_moved": result["season_entries_moved"],
                    "season_entries_consolidated": result["season_entries_consolidated"],
                    "match_players_updated": result["match_players_updated"],
                    "race_results_updated": result["race_results_updated"],
                },
            )
        cache.clear()
        return jsonify(result)
    except Exception as error:
        return _alias_error(error)


@admin_api.post("/api/admin/mkc-refresh-previews")
@require_admin
def api_mkc_refresh_preview_create():
    try:
        payload = request.get_json(silent=True) or {}
        player_id = payload.get("player_id")
        if player_id is not None:
            player_id = int(player_id)
        with stats.SessionLocal.begin() as session:
            preview = mkc_name_sync.create_refresh_preview(session, g.admin_actor, player_id)
            record_audit(
                session,
                g.admin_actor,
                "mkc.refresh_preview_created",
                target_type="mkc_refresh_preview",
                target_id=preview["preview_id"],
                details={
                    "scope": preview["scope"],
                    "player_id": player_id,
                    "summary": preview["summary"],
                },
            )
        return jsonify(preview), 201
    except Exception as error:
        return _alias_error(error)


@admin_api.post("/api/admin/mkc-refresh-previews/<preview_id>/apply")
@require_admin
def api_mkc_refresh_preview_apply(preview_id):
    try:
        payload = request.get_json(silent=True) or {}
        with stats.SessionLocal.begin() as session:
            preview = mkc_name_sync.apply_refresh_preview(
                session,
                preview_id,
                g.admin_actor,
                payload.get("canonical_name_selections"),
            )
            record_audit(
                session,
                g.admin_actor,
                "mkc.refresh_applied",
                target_type="mkc_refresh_preview",
                target_id=preview_id,
                details={"summary": preview["summary"], "applied": preview["applied"]},
            )
        cache.clear()
        return jsonify(preview)
    except Exception as error:
        return _alias_error(error)


@admin_api.post("/api/admin/mkc-refresh-previews/<preview_id>/reject")
@require_admin
def api_mkc_refresh_preview_reject(preview_id):
    try:
        with stats.SessionLocal.begin() as session:
            preview = mkc_name_sync.reject_refresh_preview(session, preview_id)
            record_audit(
                session,
                g.admin_actor,
                "mkc.refresh_rejected",
                target_type="mkc_refresh_preview",
                target_id=preview_id,
                details={"summary": preview["summary"]},
            )
        return jsonify(preview)
    except Exception as error:
        return _alias_error(error)


@admin_api.patch("/api/admin/aliases/tracks/<int:track_id>/canonical-name")
@require_admin
def api_track_canonical_name_update(track_id):
    try:
        with stats.SessionLocal.begin() as session:
            detail, result = alias_management.update_track_canonical_name(
                session, track_id, request.get_json(silent=True) or {}
            )
            record_audit(
                session,
                g.admin_actor,
                "track.canonical_name_updated",
                target_type="track",
                target_id=track_id,
                details={
                    **result,
                    "canonical_name": detail["canonical_name"],
                },
            )
        cache.clear()
        return jsonify({"track": detail, **result})
    except Exception as error:
        return _alias_error(error)


@admin_api.post("/api/admin/aliases/tracks/<int:track_id>/merge")
@require_admin
def api_track_merge(track_id):
    try:
        with stats.SessionLocal.begin() as session:
            result = alias_management.merge_track(
                session, track_id, request.get_json(silent=True) or {}
            )
            record_audit(
                session,
                g.admin_actor,
                "track.merged",
                target_type="track",
                target_id=track_id,
                details={
                    "source": result["merged"],
                    "target_track_id": result["target"]["id"],
                    "target_canonical_name": result["target"]["canonical_name"],
                    "races_updated": result["races_updated"],
                    "aliases_moved": result["aliases_moved"],
                },
            )
        cache.clear()
        return jsonify(result)
    except Exception as error:
        return _alias_error(error)


@admin_api.delete("/api/admin/aliases/<entity_type>/<int:entity_id>/<int:alias_id>")
@require_admin
def api_alias_delete(entity_type, entity_id, alias_id):
    try:
        with stats.SessionLocal.begin() as session:
            detail, deleted = alias_management.delete_alias(
                session, entity_type, entity_id, alias_id
            )
            record_audit(
                session,
                g.admin_actor,
                "alias.deleted",
                target_type=f"{entity_type[:-1]}_alias",
                target_id=alias_id,
                details={"entity_id": entity_id, **deleted},
            )
        cache.clear()
        return jsonify(detail)
    except Exception as error:
        return _alias_error(error)


@admin_api.get("/api/admin/teams/<int:team_id>/identity")
@require_admin
def api_team_identity(team_id):
    try:
        with stats.SessionLocal() as session:
            return jsonify(team_identity_management.get_team_identity(session, team_id))
    except Exception as error:
        return _team_identity_error(error)


@admin_api.patch("/api/admin/teams/<int:team_id>/identity")
@require_admin
def api_team_identity_update(team_id):
    try:
        with stats.SessionLocal.begin() as session:
            detail, previous = team_identity_management.update_canonical_identity(
                session, team_id, request.get_json(silent=True) or {}
            )
            record_audit(
                session,
                g.admin_actor,
                "team.identity_updated",
                target_type="team",
                target_id=team_id,
                details={"previous": previous, "current": detail["team"]},
            )
        cache.clear()
        return jsonify(detail)
    except Exception as error:
        return _team_identity_error(error)


@admin_api.patch("/api/admin/teams/<int:team_id>/canonical-league-preference")
@require_admin
def api_team_canonical_league_preference_update(team_id):
    try:
        with stats.SessionLocal.begin() as session:
            detail, previous = team_identity_management.update_canonical_preference(
                session, team_id, request.get_json(silent=True) or {}
            )
            record_audit(
                session,
                g.admin_actor,
                "team.canonical_league_preference_updated",
                target_type="team",
                target_id=team_id,
                details={"previous": previous, "current": detail["team"]},
            )
        cache.clear()
        return jsonify(detail)
    except Exception as error:
        return _team_identity_error(error)


@admin_api.patch("/api/admin/teams/<int:team_id>/canonical-identity-override")
@require_admin
def api_team_canonical_identity_override_update(team_id):
    try:
        with stats.SessionLocal.begin() as session:
            detail, previous = team_identity_management.update_canonical_override(
                session, team_id, request.get_json(silent=True) or {}
            )
            record_audit(
                session,
                g.admin_actor,
                "team.canonical_identity_override_updated",
                target_type="team",
                target_id=team_id,
                details={"previous": previous, "current": detail["team"]},
            )
        cache.clear()
        return jsonify(detail)
    except Exception as error:
        return _team_identity_error(error)


@admin_api.get("/api/admin/aliases/teams/<int:team_id>/merge-comparison")
@require_admin
def api_team_merge_comparison(team_id):
    try:
        target_team_id = int(request.args.get("target_team_id", ""))
        with stats.SessionLocal() as session:
            comparison = team_identity_management.team_merge_comparison(
                session, team_id, target_team_id
            )
        return jsonify(comparison)
    except Exception as error:
        return _team_identity_error(error)


@admin_api.post("/api/admin/aliases/teams/<int:team_id>/merge")
@require_admin
def api_team_merge(team_id):
    try:
        with stats.SessionLocal.begin() as session:
            result = team_identity_management.merge_team(
                session, team_id, request.get_json(silent=True) or {}
            )
            record_audit(
                session,
                g.admin_actor,
                "team.merged",
                target_type="team",
                target_id=result["target"]["team"]["id"],
                details={
                    "source_team": result["merged"],
                    "target_team_id": result["target"]["team"]["id"],
                    "aliases_moved": result["aliases_moved"],
                    "aliases_consolidated": result["aliases_consolidated"],
                    "league_identities_moved": result["league_identities_moved"],
                    "season_entries_moved": result["season_entries_moved"],
                    "season_entries_consolidated": result["season_entries_consolidated"],
                    "match_appearances_updated": result["match_appearances_updated"],
                    "player_memberships_moved": result["player_memberships_moved"],
                    "player_memberships_consolidated": result["player_memberships_consolidated"],
                    "logos_moved": result["logos_moved"],
                    "playoff_participants_updated": result["playoff_participants_updated"],
                },
            )
        cache.clear()
        return jsonify(result)
    except Exception as error:
        return _team_identity_error(error)


@admin_api.post("/api/admin/teams/<int:team_id>/league-identities")
@require_admin
def api_team_league_identity_add(team_id):
    try:
        with stats.SessionLocal.begin() as session:
            detail, identity = team_identity_management.add_league_identity(
                session, team_id, request.get_json(silent=True) or {}
            )
            record_audit(
                session,
                g.admin_actor,
                "team.league_identity_created",
                target_type="team_league_identity",
                target_id=identity.team_league_identity_id,
                details={
                    "team_id": team_id,
                    "league": identity.league_code,
                    "tag": identity.tag,
                },
            )
        cache.clear()
        return jsonify(detail), 201
    except Exception as error:
        return _team_identity_error(error)


@admin_api.delete("/api/admin/teams/<int:team_id>/league-identities/<int:team_league_identity_id>")
@require_admin
def api_team_league_identity_delete(team_id, team_league_identity_id):
    try:
        with stats.SessionLocal.begin() as session:
            detail, deleted = team_identity_management.delete_league_identity(
                session, team_id, team_league_identity_id
            )
            record_audit(
                session,
                g.admin_actor,
                "team.league_identity_deleted",
                target_type="team_league_identity",
                target_id=team_league_identity_id,
                details={"team_id": team_id, **deleted},
            )
        cache.clear()
        return jsonify(detail)
    except Exception as error:
        return _team_identity_error(error)


@admin_api.patch("/api/admin/teams/<int:team_id>/season-entries/<int:team_season_entry_id>")
@require_admin
def api_team_season_identity_update(team_id, team_season_entry_id):
    try:
        with stats.SessionLocal.begin() as session:
            detail, previous = team_identity_management.update_season_identity(
                session,
                team_id,
                team_season_entry_id,
                request.get_json(silent=True) or {},
            )
            updated = next(
                entry for entry in detail["season_entries"] if entry["id"] == team_season_entry_id
            )
            record_audit(
                session,
                g.admin_actor,
                "team.season_identity_updated",
                target_type="team_season_entry",
                target_id=team_season_entry_id,
                details={"team_id": team_id, "previous": previous, "current": updated},
            )
        cache.clear()
        return jsonify(detail)
    except Exception as error:
        return _team_identity_error(error)


@admin_api.delete("/api/admin/teams/<int:team_id>/season-entries/<int:team_season_entry_id>")
@require_admin
def api_team_season_identity_delete(team_id, team_season_entry_id):
    try:
        with stats.SessionLocal.begin() as session:
            entry = session.get(team_identity_management.TeamSeasonEntry, team_season_entry_id)
            if entry is None or entry.team_id != team_id:
                raise LookupError("Team season entry not found.")
            season = session.get(Season, entry.season_id)
            league = season.league_code
            detail, deleted = team_identity_management.delete_season_identity(
                session, team_id, team_season_entry_id
            )
            record_audit(
                session,
                g.admin_actor,
                "team_season_entry.deleted",
                target_type="team_season_entry",
                target_id=team_season_entry_id,
                details=deleted,
            )
        cache.clear()
        with stats.SessionLocal() as session:
            catalog = competition_setup.get_catalog(session, league)
        return jsonify({"detail": detail, "catalog": catalog})
    except Exception as error:
        return _team_identity_error(error)


@admin_api.get("/api/admin/teams/<int:team_id>/logos")
@require_admin
def api_team_logos(team_id):
    try:
        with stats.SessionLocal() as session:
            return jsonify(team_logo_management.get_team_logo_detail(session, team_id))
    except Exception as error:
        return _team_logo_error(error)


@admin_api.post("/api/admin/teams/<int:team_id>/logos")
@require_admin
def api_team_logo_upload(team_id):
    try:
        image = request.files.get("image")
        if image is None:
            raise ValueError("Choose an image to upload.")
        raw_season_id = str(request.form.get("season_id") or "").strip()
        raw_entry_id = str(request.form.get("team_season_entry_id") or "").strip()
        try:
            season_id = int(raw_season_id) if raw_season_id else None
            team_season_entry_id = int(raw_entry_id) if raw_entry_id else None
        except ValueError as error:
            raise ValueError("The selected logo scope is invalid.") from error
        with stats.SessionLocal.begin() as session:
            detail, logo = team_logo_management.create_team_logo(
                session,
                team_id,
                image.read(team_logo_management.MAX_UPLOAD_BYTES + 1),
                season_id=season_id,
                team_season_entry_id=team_season_entry_id,
                alt_text=request.form.get("alt_text", ""),
            )
            record_audit(
                session,
                g.admin_actor,
                "team_logo.created",
                target_type="team_logo",
                target_id=logo.team_logo_id,
                details={
                    "team_id": team_id,
                    "season_id": logo.season_id,
                    "team_season_entry_id": logo.team_season_entry_id,
                    "asset_path": logo.asset_path,
                },
            )
        cache.clear()
        return jsonify(detail), 201
    except Exception as error:
        return _team_logo_error(error)


@admin_api.post("/api/admin/teams/<int:team_id>/logos/reuse")
@require_admin
def api_team_logo_reuse(team_id):
    try:
        payload = request.get_json(silent=True) or {}
        try:
            source_logo_id = int(str(payload.get("source_logo_id") or ""))
            season_id = int(payload["season_id"]) if payload.get("season_id") is not None else None
            team_season_entry_id = (
                int(payload["team_season_entry_id"])
                if payload.get("team_season_entry_id") is not None
                else None
            )
        except (TypeError, ValueError) as error:
            raise ValueError("Choose an existing logo and a valid target scope.") from error
        with stats.SessionLocal.begin() as session:
            detail, logo = team_logo_management.reuse_team_logo(
                session,
                team_id,
                source_logo_id,
                season_id=season_id,
                team_season_entry_id=team_season_entry_id,
                alt_text=payload.get("alt_text", ""),
            )
            record_audit(
                session,
                g.admin_actor,
                "team_logo.reused",
                target_type="team_logo",
                target_id=logo.team_logo_id,
                details={
                    "team_id": team_id,
                    "season_id": logo.season_id,
                    "team_season_entry_id": logo.team_season_entry_id,
                    "source_logo_id": source_logo_id,
                    "asset_path": logo.asset_path,
                },
            )
        cache.clear()
        return jsonify(detail), 201
    except Exception as error:
        return _team_logo_error(error)


@admin_api.patch("/api/admin/teams/<int:team_id>/logos/<int:logo_id>")
@require_admin
def api_team_logo_update(team_id, logo_id):
    try:
        payload = request.get_json(silent=True) or {}
        with stats.SessionLocal.begin() as session:
            detail, logo = team_logo_management.update_team_logo(session, team_id, logo_id, payload)
            record_audit(
                session,
                g.admin_actor,
                "team_logo.updated",
                target_type="team_logo",
                target_id=logo_id,
                details={
                    "team_id": team_id,
                    "season_id": logo.season_id,
                    "team_season_entry_id": logo.team_season_entry_id,
                    "is_active": logo.is_active,
                    "alt_text": logo.alt_text,
                },
            )
        cache.clear()
        return jsonify(detail)
    except Exception as error:
        return _team_logo_error(error)


@admin_api.post("/api/matches/preview")
def api_match_preview():
    match_data, approved_keys, payload = match_request_payload()
    if not isinstance(match_data, dict):
        return jsonify({"error": "A match JSON object is required."}), 400
    try:
        document = prepare_upload_document(match_data)
        validate_committable_match(match_data)
    except ValueError as error:
        return error_response(error)

    session = stats.SessionLocal()
    transaction = session.begin()
    try:
        new_entries, unapproved, player_identity_links, team_identity_links = unapproved_entries(
            session,
            match_data,
            approved_keys,
            player_identity_links_from_payload(payload),
            team_identity_resolutions_from_payload(payload),
            lookup_mkc_profiles=True,
        )
        if unapproved:
            transaction.rollback()
            return jsonify(
                {
                    "error": "Every new database entry must be approved before preview.",
                    "new_entries": new_entries,
                }
            ), 409
        match = import_preview_match(
            session,
            match_data,
            player_identity_links,
            team_identity_links,
            mkc_profiles_from_entries(new_entries),
        )
        session.flush()
        detail = stats.get_match_detail(match.match_id, session=session)
        transaction.rollback()
        return jsonify(
            {
                "match": detail,
                "preview": {
                    "fingerprint": document.fingerprint,
                    "archive_path": document.display_path,
                    "new_entries": new_entries,
                },
            }
        )
    except Exception as error:
        if transaction.is_active:
            transaction.rollback()
        logger.exception("Failed to preview match")
        if isinstance(error, ValueError):
            return error_response(error)
        return jsonify({"error": "Preview import failed database validation."}), 400
    finally:
        session.close()


def _match_management_error(error):
    if isinstance(error, LookupError):
        return jsonify({"error": str(error)}), 404
    if isinstance(error, ValueError):
        return error_response(error)
    logger.exception("Match management failed")
    return jsonify({"error": "Match management failed before the operation completed."}), 500


@admin_api.get("/api/admin/matches")
@require_admin
def api_admin_matches():
    try:
        limit = min(max(request.args.get("limit", type=int) or 500, 1), 500)
        with stats.SessionLocal() as session:
            return jsonify(
                match_management.list_matches(
                    session,
                    league_code=request.args.get("league", ""),
                    season_code=request.args.get("season", ""),
                    division_code=request.args.get("division", ""),
                    query=request.args.get("query", ""),
                    limit=limit,
                )
            )
    except Exception as error:
        return _match_management_error(error)


@admin_api.get("/api/admin/matches/<int:match_id>/management")
@require_admin
def api_admin_match_management(match_id):
    try:
        with stats.SessionLocal() as session:
            manifest = match_management.match_inventory(
                session, match_id, league_code=explicit_league_arg()
            )
            return jsonify(
                {
                    "match": match_management.match_document_for_edit(
                        manifest["original_json"], manifest["match"]
                    ),
                    "manifest": manifest,
                    "source_fingerprint": manifest["source"]["fingerprint"],
                }
            )
    except Exception as error:
        return _match_management_error(error)


@admin_api.get("/api/admin/matches/<int:match_id>/delete-manifest")
@require_admin
def api_admin_match_delete_manifest(match_id):
    try:
        with stats.SessionLocal() as session:
            manifest = match_management.match_inventory(
                session, match_id, league_code=explicit_league_arg()
            )
        response = jsonify(manifest)
        response.headers["Content-Disposition"] = (
            f'attachment; filename="match-{match_id}-deletion-manifest.json"'
        )
        return response
    except Exception as error:
        return _match_management_error(error)


@admin_api.post("/api/admin/matches/<int:match_id>/new-entries")
@require_admin
def api_admin_match_edit_new_entries(match_id):
    match_data, _approved_keys, payload = match_request_payload()
    if not isinstance(match_data, dict):
        return jsonify({"error": "A match JSON object is required."}), 400
    session = stats.SessionLocal()
    transaction = session.begin()
    try:
        entries = match_management.detect_edit_entries(
            session,
            match_id,
            match_data,
            requested_player_identity_links=player_identity_links_from_payload(payload),
            requested_team_identity_resolutions=team_identity_resolutions_from_payload(payload),
        )
        transaction.rollback()
        return jsonify({"new_entries": entries})
    except Exception as error:
        if transaction.is_active:
            transaction.rollback()
        return _match_management_error(error)
    finally:
        session.close()


@admin_api.post("/api/admin/matches/<int:match_id>/preview")
@require_admin
def api_admin_match_edit_preview(match_id):
    match_data, approved_keys, payload = match_request_payload()
    if not isinstance(match_data, dict):
        return jsonify({"error": "A match JSON object is required."}), 400
    session = stats.SessionLocal()
    transaction = session.begin()
    try:
        match, document, summary = match_management.replace_match(
            session,
            match_id,
            match_data,
            approved_keys=approved_keys,
            requested_player_identity_links=player_identity_links_from_payload(payload),
            requested_team_identity_resolutions=team_identity_resolutions_from_payload(payload),
            expected_source_fingerprint=payload.get("expected_source_fingerprint"),
        )
        detail = stats.get_match_detail(match.match_id, session=session)
        transaction.rollback()
        return jsonify(
            {
                "match": detail,
                "preview": {
                    "fingerprint": document.fingerprint,
                    "archive_path": document.display_path,
                    "new_entries": summary["new_entries"],
                    "edit_summary": match_management.edit_preview_summary(summary),
                    "expected_source_fingerprint": payload.get("expected_source_fingerprint"),
                },
            }
        )
    except Exception as error:
        if transaction.is_active:
            transaction.rollback()
        return _match_management_error(error)
    finally:
        session.close()


@admin_api.patch("/api/admin/matches/<int:match_id>")
@require_admin
def api_admin_match_edit(match_id):
    match_data, approved_keys, payload = match_request_payload()
    if not isinstance(match_data, dict):
        return jsonify({"error": "A match JSON object is required."}), 400
    storage = get_archive_storage()
    temporary_key = f"queue/admin-edit/{uuid.uuid4()}.json"
    old_key = None
    try:
        with stats.SessionLocal() as session:
            old_match = load_league_match(session, match_id, league_code=match_data.get("league"))
            if old_match is None:
                raise LookupError("Match was not found.")
            source = session.get(SourceFile, old_match.source_file_id)
            if source.file_sha256 != payload.get("expected_source_fingerprint"):
                raise ValueError("The match changed after it was loaded. Reload it before editing.")
            document = match_management.prepare_match_edit(old_match, match_data)
            if payload.get("expected_preview_fingerprint") != document.fingerprint:
                raise ValueError(
                    "The match changed after preview. Generate a new preview before saving."
                )
            old_key = source.storage_object_key
            old_fingerprint = source.file_sha256
            old_filename = source.source_filename
            old_content = (old_match.raw_json or "{}").encode("utf-8")
            if old_key:
                try:
                    old_content = storage.read(old_key)
                except Exception:
                    old_content = (old_match.raw_json or "{}").encode("utf-8")
        replaced_key = match_management.replacement_archive_key(
            match_id, old_fingerprint, old_filename
        )
        storage.put_temporary(replaced_key, old_content)
        storage.put_temporary(temporary_key, document.content)
        accepted_key = accepted_object_key(document)
        with stats.SessionLocal.begin() as session:
            match, _document, summary = match_management.replace_match(
                session,
                match_id,
                match_data,
                approved_keys=approved_keys,
                requested_player_identity_links=player_identity_links_from_payload(payload),
                requested_team_identity_resolutions=team_identity_resolutions_from_payload(payload),
                expected_source_fingerprint=payload.get("expected_source_fingerprint"),
                actor=g.admin_actor,
            )
            source = session.get(SourceFile, match.source_file_id)
            source.storage_provider = storage.provider
            source.storage_object_key = accepted_key
            source.accepted_by_admin_user_id = g.admin_actor.admin_user_id
            detail = stats.get_match_detail(match_id, session=session)
        try:
            stored = storage.promote(temporary_key, accepted_key, document.fingerprint)
        except Exception as archive_error:
            with stats.SessionLocal.begin() as session:
                source = session.scalar(
                    select(SourceFile)
                    .join(Match, Match.source_file_id == SourceFile.source_file_id)
                    .where(Match.match_id == match_id)
                )
                source.archive_status = "repair_required"
                source.archive_attempts += 1
                source.last_archive_error_code = type(archive_error).__name__[:80]
            cache.clear()
            return (
                jsonify(
                    {
                        "status": "updated",
                        "message": "Match updated; its archive requires repair.",
                        "match_id": match_id,
                        "match": detail,
                        "archive_path": accepted_key,
                        "archive_status": "repair_required",
                        "fingerprint": document.fingerprint,
                        "additions": summary["additions"],
                        "edit_summary": summary,
                        "replaced_archive_path": replaced_key,
                    }
                ),
                202,
            )
        with stats.SessionLocal.begin() as session:
            source = session.scalar(
                select(SourceFile)
                .join(Match, Match.source_file_id == SourceFile.source_file_id)
                .where(Match.match_id == match_id)
            )
            source.archive_status = "complete"
            source.storage_generation = stored.generation
            source.archived_at = datetime.now(timezone.utc)
            source.archive_attempts += 1
            source.last_archive_error_code = None
        old_archive_cleanup = "not_needed"
        if old_key and old_key != accepted_key:
            old_archive_cleanup = match_management.delete_archive_best_effort(storage, old_key)
            if old_archive_cleanup == "pending":
                logger.warning(
                    "Match %s was updated, but old archive %s could not be removed",
                    match_id,
                    old_key,
                )
        cache.clear()
        return jsonify(
            {
                "status": "updated",
                "message": "Match updated successfully.",
                "match_id": match_id,
                "match": detail,
                "archive_path": accepted_key,
                "archive_status": "complete",
                "fingerprint": document.fingerprint,
                "additions": summary["additions"],
                "edit_summary": summary,
                "replaced_archive_path": replaced_key,
                "old_archive_cleanup": old_archive_cleanup,
            }
        )
    except Exception as error:
        try:
            storage.delete(temporary_key)
        except Exception:
            pass
        return _match_management_error(error)


@admin_api.delete("/api/admin/matches/<int:match_id>")
@require_admin
def api_admin_match_delete(match_id):
    payload = request.get_json(silent=True) or {}
    storage = get_archive_storage()
    old_key = None
    try:
        host = competition_host(payload)
        with stats.SessionLocal() as session:
            manifest = match_management.match_inventory(session, match_id, league_code=host)
            if payload.get("confirmation", "").strip() != manifest["match"]["label"]:
                raise ValueError("Confirmation must exactly match the match label.")
            if payload.get("expected_source_fingerprint") != manifest["source"]["fingerprint"]:
                raise ValueError("The match changed after the deletion preview. Reload it first.")
            old_key = manifest["source"]["storage_object_key"]
            content = json.dumps(
                manifest["original_json"], ensure_ascii=False, indent=2, sort_keys=True
            ).encode("utf-8")
            if old_key and manifest["source"]["match_count"] == 1:
                try:
                    content = storage.read(old_key)
                except Exception:
                    pass
        deleted_key = match_management.deleted_archive_key(match_id, manifest["source"])
        stored = storage.put_temporary(deleted_key, content)
        archive_details = {
            "storage_provider": storage.provider,
            "storage_object_key": deleted_key,
            "storage_generation": stored.generation,
            "sha256": stored.sha256,
        }
        with stats.SessionLocal.begin() as session:
            locked_match = load_league_match(session, match_id, league_code=host, lock=True)
            if locked_match is None:
                raise LookupError("Match was not found.")
            source = session.get(SourceFile, locked_match.source_file_id)
            if source.file_sha256 != payload.get("expected_source_fingerprint"):
                raise ValueError("The match changed after the deletion preview. Reload it first.")
            sole_source_match = (
                session.scalar(
                    select(func.count())
                    .select_from(Match)
                    .where(Match.source_file_id == source.source_file_id)
                )
                == 1
            )
            deleted_manifest = match_management.delete_match_from_database(
                session,
                match_id,
                g.admin_actor,
                payload.get("confirmation", ""),
                archive_details,
            )
            if sole_source_match:
                # The audit entry and deleted archive retain the source history. Removing the
                # now-unreferenced source row is what makes a corrected upload at the same logical
                # path possible, including a missing Match 1 after Matches 2 and 3 already exist.
                session.delete(source)
        old_archive_cleanup = "not_needed"
        if old_key and old_key != deleted_key and manifest["source"]["match_count"] == 1:
            old_archive_cleanup = match_management.delete_archive_best_effort(storage, old_key)
            if old_archive_cleanup == "pending":
                logger.warning(
                    "Match %s was deleted, but old archive %s could not be removed",
                    match_id,
                    old_key,
                )
        cache.clear()
        return jsonify(
            {
                "status": "deleted",
                "manifest": deleted_manifest,
                "old_archive_cleanup": old_archive_cleanup,
            }
        )
    except Exception as error:
        return _match_management_error(error)


@admin_api.post("/api/matches/new-entries")
def api_match_new_entries():
    match_data, _approved_keys, payload = match_request_payload()
    if not isinstance(match_data, dict):
        return jsonify({"error": "A match JSON object is required."}), 400
    try:
        with stats.SessionLocal() as session:
            return jsonify(
                {
                    "new_entries": detect_new_entries(
                        session,
                        match_data,
                        player_identity_links=player_identity_links_from_payload(payload),
                        team_identity_resolutions=team_identity_resolutions_from_payload(payload),
                        lookup_mkc_profiles=True,
                    )
                }
            )
    except Exception as error:
        logger.exception("Failed to detect new match entries")
        return error_response(error)


@admin_api.post("/api/matches/commit")
@require_admin
def api_match_commit():
    match_data, approved_keys, payload = match_request_payload()
    if not isinstance(match_data, dict):
        return jsonify({"error": "A match JSON object is required."}), 400
    expected_fingerprint = (
        payload.get("expected_preview_fingerprint") if isinstance(payload, dict) else None
    )
    storage = get_archive_storage()
    temporary_key = f"queue/admin/{uuid.uuid4()}.json"
    try:
        document = prepare_upload_document(match_data)
        validate_committable_match(match_data)
        storage.put_temporary(temporary_key, document.content)
        result = accept_match(
            storage,
            g.admin_actor,
            match_data,
            approved_keys=approved_keys,
            expected_fingerprint=expected_fingerprint,
            temporary_key=temporary_key,
            requested_player_identity_links=player_identity_links_from_payload(payload),
            requested_team_identity_resolutions=team_identity_resolutions_from_payload(payload),
        )
        return jsonify(result.payload), result.status_code
    except Exception as error:
        storage.delete(temporary_key)
        logger.exception("Failed to commit match")
        if isinstance(error, ValueError):
            return error_response(error)
        return jsonify({"error": "Upload failed before the database commit completed."}), 400


@admin_api.get("/api/database-additions")
@require_admin
def api_database_additions():
    after_id = request.args.get("after_id", type=int) or 0
    limit = min(max(request.args.get("limit", type=int) or 100, 1), 500)
    with stats.SessionLocal() as session:
        rows = session.scalars(
            select(DatabaseAdditionLog)
            .where(DatabaseAdditionLog.addition_log_id > after_id)
            .order_by(DatabaseAdditionLog.addition_log_id.desc())
            .limit(limit)
        ).all()
        return jsonify([serialize_addition_log(row) for row in reversed(rows)])


@admin_api.get("/api/database-health")
@require_admin
def api_database_health():
    include_archive = request.args.get("include_archive", "1").strip().lower() not in {
        "0",
        "false",
        "no",
    }
    try:
        with stats.SessionLocal() as session:
            return jsonify(
                database_health_service.build_database_health(
                    session, include_archive=include_archive
                )
            )
    except Exception:
        logger.exception("Failed to build database health report")
        return jsonify({"error": "Failed to build database health report."}), 500


@admin_api.post("/api/database-health/reviews")
@require_admin
def api_database_health_review():
    payload = request.get_json(silent=True) or {}
    issue_key = payload.get("issue_key")
    try:
        with stats.SessionLocal.begin() as session:
            report = database_health_service.build_database_health(session, include_archive=False)
            issue = next((item for item in report["issues"] if item["key"] == issue_key), None)
            if not issue:
                return jsonify({"error": "That health finding is no longer present."}), 404
            if not issue["dismissible"]:
                return jsonify(
                    {
                        "error": "Hard data-integrity findings cannot be dismissed; fix the source record instead."
                    }
                ), 409
            review = set_issue_review(
                issue_key,
                payload.get("status"),
                payload.get("note", ""),
                reviewed_by=g.admin_actor.email,
                session=session,
                reviewed_by_admin_user_id=g.admin_actor.admin_user_id,
            )
            record_audit(
                session,
                g.admin_actor,
                "health.review",
                target_type="health_issue",
                target_id=issue_key,
                details={"status": payload.get("status")},
            )
        return jsonify({"issue_key": issue_key, "review": review})
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except Exception:
        logger.exception("Failed to save database health review")
        return jsonify({"error": "Failed to save the database health review."}), 500


@admin_api.get("/api/database-additions/stream")
@require_admin
def api_database_additions_stream():
    return jsonify({"error": "Use bounded polling on /api/database-additions."}), 410


@admin_api.get("/api/admin/tournaments/<host>")
@require_admin
def tournament_catalog(host):
    from competition_scope import SUPPORTED_LEAGUES
    from models import Player, Team, Tournament

    if host not in SUPPORTED_LEAGUES or request.args.get("league", host) != host:
        return jsonify(error="Invalid host."), 400
    with stats.SessionLocal() as session:
        return jsonify(
            drafts=[
                dict(row)
                for row in session.execute(
                    select(Tournament.slug, Tournament.name)
                    .where(Tournament.host == host)
                    .order_by(Tournament.name)
                ).mappings()
            ],
            teams=[
                dict(row)
                for row in session.execute(
                    select(Team.team_id, Team.canonical_name, Team.canonical_tag).order_by(
                        Team.canonical_name
                    )
                ).mappings()
            ],
            players=[
                dict(row)
                for row in session.execute(
                    select(
                        Player.player_id, Player.canonical_name, Player.primary_friend_code
                    ).order_by(Player.canonical_name)
                ).mappings()
            ],
        )


@admin_api.route("/api/admin/tournaments/<host>/<slug>", methods=["GET", "POST"])
@require_admin
def tournament_draft(host, slug):
    import tournament_setup
    from sqlalchemy.exc import IntegrityError

    try:
        if request.args.get("league", host) != host:
            raise ValueError("Host mismatch.")
        with stats.SessionLocal.begin() as session:
            if request.method == "GET":
                event = tournament_setup.resolve(session, host, slug)
                return jsonify(tournament_setup.snapshot(session, event))
            event, result = tournament_setup.save(
                session, host, slug, request.get_json(silent=True)
            )
            record_audit(
                session,
                g.admin_actor,
                "tournament.draft_saved",
                target_type="tournament",
                target_id=event.tournament_id,
                details={"revision": event.revision, "host": host, "slug": slug},
            )
        return jsonify(result)
    except IntegrityError:
        return jsonify(error="Check the host slug, team tags and registrations for conflicts."), 409
    except Exception as error:
        return _competition_setup_error(error)


@admin_api.post("/api/admin/tournaments/<host>/assets/upload")
@require_admin
def tournament_upload(host):
    import hashlib

    from competition_scope import SUPPORTED_LEAGUES
    from media_storage import get_media_storage

    try:
        if host not in SUPPORTED_LEAGUES or request.args.get("league", host) != host:
            raise ValueError("Invalid host.")
        image = request.files.get("image")
        if image is None:
            raise ValueError("Choose a logo.")
        content = team_logo_management.normalize_logo(
            image.read(team_logo_management.MAX_UPLOAD_BYTES + 1)
        )
        digest = hashlib.sha256(content).hexdigest()
        key = f"tournament-logos/{host}/{digest}.webp"
        get_media_storage().put(key, content, "image/webp")
        with stats.SessionLocal.begin() as session:
            record_audit(
                session,
                g.admin_actor,
                "tournament.logo_uploaded",
                target_type="tournament_logo",
                target_id=key,
            )
        return jsonify(logo_ref=f"/api/admin/tournaments/{host}/assets/{digest}")
    except Exception as error:
        return _team_logo_error(error)


@admin_api.get("/api/admin/tournaments/<host>/assets/<digest>")
@require_admin
def tournament_asset(host, digest):
    import base64
    import re

    from competition_scope import SUPPORTED_LEAGUES
    from media_storage import get_media_storage

    if (
        host not in SUPPORTED_LEAGUES
        or request.args.get("league", host) != host
        or not re.fullmatch("[a-f0-9]{64}", digest)
    ):
        return jsonify(error="Unknown logo."), 404
    media = get_media_storage().read(f"tournament-logos/{host}/{digest}.webp")
    return jsonify(preview="data:image/webp;base64," + base64.b64encode(media.content).decode())


@admin_api.route("/api/admin/tournaments/<host>/<slug>/construction", methods=["GET", "POST"])
@require_admin
def tournament_construction(host, slug):
    import tournament_construction as construction

    try:
        if request.args.get("league", host) != host:
            raise ValueError("Host mismatch.")
        payload = request.get_json(silent=True) if request.method == "POST" else None
        if request.method == "POST" and not isinstance(payload, dict):
            raise ValueError("Supply a construction request.")
        with stats.SessionLocal.begin() as session:
            result = construction.build(session, host, slug, payload)
            if payload and payload.get("action") in (
                "save",
                "publish",
                "confirm",
                "reset",
                "reopen",
            ):
                record_audit(
                    session,
                    g.admin_actor,
                    "tournament." + payload["action"],
                    target_type="tournament",
                    target_id=session.info["verified_tournament_id"],
                    details={
                        "host": host,
                        "slug": slug,
                        "revision": result["revision"],
                        "reason": payload.get("reason", ""),
                        "seeds": result.get("confirmed"),
                        "changes": result.get("changes", []),
                    },
                )
            return jsonify(result)
    except Exception as error:
        return _competition_setup_error(error)


@admin_api.get("/api/tournaments/<host>/<slug>/entry")
def tournament_entry(host, slug):
    from tournament_construction import build
    from tournament_format import entry_slots
    from tournament_public import badge

    try:
        if request.args.get("league", host) != host:
            raise ValueError("Host mismatch.")
        with stats.SessionLocal.begin() as session:
            view = build(session, host, slug)
            if not view["published_revision"] or (
                view["revision"] != view["published_revision"]
                and not view.get("approved_registration")
            ):
                raise ValueError("Publish the current revision before entering results.")
            from tournament_entry import editor_roster, fixture_time, roster, windows
            from tournament_setup import resolve

            event = resolve(session, host, slug)
            members = roster(session, event)
            intervals = windows(session, event)

            slots = entry_slots(view)
            for slot in slots:
                slot["pairing_id"] = view["ids"][slot["key"]]
                slot["start"] = fixture_time(view, slot)
                if not slot["blocked"]:
                    try:
                        slot["roster"] = editor_roster(
                            members, intervals, slot["teams"], slot["start"]
                        )
                    except ValueError as error:
                        slot["blocked"] = str(error)
            return jsonify(
                id=event.tournament_id,
                host=host,
                event=slug,
                revision=view["revision"],
                name=event.name,
                logo=badge(event, event.logo_ref),
                accent=event.accent,
                rounds={key: rule["name"] for key, rule in view["config"]["rounds"].items()},
                teams=view["teams"],
                slots=slots,
            )
    except Exception as error:
        return _competition_setup_error(error)


@admin_api.post("/api/admin/tournaments/<host>/<slug>/eligibility")
@require_admin
def tournament_eligibility(host, slug):
    from tournament_entry import adjust_member
    from tournament_setup import resolve

    try:
        payload = request.get_json()
        with stats.SessionLocal.begin() as session:
            event = resolve(session, host, slug, lock=True)
            result = adjust_member(session, event, payload)
            if result["applied"]:
                record_audit(
                    session,
                    g.admin_actor,
                    "tournament.registration",
                    target_type="tournament",
                    target_id=event.tournament_id,
                    details=payload,
                )
            return jsonify(result)
    except (KeyError, TypeError, AttributeError) as error:
        return jsonify(error=str(error)), 400
    except Exception as error:
        return _competition_setup_error(error)


@admin_api.get("/api/admin/tournaments/<host>/<slug>/entry")
@require_admin
def admin_tournament_entry(host, slug):
    return tournament_entry(host, slug)
