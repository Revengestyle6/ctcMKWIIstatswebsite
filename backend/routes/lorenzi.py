import base64
import io
import json
import re
import struct
from urllib.parse import quote, urlencode

import requests
from flask import Blueprint, Response, jsonify, request
from PIL import Image, ImageOps, UnidentifiedImageError
from werkzeug.exceptions import RequestEntityTooLarge
from werkzeug.formparser import parse_form_data

lorenzi_api = Blueprint("lorenzi", __name__)
LEGACY_URL = "https://gb.hlorenzi.com/table.png"
V2_URL = "https://gb2.hlorenzi.com/table.png"
MAX_BACKGROUND_BYTES = 4 * 1024 * 1024
MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_TABLE_BYTES = 24_000
LEGACY_URL_LIMIT = 8_000
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
FONT_ROLES = ("headerFont", "teamNameFont", "teamScoreFont", "playerNameFont", "playerScoreFont")
FONTS = {"Roboto": 700, "Rubik Mono One": 400}
BOOLEAN_STYLES = {
    "showDate",
    "useRankingIcons",
    "showTeamRankings",
    "showBkgPolkaDots",
    "invertColors",
}
COLOR_STYLES = {"baseTextColor", "bkgColor"}


def _background_source(file):
    try:
        with Image.open(file.stream, formats=["PNG", "JPEG", "WEBP"]) as original:
            if original.width * original.height > 20_000_000:
                raise ValueError("Choose a background image with fewer than 20 megapixels.")
            background = ImageOps.exif_transpose(original).convert("RGB")
            background.thumbnail((1200, 800))
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError) as error:
        raise ValueError("Choose a valid PNG, JPEG, or WebP background image.") from error
    for quality in (82, 65, 45, 30, 20):
        output = io.BytesIO()
        background.save(output, format="JPEG", quality=quality, optimize=True)
        if output.tell() <= 52_000:
            encoded = base64.b64encode(output.getvalue()).decode("ascii")
            return f"data:image/jpeg;base64,{encoded}"
    raise ValueError("This background is too detailed. Choose a smaller image.")


def _v2_options(payload, background):
    resolution = payload.get("resolutionScale", 1)
    if type(resolution) is not int or resolution not in (1, 2):
        raise ValueError("Choose 1× or 2× resolution.")
    submitted = payload.get("style", {})
    if not isinstance(submitted, dict) or submitted.keys() - (
        BOOLEAN_STYLES | COLOR_STYLES | {"font", "bkgOpacity"}
    ):
        raise ValueError("Unsupported Lorenzi style settings.")
    style = {}
    for key, value in submitted.items():
        if key in BOOLEAN_STYLES and type(value) is bool:
            style[key] = value
        elif (
            key in COLOR_STYLES
            and isinstance(value, str)
            and re.fullmatch(r"#[0-9A-Fa-f]{6}", value)
        ):
            style[key] = value
        elif key == "font" and isinstance(value, str) and value in FONTS:
            style.update({role: {"name": value, "weight": FONTS[value]} for role in FONT_ROLES})
        elif key == "bkgOpacity" and type(value) in (int, float) and 0 <= value <= 1:
            style[key] = value
        else:
            raise ValueError("Invalid Lorenzi style setting.")
    if background is not None:
        style["bkgSrc"] = _background_source(background)
    return {"data": payload["data"], "resolutionScale": resolution, "style": style}


def _upstream_request(payload, background):
    if not isinstance(payload, dict):
        raise ValueError("Provide table settings and score data.")
    data = payload.get("data")
    if not isinstance(data, str) or not data.strip():
        raise ValueError("Enter scores before generating a Lorenzi table.")
    if len(data.encode("utf-8")) > MAX_TABLE_BYTES:
        raise ValueError("This table is too large. Try grouping scores by GP.")
    renderer = payload.get("renderer")
    if renderer == "v2":
        return "POST", V2_URL, {"json": _v2_options(payload, background)}
    if renderer != "legacy" or background is not None:
        raise ValueError("Choose a supported Lorenzi renderer for these settings.")
    url = f"{LEGACY_URL}?{urlencode({'data': data}, quote_via=quote)}"
    if len(url) > LEGACY_URL_LIMIT:
        raise ValueError("This Legacy table is too large. Choose Per GP or V2.")
    return "GET", url, {}


def _read_png(response):
    if (
        response.status_code != 200
        or response.headers.get("Content-Type", "").split(";")[0] != "image/png"
    ):
        raise ValueError("Lorenzi could not render this table.")
    data = bytearray()
    for chunk in response.iter_content(chunk_size=64 * 1024):
        data.extend(chunk)
        if len(data) > MAX_IMAGE_BYTES:
            raise ValueError("Lorenzi returned a table image that is too large.")
    if len(data) < 24 or not data.startswith(PNG_SIGNATURE) or data[12:16] != b"IHDR":
        raise ValueError("Lorenzi did not return a valid PNG.")
    width, height = struct.unpack_from(">II", data, 16)
    if not width or not height or width * height > 32_000_000:
        raise ValueError("Lorenzi returned an unsupported image size.")
    return bytes(data)


@lorenzi_api.post("/api/matches/lorenzi-table")
def render_lorenzi_table():
    try:
        _, fields, files = parse_form_data(
            request.environ,
            stream_factory=lambda **_: io.BytesIO(),
            max_content_length=MAX_BACKGROUND_BYTES + 128_000,
            max_form_memory_size=128_000,
            max_form_parts=2,
        )
        try:
            payload = json.loads(fields.get("settings", "null"))
            background = files.get("background")
            if background and background.stream.getbuffer().nbytes > MAX_BACKGROUND_BYTES:
                raise RequestEntityTooLarge()
            method, url, options = _upstream_request(payload, background)
        finally:
            for _, file in files.items(multi=True):
                file.close()
    except RequestEntityTooLarge:
        return jsonify(error="Choose a background image under 4 MB."), 413
    except (json.JSONDecodeError, UnicodeEncodeError):
        return jsonify(error="Invalid Lorenzi table settings."), 400
    except ValueError as error:
        return jsonify(error=str(error)), 400

    try:
        with requests.request(
            method, url, **options, allow_redirects=False, stream=True, timeout=(4, 12)
        ) as upstream:
            if upstream.status_code == 429:
                return jsonify(error="Lorenzi is busy. Try again in a moment."), 429
            png = _read_png(upstream)
    except requests.Timeout:
        return jsonify(error="Lorenzi took too long to respond. Try again."), 504
    except requests.RequestException:
        return jsonify(error="Lorenzi is temporarily unavailable. Try again."), 502
    except ValueError as error:
        return jsonify(error=str(error)), 502
    return Response(png, mimetype="image/png", headers={"Cache-Control": "no-store"})
