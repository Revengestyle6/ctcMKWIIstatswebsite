import logging

import division_schedule
import schedule_awards
import stats_db as stats
from admin_auth import record_audit, require_admin
from archive_storage import get_archive_storage
from competition_scope import require_league_scope
from extensions import cache
from flask import Blueprint, g, jsonify, request

logger = logging.getLogger(__name__)
schedule_api = Blueprint("schedule_api", __name__)


def _error(error):
    if isinstance(error, division_schedule.ScheduleConflict):
        return jsonify({"error": str(error)}), 409
    if isinstance(error, LookupError):
        return jsonify({"error": str(error)}), 404
    if isinstance(error, ValueError):
        return jsonify({"error": str(error)}), 400
    logger.exception("Schedule request failed")
    return jsonify({"error": "Schedule request failed."}), 500


@schedule_api.get("/api/schedule")
def api_public_schedule():
    try:
        with stats.SessionLocal() as session:
            return jsonify(
                division_schedule.read_schedule(
                    session,
                    request.args,
                    include_match_numbers=request.args.get("include_match_numbers") == "1",
                )
            )
    except Exception as error:
        return _error(error)


@schedule_api.get("/api/admin/schedule")
@require_admin
def api_admin_schedule():
    try:
        with stats.SessionLocal() as session:
            return jsonify(division_schedule.read_schedule(session, request.args, admin=True))
    except Exception as error:
        return _error(error)


@schedule_api.post("/api/admin/schedule")
@require_admin
def api_update_schedule():
    try:
        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            raise ValueError("A schedule request must be a JSON object.")
        action = body.get("action")
        if action in ("generate", "reconstruct"):
            with stats.SessionLocal() as session:
                return jsonify(
                    division_schedule.preview_schedule(session, body, action, body.get("draft"))
                )
        if action not in ("save", "publish"):
            raise ValueError("Select a schedule action.")
        with stats.SessionLocal.begin() as session:
            response, division_id, audit = division_schedule.save_schedule(
                session, body, body.get("draft"), body.get("revision"), publish=action == "publish"
            )
            record_audit(
                session,
                g.admin_actor,
                "schedule.published" if action == "publish" else "schedule.saved",
                target_type="division",
                target_id=division_id,
                details=audit,
            )
        return jsonify(response)
    except Exception as error:
        return _error(error)


@schedule_api.get("/api/admin/team-season-entries/<int:entry_id>/schedule-awards")
@require_admin
def api_preview_drop_awards(entry_id):
    try:
        with stats.SessionLocal() as session:
            return jsonify(
                schedule_awards.preview_drop_awards(session, get_archive_storage(), entry_id)
            )
    except Exception as error:
        return _error(error)


@schedule_api.post("/api/admin/team-season-entries/<int:entry_id>/schedule-awards")
@require_admin
def api_accept_drop_awards(entry_id):
    try:
        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            raise ValueError("An award request must be a JSON object.")
        require_league_scope(body)
        awards = schedule_awards.award_dropped_fixtures(
            get_archive_storage(),
            g.admin_actor,
            entry_id,
            body.get("revision"),
            body.get("approved"),
        )
        cache.clear()
        return jsonify({"awards": awards}), 202 if any(
            award["archive_status"] != "complete" for award in awards
        ) else 201
    except Exception as error:
        return _error(error)
