# ruff: noqa: E402
import unittest
from unittest.mock import patch

from test_support import configure_test_environment

configure_test_environment()

import app
from competition_scope import validate_league_match
from import_json_to_db import detect_new_entries, import_editor_match
from review_queue import validate_submission


class LeagueScopeTests(unittest.TestCase):
    def setUp(self):
        self.client = app.app.test_client()

    def test_explicit_tournament_never_uses_league_defaults(self):
        for path in (
            "/api/seasons?tournament=ctwc",
            "/api/matches?league=ctc&tournament=ctwc&season=s2&division=d1",
            "/api/matches/7?league=gsc&tournament=ctwc",
            "/api/players/1/overview?tournament=",
            "/api/player-directory?all_scopes=true&tournament_id=3",
            "/api/standings?league=ctc&tournament_slug=unknown",
            "/api/schedule?league=ctc&tournament=ctwc",
            "/api/admin/matches/7/management?tournament=ctwc",
            "/api/matches?league=gsc&league=ctc",
            "/api/matches?league=ctwc",
            "/api/matches?league=",
        ):
            with self.subTest(path=path):
                response = self.client.get(path)
                self.assertEqual(response.status_code, 400)
                self.assertIn("error", response.get_json())

    def test_default_league_and_explicit_match_host(self):
        with patch.object(app.stats, "list_seasons", return_value=[]) as seasons:
            self.assertEqual(self.client.get("/api/seasons").status_code, 200)
            seasons.assert_called_once_with(league_code="ctc")
        with patch.object(app.stats, "get_match_detail", return_value={}) as detail:
            self.client.get("/api/matches/5?league=GSC")
            detail.assert_called_once_with(5, league_code="gsc", season=None, division=None)

    def test_reject_tournament_writes_before_review_or_import(self):
        match = {"league": "ctc", "season": "s1", "division": "d1", "tournament": "ctwc"}
        for payload in (match, {"match": match}, {"tournament": "ctwc", "match": {}}):
            response = self.client.post("/api/matches/preview", json=payload)
            self.assertEqual(response.status_code, 400)
            self.assertIn("Tournament", response.get_json()["error"])
        with self.assertRaisesRegex(ValueError, "Tournament"):
            validate_submission(None, match)
        with self.assertRaisesRegex(ValueError, "Tournament"):
            detect_new_entries(None, match)
        with self.assertRaisesRegex(ValueError, "Tournament"):
            import_editor_match(None, match, source_path="", source_filename="", file_sha256="")

    def test_conflicting_host_blocks_editor_and_queue(self):
        payload = {"match": {"league": "gsc", "season": "s1", "division": "d1"}}
        for path in ("/api/matches/preview", "/api/review-submissions"):
            with self.subTest(path=path):
                response = self.client.post(path + "?league=ctc", json=payload)
                self.assertEqual(response.status_code, 400)
                self.assertIn("league", response.get_json()["error"])

    def test_review_envelope_and_empty_selection_are_rejected(self):
        for key in ("tournament", "tournament_id", "tournament_slug"):
            response = self.client.post(
                "/api/review-submissions", json={key: "", "match": {"league": "ctc"}}
            )
            self.assertEqual(response.status_code, 400)
            self.assertIn("Tournament", response.get_json()["error"])

    def test_archive_host_must_agree_with_document(self):
        validate_league_match({}, expected_league="gsc")
        with self.assertRaisesRegex(ValueError, "League"):
            validate_league_match({"league": ""})
        with self.assertRaisesRegex(ValueError, "league"):
            validate_league_match({"league": "ctc"}, expected_league="gsc")
