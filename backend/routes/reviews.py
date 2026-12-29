import json
import logging
import os
import uuid
from datetime import datetime, timezone

from acceptance_service import accept_match
from admin_auth import SessionLocal, record_audit, require_admin
from archive_storage import get_archive_storage
from flask import Blueprint, g, jsonify, request
from match_upload import prepare_upload_document
from models import ReviewSubmission
from review_queue import admin_submission, create_submission, public_receipt
from sqlalchemy import select

from routes.common import (
    check_match_scope,
    player_identity_links_from_payload,
    team_identity_resolutions_from_payload,
)

logger = logging.getLogger(__name__)
reviews_api = Blueprint("reviews_api", __name__)


def _submit_for_review(*, admin_actor=None, route=None):
    maximum = int(os.environ.get("MAX_REVIEW_SUBMISSION_BYTES", str(1024 * 1024)))
    if request.content_length and request.content_length > maximum * 2:
        return jsonify({"error": "Submission request is too large."}), 413
    payload = request.get_json(silent=True) or {}
    if not isinstance(payload, dict):
        return jsonify(error="Include one document."), 400
    match_data = payload.get("match")
    if not isinstance(match_data, dict):
        return jsonify({"error": "A match JSON object is required."}), 400
    try:
        if route:
            event_document(payload)
        if not route:
            check_match_scope(payload, match_data)
        storage = get_archive_storage()
        with SessionLocal.begin() as session:
            submission = create_submission(
                session,
                storage,
                match_data,
                route=route,
                expected_preview_fingerprint=payload.get("expected_preview_fingerprint"),
                original_filename=str(payload.get("original_filename") or "match.json"),
                warnings_acknowledged=payload.get("warnings_acknowledged") is True,
                network_identifier=request.remote_addr or "unknown",
                enforce_network_rate_limit=admin_actor is None,
            )
            if admin_actor is not None:
                record_audit(
                    session,
                    admin_actor,
                    "review_submission.created",
                    target_type="review_submission",
                    target_id=submission.submission_id,
                    details={"original_filename": submission.original_filename},
                )
            response = public_receipt(submission)
        return jsonify(response), 202
    except PermissionError as error:
        return jsonify({"error": str(error)}), 429
    except RuntimeError as error:
        try:
            warning_payload = json.loads(str(error))
        except json.JSONDecodeError:
            raise
        return jsonify({"error": "Warnings must be acknowledged.", **warning_payload}), 409
    except (ValueError, LookupError, TypeError, AttributeError) as error:
        return jsonify({"error": str(error)}), 400


@reviews_api.post("/api/review-submissions")
def submit_for_review():
    return _submit_for_review()


@reviews_api.post("/api/admin/review-submissions")
@require_admin
def admin_submit_for_review():
    return _submit_for_review(admin_actor=g.admin_actor)


@reviews_api.get("/api/tournaments/<host>/<slug>/review-submissions/<submission_id>")
@reviews_api.get("/api/review-submissions/<submission_id>")
def review_receipt(submission_id, host=None, slug=None):
    with SessionLocal() as session:
        if host:
            from tournament_setup import resolve

            resolve(session, host, slug)
        submission = session.get(ReviewSubmission, submission_id)
        if submission is None:
            return jsonify({"error": "Review receipt was not found."}), 404
        return jsonify(public_receipt(submission))


@reviews_api.get("/api/admin/tournaments/<host>/<slug>/review-submissions")
@reviews_api.get("/api/admin/review-submissions")
@require_admin
def list_review_submissions(host=None, slug=None):
    storage = get_archive_storage()
    status = request.args.get("status", "active").strip()
    limit = min(max(request.args.get("limit", type=int) or 100, 1), 250)
    query = select(ReviewSubmission).order_by(ReviewSubmission.submitted_at.desc()).limit(limit)
    if status == "active":
        query = query.where(ReviewSubmission.status.in_(("pending", "in_review")))
    elif status and status != "all":
        query = query.where(ReviewSubmission.status == status)
    with SessionLocal() as session:
        if host:
            from tournament_setup import resolve

            resolve(session, host, slug)
        payloads = []
        for row in session.scalars(query).all():
            document = None
            if (host and row.status in ("pending", "in_review")) or (
                not host and not row.match_label
            ):
                try:
                    document = json.loads(storage.read(row.queue_object_key))
                except Exception:
                    logger.exception(
                        "Could not load legacy review submission label for %s", row.submission_id
                    )
            result = admin_submission(row, include_document=None if host else document)
            if host and document:
                result["tournament"] = document.get("tournament")
            payloads.append(result)
        return jsonify(payloads)


