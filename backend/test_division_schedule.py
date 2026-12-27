import os
import tempfile
import unittest
from collections import Counter, defaultdict
from pathlib import Path
from unittest.mock import patch

from test_support import PostgreSQLTestDatabase, configure_test_environment

configure_test_environment()

from app import app  # noqa: E402
from archive_storage import LocalArchiveStorage  # noqa: E402
from import_json_to_db import import_editor_match  # noqa: E402
from match_management import delete_match_from_database  # noqa: E402
from match_upload import prepare_upload_document  # noqa: E402
from models import (  # noqa: E402
    AdminUser,
    Division,
    Match,
    Season,
    SourceFile,
    Team,
    TeamSeasonEntry,
)
from review_queue import create_submission  # noqa: E402
from schedule_format import (  # noqa: E402
    CONFERENCES,
    PAIRED,
    generate_schedule,
    reconstruct_schedule,
    validate_generated_hosting,
    validate_schedule,
)


class ScheduleFormatTests(unittest.TestCase):
    def test_generated_hosts_balance_repeat_and_cross_conference_fixtures(self):
        formats = [(PAIRED, dict.fromkeys(range(1, size + 1))) for size in (2, 6, 7, 8)] + [
            (CONFERENCES, {entry: entry // 4 for entry in range(8, 16)})
        ]
        cross_hosts = defaultdict(set)
        for format_code, roster in formats:
            for seed in range(24):
                with self.subTest(format=format_code, entries=len(roster), seed=seed):
                    document = generate_schedule(format_code, roster, seed)
                    self.assertEqual(
                        document,
                        generate_schedule(format_code, dict(reversed(roster.items())), seed),
                    )
                    hosts = Counter()
                    visitors = Counter()
                    rematch_hosts = defaultdict(list)
                    cross_counts = Counter()
                    for week in document["weeks"]:
                        for fixture in week["fixtures"]:
                            self.assertTrue(fixture["sides_known"])
                            home, away = fixture["teams"]
                            hosts[home] += 1
                            visitors[away] += 1
                            pair = tuple(sorted((home, away)))
                            if roster[home] == roster[away]:
                                rematch_hosts[pair].append(home)
                            else:
                                cross_hosts[pair].add(home)
                                cross_counts[home] += 1
                    self.assertEqual(hosts, visitors)
                    for pair, actual_hosts in rematch_hosts.items():
                        self.assertEqual(tuple(sorted(actual_hosts)), pair)
                    if format_code == CONFERENCES:
                        self.assertEqual(cross_counts, Counter(dict.fromkeys(roster, 2)))
        self.assertEqual(len(cross_hosts), 16)
        self.assertTrue(all(hosts == set(pair) for pair, hosts in cross_hosts.items()))

    def test_hosting_validation_rejects_missing_sides_and_unbalanced_edits(self):
        roster = {entry: entry // 4 for entry in range(8, 16)}
        document = generate_schedule(CONFERENCES, roster, 0)
        fixture = document["weeks"][1]["fixtures"][0]
        fixture["teams"].reverse()
        document, _ = validate_schedule(document, roster, True)
        with self.assertRaisesRegex(ValueError, "must host half"):
            validate_generated_hosting(document)
        document["weeks"][1]["fixtures"][0]["sides_known"] = False
        with self.assertRaisesRegex(ValueError, "needs a home and away team"):
            validate_generated_hosting(document)

    def test_seeded_draws_round_trip_through_historical_reconstruction(self):
        formats = [(PAIRED, dict.fromkeys(range(1, size + 1))) for size in (2, 6, 7, 8)] + [
            (CONFERENCES, {i: i // 4 for i in range(8, 16)})
        ]
        for format_code, roster in formats:
            with self.subTest(format=format_code, entries=len(roster)):
                for seed in (0, 351, 4294967295):
                    document = generate_schedule(format_code, roster, seed)
                    self.assertEqual(document, generate_schedule(format_code, roster, seed))
                    self.assertTrue(
                        validate_schedule(document, roster, format_code == CONFERENCES)[1]
                    )
                    fixtures = [
                        fixture for week in document["weeks"] for fixture in week["fixtures"]
                    ]
                    history = reconstruct_schedule(roster, format_code == CONFERENCES, fixtures[1:])
                    self.assertTrue(
                        validate_schedule(history, roster, format_code == CONFERENCES)[1]
                    )
                    self.assertTrue(
                        any(
                            fixture["id"] == fixtures[0]["id"]
                            and not fixture["sides_known"]
                            and fixture["evidence"] == "inferred"
                            for week in history["weeks"]
                            for fixture in week["fixtures"]
                        )
                    )

    def test_reconstruction_reports_repeated_team_at_number(self):
        with self.assertRaisesRegex(ValueError, "Match #22 repeats a team at M1"):
            reconstruct_schedule(
                dict.fromkeys((1, 2, 3)),
                False,
                [
                    {"id": 11, "number": 1, "teams": [1, 2]},
                    {"id": 22, "number": 1, "teams": [1, 3]},
                ],
            )


class DivisionScheduleWorkflowTests(unittest.TestCase):
    scope = {"league": "ctc", "season": "s20", "division": "d1"}
    headers = {"X-Dev-Admin-Email": "schedule@example.com"}

    def setUp(self):
        database = PostgreSQLTestDatabase()
        self.addCleanup(database.close)
        self.sessions = database.SessionLocal
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.storage = LocalArchiveStorage(Path(directory.name))
        self.enterContext(patch.dict(os.environ, {"ALLOW_DEV_AUTH": "true"}))
        self.enterContext(patch("admin_auth.SessionLocal", self.sessions))
        self.enterContext(patch("stats_db.SessionLocal", self.sessions))
        self.enterContext(patch("routes.schedules.get_archive_storage", return_value=self.storage))
        self.client = app.test_client()

        with self.sessions.begin() as session:
            owner = AdminUser(
                email=self.headers["X-Dev-Admin-Email"],
                normalized_email=self.headers["X-Dev-Admin-Email"],
                role="owner",
                status="active",
            )
            season = Season(league_code="ctc", season_code="s20", name="CTC Season 20")
            session.add_all([owner, season])
            session.flush()
            division = Division(
                season_id=season.season_id, division_code="d1", division_name="Division 1"
            )
            session.add(division)
            session.flush()
            self.tags = {}
            for tag in ("A", "B", "C"):
                team = Team(canonical_name=f"Team {tag}", canonical_tag=tag)
                session.add(team)
                session.flush()
                entry = TeamSeasonEntry(
                    team_id=team.team_id,
                    season_id=season.season_id,
                    division_id=division.division_id,
                    display_name=f"Team {tag}",
                    clan_tag=tag,
                )
                session.add(entry)
                session.flush()
                self.tags[entry.team_season_entry_id] = tag

    def admin(self, action, **fields):
        return self.client.post(
            "/api/admin/schedule",
            headers=self.headers,
            json={**self.scope, "action": action, **fields},
        )

    def public(self):
        return self.client.get("/api/schedule", query_string=self.scope).get_json()

    def publish_draw(self):
        draft = self.admin("generate").get_json()["schedule"]
        response = self.admin("publish", draft=draft, revision=0)
        self.assertEqual(response.status_code, 200, response.get_json())
        return response.get_json()["schedule"]

    def match_data(self, fixture):
        return {
            **self.scope,
            "match_type": "regular",
            "match_number": fixture["number"],
            "result_type": "free_win",
            "format": "5v5",
            "races_played": 0,
            "tracks": [],
            "rxx": [],
            "teams": {
                self.tags[entry]: {"total_score": 150 if index == 0 else 0}
                for index, entry in enumerate(fixture["teams"])
            },
        }

    def record_match(self, match_data):
        document = prepare_upload_document(match_data)
        with self.sessions.begin() as session:
            return import_editor_match(
                session,
                match_data,
                source_path=document.source_path,
                source_filename=document.filename,
                file_sha256=document.fingerprint,
            )

    def test_draft_publication_and_live_fixture_result(self):
        denied = self.client.get("/api/admin/schedule", query_string=self.scope)
        self.assertEqual(denied.status_code, 401)
        draft = self.admin("generate").get_json()["schedule"]
        saved = self.admin("save", draft=draft, revision=0)
        self.assertEqual(saved.status_code, 200, saved.get_json())
        self.assertIsNone(self.public()["schedule"])

        self.assertEqual(self.admin("publish", draft=draft, revision=0).status_code, 409)
        published = self.admin("publish", draft=draft, revision=1)
        self.assertEqual(published.status_code, 200, published.get_json())
        fixture = draft["weeks"][0]["fixtures"][0]
        match_data = self.match_data(fixture)
        match = self.record_match(match_data)
        result = self.public()["results"][fixture["id"]]
        self.assertEqual(result["id"], match.match_id)
        with self.assertRaisesRegex(ValueError, r"already has a result for .*, .*"):
            self.record_match({**match_data, "match_label": "Another result"})

        off_schedule = {**match_data, "match_number": 7}
        preview = self.client.post("/api/matches/preview", json={"match": off_schedule})
        self.assertEqual(preview.status_code, 400, preview.get_json())
        self.assertEqual(
            preview.get_json()["error"],
            "M7 is unavailable for these teams on the published schedule.",
        )
        with self.assertRaisesRegex(ValueError, "unavailable for these teams"):
            self.record_match(off_schedule)

        draft["weeks"][0]["start_date"] = "2027-01-04"
        self.assertEqual(self.admin("save", draft=draft, revision=2).status_code, 200)
        self.assertIsNone(self.public()["schedule"]["weeks"][0]["start_date"])

        fixture["id"] = "replacement"
        self.assertEqual(self.admin("publish", draft=draft, revision=3).status_code, 409)
        with self.sessions.begin() as session:
            delete_match_from_database(session, match.match_id, None, match.match_label)
        self.assertEqual(self.public()["results"], {})
        self.assertEqual(self.admin("publish", draft=draft, revision=3).status_code, 200)
        self.assertEqual(self.public()["schedule"]["weeks"][0]["start_date"], "2027-01-04")

    def test_generated_draw_requires_known_hosts_before_publication(self):
        draft = self.admin("generate").get_json()["schedule"]
        draft["weeks"][0]["fixtures"][0]["sides_known"] = False
        response = self.admin("publish", draft=draft, revision=0)
        self.assertEqual(response.status_code, 400, response.get_json())
        self.assertIn("needs a home and away team", response.get_json()["error"])
        self.assertIsNone(self.public()["schedule"])

    def test_drop_award_keeps_pending_results_and_promotes_accepted_archive(self):
        schedule = self.publish_draw()
        fixture = schedule["weeks"][0]["fixtures"][0]
        entry, opponent = fixture["teams"]
        with self.sessions.begin() as session:
            queued = create_submission(
                session,
                self.storage,
                self.match_data(fixture),
                original_filename="pending.json",
                warnings_acknowledged=True,
                network_identifier="test",
                enforce_network_rate_limit=False,
            )
        endpoint = f"/api/admin/team-season-entries/{entry}/schedule-awards"
        status = self.client.patch(
            f"/api/admin/team-season-entries/{entry}/status",
            headers=self.headers,
            json={"status": "dropped"},
        )
        self.assertEqual(status.status_code, 200, status.get_json())
        preview = self.client.get(endpoint, headers=self.headers).get_json()
        pending = next(item for item in preview["fixtures"] if item["fixture"] == fixture["id"])
        self.assertTrue(pending["pending"])
        approved = next(item for item in preview["fixtures"] if not item["pending"])
        selection = {
            "revision": preview["revision"],
            "approved": {approved["fixture"]: approved["fingerprint"]},
        }
        response = self.client.post(endpoint, headers=self.headers, json=selection)
        self.assertEqual(response.status_code, 201, response.get_json())
        award = response.get_json()["awards"][0]
        self.assertEqual(award["archive_status"], "complete")
        self.assertEqual(
            self.client.post(endpoint, headers=self.headers, json=selection).status_code, 409
        )
        with self.sessions() as session:
            match = session.get(Match, award["match_id"])
            source = session.get(SourceFile, match.source_file_id)
            self.assertIn(
                f"Scheduled match {approved['fixture']}:".encode(),
                self.storage.read(source.storage_object_key),
            )
            self.assertEqual(session.get(type(queued), queued.submission_id).status, "pending")
            self.assertEqual(session.get(TeamSeasonEntry, opponent).competition_status, "active")
        self.assertIn(approved["fixture"], self.public()["results"])
        self.assertNotIn(pending["fixture"], self.public()["results"])

    def test_partial_published_schedule_rejects_unlisted_fixtures(self):
        draft = self.admin("generate").get_json()["schedule"]
        draft["origin"] = "historical"
        week = draft["weeks"][0]
        fixture = week["fixtures"][0]
        bye = week["byes"][0]
        week["fixtures"] = []
        response = self.admin("publish", draft=draft, revision=0)
        self.assertEqual(response.status_code, 200, response.get_json())
        self.assertFalse(self.public()["complete"])
        for teams in (fixture["teams"], [bye["entry"], fixture["teams"][0]]):
            match_data = self.match_data({**fixture, "teams": teams})
            with self.subTest(teams=teams):
                with (
                    self.assertRaisesRegex(ValueError, "unavailable for these teams"),
                    self.sessions.begin() as session,
                ):
                    create_submission(
                        session,
                        self.storage,
                        match_data,
                        original_filename="match.json",
                        warnings_acknowledged=True,
                        network_identifier="test",
                        enforce_network_rate_limit=False,
                    )
                with self.assertRaisesRegex(ValueError, "unavailable for these teams"):
                    self.record_match(match_data)

    def test_one_team_cannot_reuse_a_match_number_without_a_published_schedule(self):
        first, second, third = self.tags
        match = self.record_match(self.match_data({"number": 3, "teams": [first, second]}))
        context = self.client.get(
            "/api/schedule", query_string={**self.scope, "include_match_numbers": "1"}
        ).get_json()
        self.assertIsNone(context["schedule"])
        self.assertEqual(
            context["recorded_matches"],
            [{"id": match.match_id, "number": 3, "teams": [first, second]}],
        )
        conflicting = self.match_data({"number": 3, "teams": [first, third]})
        error = rf"M3 already has a result for {self.tags[first]} \(match #{match.match_id}\)"
        with self.assertRaisesRegex(ValueError, error):
            self.record_match(conflicting)
        with self.assertRaisesRegex(ValueError, error), self.sessions.begin() as session:
            create_submission(
                session,
                self.storage,
                conflicting,
                original_filename="match.json",
                warnings_acknowledged=True,
                network_identifier="test",
                enforce_network_rate_limit=False,
            )
        self.assertEqual(self.record_match({**conflicting, "match_number": 4}).match_number, 4)
