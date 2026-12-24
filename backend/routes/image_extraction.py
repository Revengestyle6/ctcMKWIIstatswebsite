import io
import json
import os
import re
import time

import requests
from admin_auth import SessionLocal, require_admin
from database import app_environment
from flask import g, jsonify, request
from image_extraction import (
    MAX_IMAGE_BYTES,
    MODEL,
    ImportLimitReached,
    InvalidGeminiResponse,
    attempt_limits,
    pilot_key,
    request_image,
    reserve_attempt,
)
from werkzeug.exceptions import RequestEntityTooLarge
from werkzeug.formparser import parse_form_data


@require_admin
def import_availability():
    return jsonify(enabled=bool(pilot_key(app_environment())))


def import_image(prepare, *, image_label, fallback, import_type=None):
    environment = app_environment()
    key = pilot_key(environment)
    if not key:
        return jsonify(error="Image import is unavailable."), 404
    provider_error = f"Image recognition is temporarily unavailable. You can {fallback}."
    quota_error = f"Image import has reached its usage limit. Try again later or {fallback}."
    log_context = {"import_type": import_type} if import_type else {}
    if request.mimetype != "multipart/form-data":
        return jsonify(error=f"Choose a {image_label}."), 400
    try:
        _, fields, files = parse_form_data(
            request.environ,
            stream_factory=lambda **_: io.BytesIO(),
            max_content_length=MAX_IMAGE_BYTES + 24_000,
            max_form_memory_size=128_000,
            max_form_parts=3,
        )
        try:
            extraction = prepare(files.get("image"), fields)
        finally:
            for _, uploaded_file in files.items(multi=True):
                uploaded_file.close()
    except RequestEntityTooLarge:
        return jsonify(error="The prepared image is too large. Choose a smaller image."), 413
    except ValueError as error:
        return jsonify(error=str(error)), 400

    try:
        with SessionLocal.begin() as session:
            reserve_attempt(
                session,
                environment,
                g.admin_actor.admin_user_id,
                *attempt_limits(),
            )
    except ImportLimitReached as error:
        log_event("race_image_quota_rejected", "app_quota", **log_context)
        return jsonify(error=quota_error, retry_after_seconds=error.retry_after_seconds), 429

    started = time.monotonic()
    outcome = "error"
    status = None
    usage = {}
    try:
        response = request_image(key, extraction)
        status = response.status_code
        if status == 429:
            outcome = "provider_quota"
            return jsonify(error=quota_error), 429
        if status != 200:
            outcome = "provider_error"
            return jsonify(error=provider_error), 502
        data = response.json()
        if isinstance(data, dict) and isinstance(data.get("usageMetadata"), dict):
            usage = {
                key: data["usageMetadata"][key]
                for key in (
                    "promptTokenCount",
                    "candidatesTokenCount",
                    "thoughtsTokenCount",
                    "totalTokenCount",
                )
                if type(data["usageMetadata"].get(key)) is int
            }
        rows = extraction.read_rows(data)
        outcome = "ok" if rows else "no_rows"
        return jsonify(rows=rows)
    except requests.Timeout:
        outcome = "timeout"
        return jsonify(error=provider_error), 504
    except (InvalidGeminiResponse, requests.exceptions.JSONDecodeError):
        outcome = "invalid_response"
        return jsonify(
            error=f"The image could not be read. Try a clearer image or {fallback}."
        ), 502
    except requests.RequestException:
        outcome = "network_error"
        return jsonify(error=provider_error), 502
    finally:
        log_event(
            "race_image_gemini_attempt",
            outcome,
            model=MODEL,
            provider_status=status,
            duration_ms=round((time.monotonic() - started) * 1000),
            **log_context,
            **usage,
        )


def log_event(event, outcome, **metadata):
    entry = {"event": event, "outcome": outcome, **metadata}
    if re.fullmatch(r"[a-fA-F0-9-]{36}", g.request_id):
        entry["request_id"] = g.request_id
    trace = request.headers.get("X-Cloud-Trace-Context", "").partition("/")[0]
    project = os.getenv("GOOGLE_CLOUD_PROJECT") or os.getenv("FIREBASE_PROJECT_ID")
    if project and re.fullmatch(r"[a-f0-9]{32}", trace):
        entry["logging.googleapis.com/trace"] = f"projects/{project}/traces/{trace}"
    print(json.dumps(entry), flush=True)