@reviews_api.get("/api/admin/tournaments/<host>/<slug>/review-submissions/<submission_id>")
@reviews_api.get("/api/admin/review-submissions/<submission_id>")
@require_admin
def get_review_submission(submission_id, host=None, slug=None):
    storage = get_archive_storage()
    with SessionLocal() as session:
        if host:
            from tournament_setup import resolve

            resolve(session, host, slug)
        submission = session.get(ReviewSubmission, submission_id)
        if submission is None:
            return jsonify({"error": "Review submission was not found."}), 404
        if host and submission.status not in ("pending", "in_review"):
            return jsonify(admin_submission(submission))
        document = json.loads(storage.read(submission.queue_object_key))
        return jsonify(admin_submission(submission, include_document=document))


@reviews_api.post("/api/admin/tournaments/<host>/<slug>/review-submissions/<submission_id>/claim")
@reviews_api.post("/api/admin/review-submissions/<submission_id>/claim")
@require_admin
def claim_review_submission(submission_id, host=None, slug=None):
    with SessionLocal.begin() as session:
        if host:
            from tournament_setup import resolve

            resolve(session, host, slug)
        submission = session.scalar(
            select(ReviewSubmission)
            .where(ReviewSubmission.submission_id == submission_id)
            .with_for_update()
        )
        if submission is None:
            return jsonify({"error": "Review submission was not found."}), 404
        if submission.status not in {"pending", "in_review"}:
            return jsonify({"error": f"Submission is already {submission.status}."}), 409
        if submission.claimed_by_admin_user_id not in {None, g.admin_actor.admin_user_id}:
            return jsonify({"error": "Submission is claimed by another administrator."}), 409
        submission.status = "in_review"
        submission.claimed_by_admin_user_id = g.admin_actor.admin_user_id
        submission.claimed_at = submission.claimed_at or datetime.now(timezone.utc)
        submission.updated_at = datetime.now(timezone.utc)
        record_audit(
            session,
            g.admin_actor,
            "review.claim",
            target_type="review_submission",
            target_id=submission_id,
        )
        result = admin_submission(submission)
    return jsonify(result)


@reviews_api.post("/api/admin/tournaments/<host>/<slug>/review-submissions/<submission_id>/reject")
@reviews_api.post("/api/admin/review-submissions/<submission_id>/reject")
@require_admin
def reject_review_submission(submission_id, host=None, slug=None):
    note = str((request.get_json(silent=True) or {}).get("note") or "").strip()
    if not note:
        return jsonify({"error": "A rejection reason is required."}), 400
    storage = get_archive_storage()
    with SessionLocal.begin() as session:
        if host:
            from tournament_setup import resolve

            resolve(session, host, slug)
        submission = session.scalar(
            select(ReviewSubmission)
            .where(ReviewSubmission.submission_id == submission_id)
            .with_for_update()
        )
        if submission is None:
            return jsonify({"error": "Review submission was not found."}), 404
        if submission.status not in {"pending", "in_review"}:
            return jsonify({"error": f"Submission is already {submission.status}."}), 409
        if submission.claimed_by_admin_user_id not in {None, g.admin_actor.admin_user_id}:
            return jsonify({"error": "Submission is claimed by another administrator."}), 409
        submission.status = "rejected"
        submission.reviewed_by_admin_user_id = g.admin_actor.admin_user_id
        submission.reviewed_at = datetime.now(timezone.utc)
        submission.updated_at = submission.reviewed_at
        submission.decision_note = note
        queue_key = submission.queue_object_key
        record_audit(
            session,
            g.admin_actor,
            "review.reject",
            target_type="review_submission",
            target_id=submission_id,
            details={"reason": note},
        )
        result = admin_submission(submission)
    try:
        storage.delete(queue_key)
    except Exception:
        logger.exception("Rejected review object deletion will be retried by maintenance")
    return jsonify(result)


