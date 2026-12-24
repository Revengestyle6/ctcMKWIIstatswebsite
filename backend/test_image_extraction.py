import io
import json
import os
import unittest
from unittest.mock import patch

import test_support  # noqa: F401 - configure the test database before importing routes.
from admin_auth import AdminActor
from app import app
from image_extraction import ImportLimitReached, InvalidGeminiResponse
from PIL import Image
from race_results_image import read_results
from requests import Response, Timeout

PATH = "/api/admin/race-results-image"
ROSTER_PATH = "/api/admin/roster-image"
ROSTER = ["ベイ☆", "Δάφνη", "Guest"]


def provider_response(rows=(), status=200):
    response = Response()
    response.status_code = status
    response._content = json.dumps(
        {
            "candidates": [
                {
                    "finishReason": "STOP",
                    "content": {"parts": [{"text": json.dumps({"rows": list(rows)})}]},
                }
            ],
            "usageMetadata": {"promptTokenCount": 315},
        }
    ).encode()
    return response


class ImageExtractionTests(unittest.TestCase):
    def setUp(self):
        self.client = app.test_client()
        self.actor = AdminActor(7, "fixture-uid", "fixture@example.com", "admin")
        self.env = self.enterContext(
            patch.dict(
                os.environ,
                {
                    "APP_ENV": "test",
                    "RACE_IMAGE_IMPORT_ENABLED": "true",
                    "GEMINI_API_KEY": "fixture-api-key",
                },
            )
        )
        self.enterContext(patch("admin_auth.SessionLocal"))
        self.auth = self.enterContext(
            patch("admin_auth.authenticate_admin", return_value=self.actor)
        )
        self.enterContext(patch("routes.image_extraction.SessionLocal"))
        self.reserve = self.enterContext(patch("routes.image_extraction.reserve_attempt"))
        self.provider = self.enterContext(
            patch("image_extraction.requests.post", return_value=provider_response())
        )
        self.log = self.enterContext(patch("routes.image_extraction.log_event"))

    def post(self, valid_image=True, path=PATH):
        image = io.BytesIO()
        if valid_image:
            Image.new("RGB", (100, 100)).save(image, "PNG")
        data = {"image": (image, "screenshot.png")}
        image.seek(0)
        if path == PATH:
            data.update(roster=json.dumps(ROSTER), roomSize="10")
        return self.client.post(path, data=data)

    def test_requires_admin_and_enabled_pilot(self):
        self.auth.return_value = None
        self.assertEqual(self.post().status_code, 401)
        self.auth.return_value = self.actor
        self.env["APP_ENV"] = "production"
        self.assertEqual(self.client.get(PATH).json, {"enabled": False})
        self.assertEqual(self.post().status_code, 404)
        self.provider.assert_not_called()

    def test_sends_one_image_and_uses_printed_positions(self):
        self.provider.return_value = provider_response(
            [
                {"position": 3, "name": "ベイ★", "suggestions": [0]},
                {"position": None, "name": "Δάφνη", "suggestions": [1]},
                {"position": 7, "name": "Guest", "suggestions": []},
            ]
        )
        response = self.post()
        self.assertEqual(response.status_code, 200)
        self.assertEqual([row["position"] for row in response.json["rows"]], [3, None, 7])
        self.provider.assert_called_once()
        self.reserve.assert_called_once()
        url = self.provider.call_args.args[0]
        call = self.provider.call_args.kwargs
        self.assertTrue(url.endswith("/gemini-3.1-flash-lite:generateContent"))
        self.assertEqual(
            set(
                call["json"]["generationConfig"]["responseJsonSchema"]["properties"]["rows"][
                    "items"
                ]["required"]
            ),
            {"position", "name", "suggestions"},
        )
        self.assertEqual(call["headers"], {"x-goog-api-key": "fixture-api-key"})
        parts = call["json"]["contents"][0]["parts"]
        self.assertEqual(parts[1]["inlineData"]["mimeType"], "image/jpeg")
        self.assertEqual(json.loads(parts[0]["text"])["roster"][0], {"id": 0, "miiName": "ベイ☆"})
        self.assertEqual(self.log.call_args.args, ("race_image_gemini_attempt", "ok"))
        self.assertEqual(self.log.call_args.kwargs["promptTokenCount"], 315)
        self.assertNotIn("ベイ", str(self.log.call_args))

    def test_paid_usage_defaults_allow_more_than_one_full_match(self):
        for key in ("MINUTE", "DAY", "USER_HOUR"):
            self.env.pop(f"RACE_IMAGE_REQUESTS_PER_{key}", None)
        self.assertEqual(self.post().status_code, 200)
        self.assertEqual(self.reserve.call_args.args[3:], (72, 200, 120))

    def test_invalid_image_or_exhausted_app_quota_does_not_call_provider(self):
        self.assertEqual(self.post(valid_image=False).status_code, 400)
        self.reserve.assert_not_called()
        self.reserve.side_effect = ImportLimitReached
        self.assertEqual(self.post().status_code, 429)
        self.provider.assert_not_called()
        self.log.assert_called_once_with("race_image_quota_rejected", "app_quota")

    def test_provider_errors_are_degraded_and_logged(self):
        self.provider.return_value = provider_response(status=429)
        self.assertEqual(self.post().status_code, 429)
        self.assertEqual(self.log.call_args.args[-1], "provider_quota")
        self.provider.side_effect = Timeout
        self.assertEqual(self.post().status_code, 504)
        self.assertEqual(self.log.call_args.args[-1], "timeout")

    def test_minute_quota_returns_a_retry_delay_without_calling_gemini(self):
        self.reserve.side_effect = ImportLimitReached(retry_after_seconds=3)
        response = self.post()
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.json["retry_after_seconds"], 3)
        self.provider.assert_not_called()

    def test_rejects_unknown_suggestions_and_invalid_positions(self):
        row = {"position": 12, "name": "Guest", "suggestions": [2]}
        self.assertIsNone(read_results(provider_response([row]).json(), ROSTER, 10)[0]["position"])
        for change in ({"suggestions": [3]}, {"position": True}):
            with self.assertRaises(InvalidGeminiResponse):
                read_results(provider_response([{**row, **change}]).json(), ROSTER, 10)

    def test_extracts_roster_without_a_room_size_or_existing_players(self):
        rows = [
            {"friendCode": "0079-1058-5685", "miiName": "GAMT★Lion"},
            {"friendCode": "0392-5738-3057", "miiName": "ベイ  Δάφνη"},
            {"friendCode": "1895-7888-5340", "miiName": ""},
        ]
        self.provider.return_value = provider_response(rows)
        self.assertEqual(self.client.get(ROSTER_PATH).json, {"enabled": True})
        response = self.post(path=ROSTER_PATH)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json, {"rows": rows})
        self.reserve.assert_called_once()
        self.provider.assert_called_once()
        call = self.provider.call_args.kwargs["json"]
        parts = call["contents"][0]["parts"]
        self.assertEqual(len(parts), 1)
        self.assertEqual(parts[0]["inlineData"]["mimeType"], "image/jpeg")
        self.assertIn("Wiimmfi", call["systemInstruction"]["parts"][0]["text"])
        self.assertEqual(self.log.call_args.kwargs["import_type"], "roster")
        self.assertNotIn(rows[0]["friendCode"], str(self.log.call_args))

    def test_roster_images_share_the_pilot_access_and_quota(self):
        self.auth.return_value = None
        self.assertEqual(self.client.get(ROSTER_PATH).status_code, 401)
        self.assertEqual(self.post(path=ROSTER_PATH).status_code, 401)
        self.auth.return_value = self.actor
        self.env["RACE_IMAGE_IMPORT_ENABLED"] = "false"
        self.assertEqual(self.client.get(ROSTER_PATH).json, {"enabled": False})
        self.assertEqual(self.post(path=ROSTER_PATH).status_code, 404)
        self.env["RACE_IMAGE_IMPORT_ENABLED"] = "true"
        self.assertEqual(self.post(valid_image=False, path=ROSTER_PATH).status_code, 400)
        self.reserve.assert_not_called()
        self.reserve.side_effect = ImportLimitReached(retry_after_seconds=5)
        response = self.post(path=ROSTER_PATH)
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.json["retry_after_seconds"], 5)
        self.assertIn("paste the roster", response.json["error"])
        self.provider.assert_not_called()

    def test_rejects_malformed_transcriptions(self):
        for row in (
            {"friendCode": "079-1058-5685", "miiName": "Player"},
            {"friendCode": "0079-1058-5685", "miiName": "Player\tOther"},
            {"friendCode": "0079-1058-5685", "miiName": None},
        ):
            with self.subTest(row=row):
                self.provider.return_value = provider_response([row])
                response = self.post(path=ROSTER_PATH)
                self.assertEqual(response.status_code, 502)
                self.assertIn("paste the roster", response.json["error"])


if __name__ == "__main__":
    unittest.main()
