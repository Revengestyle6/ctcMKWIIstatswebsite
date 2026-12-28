# ruff: noqa: E402

import unittest
from contextlib import nullcontext
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from test_support import configure_test_environment

configure_test_environment()

import admin_auth
import app as app_module
import routes.admin as admin_routes
from database_health import build_database_health
from database_health_reviews import set_issue_review
from models import (
    Division,
    Match,
    MatchPlayer,
    MatchTeam,
    Player,
    PlayerAlias,
    PlayerFriendCode,
    PlayerSeasonEntry,
    Season,
    SourceFile,
    Team,
    TeamLeagueIdentity,
    TeamSeasonEntry,
    Track,
)
from test_support import PostgreSQLTestDatabase


class DatabaseHealthTests(unittest.TestCase):
    def setUp(self):
        self.database = PostgreSQLTestDatabase()
        self.session = self.database.SessionLocal()

    def tearDown(self):
        self.session.close()
        self.database.close()

    def test_season_team_tag_conflict_identifies_both_canonical_teams(self):
        season = Season(
            league_code="gsc", season_code="s15", season_number=15, name="GSC Season 15"
        )
        registered = Team(canonical_name="Dinner with JayZ", canonical_tag="JαyZ")
        duplicate = Team(canonical_name="JαyZ", canonical_tag="JαyZ")
        self.session.add_all((season, registered, duplicate))
        self.session.flush()
        division = Division(
            season_id=season.season_id, division_code="d3", division_name="Division 3"
        )
        self.session.add(division)
        self.session.flush()
        entry = TeamSeasonEntry(
            team_id=registered.team_id,
            season_id=season.season_id,
            division_id=division.division_id,
            display_name="Dinner with JayZ",
            clan_tag="JαyZ",
        )
        identity = TeamLeagueIdentity(team_id=duplicate.team_id, league_code="gsc", tag="JαyZ")
        self.session.add_all((entry, identity))
        self.session.commit()
        report = build_database_health(self.session, include_archive=False)
        conflict = next((issue for issue in report["issues"] if issue["category"] == "teams"), None)
        self.assertIsNotNone(conflict)
        self.assertEqual(
            conflict["key"],
            f"team-identity-conflict:{entry.team_season_entry_id}:{identity.team_league_identity_id}",
        )
        self.assertEqual(conflict["severity"], "warning")
        self.assertFalse(conflict["dismissible"])
        self.assertEqual(
            {entity["id"] for entity in conflict["entities"]},
            {registered.team_id, duplicate.team_id},
        )
        self.assertIn("GSC S15 D3", conflict["detail"])
        self.assertIn("JαyZ", conflict["detail"])
        identity.team_id = registered.team_id
        self.session.commit()
        repaired = build_database_health(self.session, include_archive=False)
        self.assertFalse(any(issue["category"] == "teams" for issue in repaired["issues"]))

    def test_team_tag_conflicts_require_exact_case_and_stay_within_league(self):
        season = Season(
            league_code="gsc", season_code="s16", season_number=16, name="GSC Season 16"
        )
        registered = Team(canonical_name="Zero Tolerance", canonical_tag="ZΣ")
        other = Team(canonical_name="Other Team", canonical_tag="OT")
        self.session.add_all((season, registered, other))
        self.session.flush()
        division = Division(
            season_id=season.season_id, division_code="d2", division_name="Division 2"
        )
        self.session.add(division)
        self.session.flush()
        self.session.add_all(
            (
                TeamSeasonEntry(
                    team_id=registered.team_id,
                    season_id=season.season_id,
                    division_id=division.division_id,
                    display_name="Zero Tolerance",
                    clan_tag="ZΣ",
                ),
                TeamLeagueIdentity(team_id=other.team_id, league_code="ctc", tag="ZΣ"),
                TeamLeagueIdentity(team_id=registered.team_id, league_code="gsc", tag="zσ"),
            )
        )
        self.session.commit()
        report = build_database_health(self.session, include_archive=False)
        self.assertFalse(any(issue["category"] == "teams" for issue in report["issues"]))
        self.session.query(TeamLeagueIdentity).filter_by(
            league_code="gsc"
        ).one().team_id = other.team_id
        self.session.commit()
        report = build_database_health(self.session, include_archive=False)
        self.assertFalse(any(issue["category"] == "teams" for issue in report["issues"]))
        self.session.query(TeamLeagueIdentity).filter_by(league_code="gsc").one().tag = "ZΣ"
        self.session.commit()
        report = build_database_health(self.session, include_archive=False)
        conflicts = [issue for issue in report["issues"] if issue["category"] == "teams"]
        self.assertEqual(len(conflicts), 1)

    def test_report_counts_records_and_surfaces_duplicate_catalog_names(self):
        first_player = Player(canonical_name="Example")
        second_player = Player(canonical_name=" example ")
        self.session.add_all(
            [
                Track(canonical_name="Test Track"),
                Track(canonical_name="Test-Track"),
                first_player,
                second_player,
            ]
        )
        self.session.flush()
        self.session.add_all(
            [
                PlayerAlias(
                    player_id=first_player.player_id,
                    alias_type="mkc_name",
                    alias_value="MKC Example One",
                ),
                PlayerAlias(
                    player_id=second_player.player_id,
                    alias_type="mkc_name",
                    alias_value="MKC Example Two",
                ),
            ]
        )
        self.session.commit()

        report = build_database_health(self.session, include_archive=False)

        self.assertEqual(report["database"]["backend"], "postgresql")
        self.assertEqual(report["database"]["connection_status"], "ok")
        self.assertEqual(report["database"]["integrity"]["physical"]["status"], "not_run")
        self.assertEqual(report["database"]["integrity"]["foreign_keys"]["unvalidated"], 0)
        self.assertEqual(report["counts"]["tracks"], 2)
        self.assertEqual(report["counts"]["players"], 2)
        self.assertEqual(report["status"], "warning")
        issue_keys = {issue["key"] for issue in report["issues"]}
        self.assertIn("duplicate-track:ctc:testtrack", issue_keys)
        self.assertIn("duplicate-player-name:example", issue_keys)
        self.assertEqual(report["archive"]["status"], "skipped")

    def test_player_without_mkc_name_is_a_critical_finding(self):
        with_mkc = Player(canonical_name="Resolved")
        missing_mkc = Player(canonical_name="Needs MKC")
        self.session.add_all((with_mkc, missing_mkc))
        self.session.flush()
        self.session.add_all(
            (
                PlayerAlias(
                    player_id=with_mkc.player_id,
                    alias_type="mkc_name",
                    alias_value="Resolved MKC",
                ),
                PlayerFriendCode(
                    player_id=missing_mkc.player_id,
                    friend_code="1111-1111-1111",
                ),
            )
        )
        self.session.commit()

        report = build_database_health(self.session, include_archive=False)
        issue = next(item for item in report["issues"] if item["key"] == "player-missing-mkc-name")

        self.assertEqual(report["status"], "critical")
        self.assertEqual(issue["severity"], "critical")
        self.assertFalse(issue["dismissible"])
        self.assertEqual(issue["count"], 1)
        self.assertEqual(issue["entities"][0]["id"], missing_mkc.player_id)
        self.assertEqual(issue["entities"][0]["value"], "1111-1111-1111")

    def test_shared_mkc_name_is_a_dismissible_warning(self):
        first_player = Player(canonical_name="First")
        second_player = Player(canonical_name="Second")
        self.session.add_all((first_player, second_player))
        self.session.flush()
        self.session.add_all(
            (
                PlayerAlias(
                    player_id=first_player.player_id,
                    alias_type="mkc_name",
                    alias_value="Shared Name",
                ),
                PlayerAlias(
                    player_id=second_player.player_id,
                    alias_type="mkc_name",
                    alias_value="  shared   name ",
                ),
            )
        )
        self.session.commit()

        report = build_database_health(self.session, include_archive=False)
        issue = next(item for item in report["issues"] if item["key"] == "duplicate-mkc-name")

        self.assertEqual(report["status"], "warning")
        self.assertEqual(issue["severity"], "warning")
        self.assertTrue(issue["dismissible"])
        self.assertEqual(issue["count"], 2)
        self.assertEqual(
            {entity["id"] for entity in issue["entities"]},
            {first_player.player_id, second_player.player_id},
        )

    def test_shared_mkc_id_is_a_critical_finding(self):
        first_player = Player(canonical_name="First")
        second_player = Player(canonical_name="Second")
        self.session.add_all((first_player, second_player))
        self.session.flush()
        self.session.add_all(
            (
                PlayerAlias(
                    player_id=first_player.player_id,
                    alias_type="mkc_name",
                    alias_value="First MKC",
                ),
                PlayerAlias(
                    player_id=second_player.player_id,
                    alias_type="mkc_name",
                    alias_value="Second MKC",
                ),
                PlayerAlias(
                    player_id=first_player.player_id,
                    alias_type="mkc_id",
                    alias_value="1461",
                ),
                PlayerAlias(
                    player_id=second_player.player_id,
                    alias_type="mkc_id",
                    alias_value="1461",
                ),
            )
        )
        self.session.commit()

        report = build_database_health(self.session, include_archive=False)
        issue = next(item for item in report["issues"] if item["key"] == "duplicate-mkc-id")

        self.assertEqual(report["status"], "critical")
        self.assertEqual(issue["severity"], "critical")
        self.assertFalse(issue["dismissible"])
        self.assertEqual(issue["count"], 2)
        self.assertEqual(
            {entity["id"] for entity in issue["entities"]},
            {first_player.player_id, second_player.player_id},
        )
        self.assertEqual({entity["value"] for entity in issue["entities"]}, {"MKCentral ID 1461"})

    def test_empty_database_is_healthy_when_archive_check_is_skipped(self):
        report = build_database_health(self.session, include_archive=False)
        self.assertEqual(report["status"], "healthy")
        self.assertEqual(report["summary"]["critical"], 0)
        self.assertEqual(report["summary"]["warnings"], 0)
        self.assertTrue(report["database"]["name"])
        self.assertIsNotNone(report["database"]["version"])
        self.assertIsNone(report["database"]["schema_revision"])

    def test_dismissed_catalog_warning_remains_visible_but_does_not_degrade_health(self):
        self.session.add_all(
            [Track(canonical_name="Test Track"), Track(canonical_name="Test-Track")]
        )
        self.session.commit()
        with TemporaryDirectory() as directory:
            review_path = Path(directory) / "reviews.json"
            set_issue_review(
                "duplicate-track:ctc:testtrack",
                "dismissed",
                "Confirmed aliases for the same reviewed catalog entry.",
                path=review_path,
            )
            report = build_database_health(
                self.session,
                include_archive=False,
                review_path=review_path,
            )

        issue = next(
            item for item in report["issues"] if item["key"] == "duplicate-track:ctc:testtrack"
        )
        self.assertTrue(issue["dismissible"])
        self.assertTrue(issue["is_dismissed"])
        self.assertEqual(report["summary"]["dismissed"], 1)
        self.assertEqual(report["status"], "healthy")

    def test_alias_collision_uses_actual_match_scope_and_canonical_names(self):
        self.session.add_all(
            [
                Season(season_id=1, season_code="s2", name="Season 2", status="active"),
                Season(season_id=2, season_code="s3", name="Season 3", status="active"),
                Team(team_id=1, canonical_name="Example Team", canonical_tag="EX"),
                Player(player_id=1, canonical_name="Canonical One"),
                Player(player_id=2, canonical_name="Canonical Two"),
            ]
        )
        self.session.commit()
        self.session.add_all(
            [
                Division(
                    division_id=1, season_id=1, division_code="d1", division_name="Division 1"
                ),
                Division(
                    division_id=2, season_id=2, division_code="d1", division_name="Division 1"
                ),
            ]
        )
        self.session.commit()
        self.session.add_all(
            [
                TeamSeasonEntry(
                    team_season_entry_id=1,
                    team_id=1,
                    season_id=1,
                    division_id=1,
                    display_name="Example Team",
                    clan_tag="EX",
                ),
                TeamSeasonEntry(
                    team_season_entry_id=2,
                    team_id=1,
                    season_id=2,
                    division_id=2,
                    display_name="Example Team",
                    clan_tag="EX",
                ),
                SourceFile(
                    source_file_id=1,
                    season_id=2,
                    division_id=2,
                    source_path="JSON/example.json",
                    source_filename="example.json",
                    file_sha256="example-sha",
                    json_shape="single_match",
                ),
            ]
        )
        self.session.commit()
        self.session.add_all(
            [
                PlayerSeasonEntry(
                    player_season_entry_id=1,
                    player_id=1,
                    team_season_entry_id=1,
                    season_id=1,
                    division_id=1,
                ),
                PlayerSeasonEntry(
                    player_season_entry_id=2,
                    player_id=2,
                    team_season_entry_id=1,
                    season_id=1,
                    division_id=1,
                ),
                PlayerSeasonEntry(
                    player_season_entry_id=3,
                    player_id=1,
                    team_season_entry_id=2,
                    season_id=2,
                    division_id=2,
                ),
                PlayerSeasonEntry(
                    player_season_entry_id=4,
                    player_id=2,
                    team_season_entry_id=2,
                    season_id=2,
                    division_id=2,
                ),
                PlayerAlias(player_id=1, alias_type="mii_name", alias_value="holy"),
                PlayerAlias(player_id=2, alias_type="mii_name", alias_value="HOLY"),
                Match(
                    match_id=1,
                    season_id=2,
                    division_id=2,
                    source_file_id=1,
                    match_label="Season 3 Match",
                    races_played=0,
                ),
            ]
        )
        self.session.commit()

        self.session.add(
            MatchTeam(
                match_team_id=1,
                match_id=1,
                team_season_entry_id=2,
                raw_team_key="EX",
            )
        )
        self.session.commit()
        self.session.add_all(
            [
                MatchPlayer(
                    match_player_id=1,
                    match_team_id=1,
                    player_id=1,
                    player_season_entry_id=3,
                    friend_code_raw="1111-1111-1111",
                    mii_name_raw="holy",
                ),
                MatchPlayer(
                    match_player_id=2,
                    match_team_id=1,
                    player_id=2,
                    player_season_entry_id=4,
                    friend_code_raw="2222-2222-2222",
                    mii_name_raw="HOLY",
                ),
            ]
        )
        self.session.commit()

        report = build_database_health(self.session, include_archive=False)
        collision_issues = [
            item for item in report["issues"] if item["key"].startswith("player-alias-collision:")
        ]
        issue = next(
            item
            for item in collision_issues
            if item["key"] == "player-alias-collision:s3:d1:mii_name:holy"
        )

        self.assertEqual(len(collision_issues), 1)
        self.assertIn("Mii Name alias", issue["detail"])
        self.assertEqual(
            {(entity["id"], entity["label"]) for entity in issue["entities"]},
            {(1, "Canonical One"), (2, "Canonical Two")},
        )