@reviews_api.post("/api/admin/review-submissions/<submission_id>/accept")
@require_admin
def accept_review_submission(submission_id):
    payload = request.get_json(silent=True) or {}
    match_data = payload.get("match")
    if not isinstance(match_data, dict):
        return jsonify({"error": "A reviewed match JSON object is required."}), 400
    approved_keys = set(payload.get("approved_new_entries") or [])
    expected_fingerprint = str(payload.get("expected_preview_fingerprint") or "")
    storage = get_archive_storage()
    with SessionLocal() as session:
        submission = session.get(ReviewSubmission, submission_id)
        if submission is None:
            return jsonify({"error": "Review submission was not found."}), 404
        original_queue_key = submission.queue_object_key
    document = prepare_upload_document(match_data)
    temporary_key = original_queue_key
    if storage.read(original_queue_key) != document.content:
        temporary_key = f"queue/admin/{uuid.uuid4()}.json"
        storage.put_temporary(temporary_key, document.content)
    try:
        result = accept_match(
            storage,
            g.admin_actor,
            match_data,
            approved_keys=approved_keys,
            expected_fingerprint=expected_fingerprint,
            temporary_key=temporary_key,
            review_submission_id=submission_id,
            requested_player_identity_links=player_identity_links_from_payload(payload),
            requested_team_identity_resolutions=team_identity_resolutions_from_payload(payload),
        )
        if temporary_key != original_queue_key:
            storage.delete(original_queue_key)
        return jsonify(result.payload), result.status_code
    except ValueError as error:
        if temporary_key != original_queue_key:
            storage.delete(temporary_key)
        return jsonify({"error": str(error)}), 409


def event_document(payload):
    from competition_scope import TOURNAMENT_FIELDS

    if not isinstance(payload, dict) or set(payload) & (
        TOURNAMENT_FIELDS
        | {
            "event",
            "host",
            "league",
            "season",
            "division",
            "pairing_id",
            "series_match_number",
            "match_number",
        }
    ):
        raise ValueError("Use only the explicit event route and the matching document.")
    if not isinstance(payload.get("match"), dict):
        raise ValueError("Include a match object.")
    return payload["match"]


@reviews_api.post("/api/admin/tournaments/<host>/<slug>/review-submissions")
@require_admin
def admin_event_submit(host, slug):
    return _submit_for_review(admin_actor=g.admin_actor, route=(host, slug))


@reviews_api.post("/api/tournaments/<host>/<slug>/review-submissions")
def event_submit(host, slug):
    return _submit_for_review(route=(host, slug))


def event_approvals(payload):
    keys = payload.get("approved_new_entries") or []
    if not isinstance(keys, list) or not all(isinstance(key, str) for key in keys):
        raise ValueError("Supply a list of approved entries.")
    return dict(approved=set(keys), requested=player_identity_links_from_payload(payload))


@reviews_api.post("/api/tournaments/<host>/<slug>/matches/new-entries")
def event_new_entries(host, slug):
    from import_json_to_db import detect_player_entries
    from tournament_setup import resolve

    try:
        payload = request.get_json()
        data = event_document(payload)
        identity = data.get("tournament")
        if (
            not isinstance(identity, dict)
            or identity.get("host") != host
            or identity.get("event") != slug
        ):
            raise ValueError("Tournament document and route must match.")
        with SessionLocal() as session:
            event = resolve(session, host, slug)
            if identity.get("id") != event.tournament_id:
                raise ValueError("Tournament document and route must match.")
            entries = detect_player_entries(
                session, data, player_identity_links_from_payload(payload), lookup_mkc_profiles=True
            )
            return jsonify(new_entries=entries)
    except (ValueError, LookupError, TypeError, AttributeError) as error:
        return jsonify(error=str(error)), 400


@reviews_api.post("/api/tournaments/<host>/<slug>/matches/preview")
def event_preview(host, slug):
    from tournament_entry import preview_result

    try:
        payload = request.get_json()
        with SessionLocal() as session:
            return jsonify(
                preview_result(
                    session, (host, slug), event_document(payload), **event_approvals(payload)
                )
            )
    except (ValueError, LookupError, TypeError, AttributeError) as error:
        return jsonify(error=str(error)), 400


