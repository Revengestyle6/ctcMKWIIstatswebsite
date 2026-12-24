"""Shared Gemini client, image preparation, and quota accounting."""

import base64
import io
import json
import os
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from math import ceil

import requests
from models import SubmissionRateLimit
from PIL import Image
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert

MODEL = "gemini-3.1-flash-lite"
MAX_IMAGE_BYTES = 1_500_000
MAX_IMAGE_SIDE = 2048


@dataclass(frozen=True)
class ImageExtraction:
    image: bytes
    instruction: str
    schema: dict
    read_rows: Callable[[dict], list[dict]]
    context: str | None = None


class ImportLimitReached(Exception):
    def __init__(self, retry_after_seconds: int | None = None):
        super().__init__()
        self.retry_after_seconds = retry_after_seconds


class InvalidGeminiResponse(ValueError):
    pass


def pilot_key(environment):
    if (
        environment in {"local", "test", "staging"}
        and os.getenv("RACE_IMAGE_IMPORT_ENABLED") == "true"
    ):
        return os.getenv("GEMINI_API_KEY", "").strip()
    return ""


def attempt_limits():
    return (
        max(1, int(os.getenv("RACE_IMAGE_REQUESTS_PER_MINUTE", "72"))),
        max(1, int(os.getenv("RACE_IMAGE_REQUESTS_PER_DAY", "200"))),
        max(1, int(os.getenv("RACE_IMAGE_REQUESTS_PER_USER_HOUR", "120"))),
    )


def parse_image(image_file, image_label):
    if image_file is None:
        raise ValueError(f"Choose a {image_label}.")
    image_bytes = image_file.read(MAX_IMAGE_BYTES + 1)
    if len(image_bytes) > MAX_IMAGE_BYTES:
        raise ValueError("The prepared image is too large. Choose a smaller image.")
    try:
        with Image.open(io.BytesIO(image_bytes), formats=["JPEG", "PNG", "WEBP"]) as image:
            if not 20 <= min(image.size) <= max(image.size) <= MAX_IMAGE_SIDE or getattr(
                image, "is_animated", False
            ):
                raise ValueError
            # Re-encode to strip metadata and enforce a single decoded frame.
            output = io.BytesIO()
            image = image.convert("RGB")
            image.info.clear()
            image.save(output, format="JPEG", quality=92)
    except (OSError, ValueError, Image.DecompressionBombError) as error:
        raise ValueError(f"Use a valid PNG, JPEG, or WebP {image_label}.") from error
    return output.getvalue()


def reserve_attempt(
    session, environment, admin_id, requests_per_minute, requests_per_day, user_per_hour
):
    day, minute, hour = session.execute(
        select(
            func.date_trunc("day", func.now(), "America/Los_Angeles"),
            func.date_trunc("minute", func.now(), "UTC"),
            func.date_trunc("hour", func.now(), "UTC"),
        )
    ).one()
    for scope, window, duration, limit in (
        ("day", day, timedelta(days=2), requests_per_day),
        ("minute", minute, timedelta(minutes=1), requests_per_minute),
        (f"user:{admin_id}", hour, timedelta(hours=1), user_per_hour),
    ):
        statement = insert(SubmissionRateLimit).values(
            network_key=f"race-image:{environment}:{scope}",
            window_started_at=window,
            request_count=1,
            expires_at=window + duration,
        )
        count = session.scalar(
            statement.on_conflict_do_update(
                index_elements=["network_key", "window_started_at"],
                set_={"request_count": SubmissionRateLimit.request_count + 1},
                where=SubmissionRateLimit.request_count < limit,
            ).returning(SubmissionRateLimit.request_count)
        )
        if count is None:
            if scope == "minute":
                remaining = (window + duration - datetime.now(timezone.utc)).total_seconds()
                raise ImportLimitReached(retry_after_seconds=max(1, ceil(remaining)))
            raise ImportLimitReached


def request_image(api_key, extraction):
    context = extraction.context
    parts = [{"text": context}] if context is not None else []
    parts.append(
        {
            "inlineData": {
                "mimeType": "image/jpeg",
                "data": base64.b64encode(extraction.image).decode("ascii"),
            }
        }
    )
    return requests.post(
        f"https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:generateContent",
        headers={"x-goog-api-key": api_key},
        json={
            "systemInstruction": {"parts": [{"text": extraction.instruction}]},
            "contents": [{"parts": parts}],
            "generationConfig": {
                "responseMimeType": "application/json",
                "responseJsonSchema": extraction.schema,
                "maxOutputTokens": 2048,
                "thinkingConfig": {"thinkingLevel": "MINIMAL"},
            },
        },
        timeout=(3, 18),
        allow_redirects=False,
    )


def response_rows(data, max_rows):
    candidate = data["candidates"][0]
    if candidate["finishReason"] != "STOP":
        raise ValueError
    parts = candidate["content"]["parts"]
    rows = json.loads("".join(part["text"] for part in parts if not part.get("thought")))["rows"]
    if not isinstance(rows, list) or len(rows) > max_rows:
        raise ValueError
    return rows