class DatabaseHealthApiTests(unittest.TestCase):
    def setUp(self):
        app_module.app.config.update(TESTING=True)
        app_module.cache.clear()
        self.client = app_module.app.test_client()

    def test_health_route_forwards_archive_option(self):
        report = {"status": "healthy", "issues": []}
        with (
            patch.object(
                admin_auth,
                "authenticate_admin",
                return_value=admin_auth.AdminActor(1, "test-uid", "owner@example.com", "owner"),
            ),
            patch.object(app_module.stats, "SessionLocal", return_value=nullcontext(object())),
            patch.object(
                app_module.database_health_service, "build_database_health", return_value=report
            ) as mocked,
        ):
            response = self.client.get("/api/database-health?include_archive=0")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json(), report)
        self.assertFalse(mocked.call_args.kwargs["include_archive"])

    def test_review_route_persists_dismissible_finding(self):
        report = {"issues": [{"key": "similar-track:a:b", "dismissible": True}]}
        review = {"status": "dismissed", "note": "Confirmed separate tracks."}
        with (
            patch.object(
                admin_auth,
                "authenticate_admin",
                return_value=admin_auth.AdminActor(1, "test-uid", "owner@example.com", "owner"),
            ),
            patch.object(app_module.stats, "SessionLocal", return_value=nullcontext(object())),
            patch.object(
                app_module.database_health_service, "build_database_health", return_value=report
            ),
            patch.object(admin_routes, "set_issue_review", return_value=review) as save_review,
        ):
            response = self.client.post(
                "/api/database-health/reviews",
                json={
                    "issue_key": "similar-track:a:b",
                    "status": "dismissed",
                    "note": "Confirmed separate tracks.",
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json()["review"], review)
        self.assertEqual(
            save_review.call_args.args,
            (
                "similar-track:a:b",
                "dismissed",
                "Confirmed separate tracks.",
            ),
        )
        self.assertEqual(save_review.call_args.kwargs["reviewed_by_admin_user_id"], 1)

    def test_review_route_rejects_hard_integrity_finding(self):
        report = {"issues": [{"key": "invalid-result-value", "dismissible": False}]}
        with (
            patch.object(
                admin_auth,
                "authenticate_admin",
                return_value=admin_auth.AdminActor(1, "test-uid", "owner@example.com", "owner"),
            ),
            patch.object(app_module.stats, "SessionLocal", return_value=nullcontext(object())),
            patch.object(
                app_module.database_health_service, "build_database_health", return_value=report
            ),
        ):
            response = self.client.post(
                "/api/database-health/reviews",
                json={
                    "issue_key": "invalid-result-value",
                    "status": "dismissed",
                    "note": "Ignore it.",
                },
            )

        self.assertEqual(response.status_code, 409)


if __name__ == "__main__":
    unittest.main()