@reviews_api.post("/api/admin/tournaments/<host>/<slug>/matches/commit")
@reviews_api.post("/api/admin/tournaments/<host>/<slug>/review-submissions/<submission_id>/accept")
@require_admin
def event_commit(host, slug, submission_id=None):
    from tournament_entry import accept_result

    try:
        payload = request.get_json()
        result, status = accept_result(
            get_archive_storage(),
            g.admin_actor,
            (host, slug),
            event_document(payload),
            payload.get("expected_preview_fingerprint"),
            submission_id,
            submitted_fingerprint=payload.get("submitted_fingerprint"),
            **event_approvals(payload),
        )
        return jsonify(result), status
    except (ValueError, LookupError, TypeError, AttributeError) as error:
        return jsonify(error=str(error)), 400


@reviews_api.route(
    "/api/admin/tournaments/<host>/<slug>/matches/<int:match_id>", methods=["GET", "PATCH"]
)
@reviews_api.post("/api/admin/tournaments/<host>/<slug>/matches/<int:match_id>/preview")
@require_admin
def event_correction(host, slug, match_id):
    from models import Match, SourceFile
    from tournament_entry import accept_result, correction_slot, correction_target, preview_result
    from tournament_setup import resolve

    try:
        route = (host, slug)
        payload = request.get_json(silent=True) or {}
        correction = (match_id, payload.get("expected_source_fingerprint"), payload.get("reason"))
        if request.method == "PATCH":
            result, status = accept_result(
                get_archive_storage(),
                g.admin_actor,
                route,
                event_document(payload),
                payload.get("expected_preview_fingerprint"),
                correction=correction,
                **event_approvals(payload),
            )
            return jsonify(result), status
        with SessionLocal.begin() as session:
            event = resolve(session, *route)
            if request.method == "GET":
                match = session.get(Match, match_id)
                if not match:
                    raise LookupError("Match unavailable.")
                source = session.get(SourceFile, match.source_file_id)
                data = json.loads(match.raw_json)
                from stats_queries import tournament_detail

                detail = tournament_detail(session, *route, match_id)
                return jsonify(
                    match=data,
                    fingerprint=source.file_sha256,
                    revision=event.revision,
                    detail=detail,
                    slot=correction_slot(session, event, data["tournament"]),
                )
            old, _ = correction_target(session, route, *correction)
            return jsonify(
                preview_result(
                    session, route, event_document(payload), old=old, **event_approvals(payload)
                )
            )
    except (ValueError, LookupError, TypeError, AttributeError) as error:
        return jsonify(error=str(error)), 400


@reviews_api.get("/api/admin/tournaments/<host>/<slug>/matches")
@require_admin
def event_results(host, slug):
    from models import Match, SourceFile
    from tournament_setup import resolve

    try:
        with SessionLocal.begin() as session:
            event = resolve(session, host, slug)
            rows = session.execute(
                select(Match.match_id, Match.match_label, SourceFile.archive_status)
                .join(SourceFile, SourceFile.source_file_id == Match.source_file_id)
                .where(Match.tournament_id == event.tournament_id)
                .order_by(Match.match_id.desc())
            )
            return jsonify([dict(id=key, label=name, archive=status) for key, name, status in rows])
    except (ValueError, LookupError) as error:
        return jsonify(error=str(error)), 400


@reviews_api.post("/api/admin/tournaments/<host>/<slug>/matches/<int:match_id>/withdraw")
@require_admin
def withdraw_event_result(host, slug, match_id):
    from tournament_entry import withdraw_last

    try:
        payload = request.get_json(silent=True) or {}
        with SessionLocal.begin() as session:
            result = withdraw_last(
                session,
                g.admin_actor,
                (host, slug),
                match_id,
                payload.get("expected_source_fingerprint"),
                payload.get("reason"),
            )
            return jsonify(result)
    except (ValueError, LookupError, TypeError, AttributeError) as error:
        return jsonify(error=str(error)), 400
