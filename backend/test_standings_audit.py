"""Audit the explanation against real imported records, including ambiguous roles."""

import unittest
from unittest.mock import patch

from test_support import PostgreSQLTestDatabase, configure_test_environment

configure_test_environment()

from import_json_to_db import import_preview_match  # noqa: E402
from models import MatchPlayer, MatchTeam, Race, RacePlayerResult, TeamSeasonEntry  # noqa: E402
from sqlalchemy import select  # noqa: E402
from standings_audit import get_standings_audit  # noqa: E402
from test_unaccounted_matches import aggregate_document  # noqa: E402


def race_document(number=1, division="d1", team="A", races=13):
    players = {}
    for index in range(10):
        tag = team if index < 5 else "B"
        position = index + 1
        role = "bagger" if index in (4, 9) else "runner"
        players.setdefault(tag, {})[f"1111-2222-{index:04d}"] = {
            "lounge_name": f"Player {index}",
            "total_score": races * 3,
            "race_scores": [3] * races,
            "race_positions": [position] * races,
            "race_roles": [role] * races,
        }
    return {
        "league": "ctc",
        "season": "s99",
        "division": division,
        "match_number": number,
        "format": "5v5",
        "races_played": races,
        "tracks": ["Test Track"] * races,
        "teams": {
            tag: {"table_tag_str": tag, "total_score": races * 15, "players": roster}
            for tag, roster in players.items()
        },
    }


class StandingsAuditTests(unittest.TestCase):
    def setUp(self):
        self.database = PostgreSQLTestDatabase()
        self.addCleanup(self.database.close)

    def import_document(self, document):
        with self.database.SessionLocal.begin() as session:
            match = import_preview_match(session, document)
            session.flush()
            return match.match_id

    def selected(self, session, fc="1111-2222-0000", tag="A"):
        return session.execute(
            select(MatchPlayer.player_id, MatchTeam.team_season_entry_id)
            .join(MatchTeam, MatchTeam.match_team_id == MatchPlayer.match_team_id)
            .join(
                TeamSeasonEntry,
                TeamSeasonEntry.team_season_entry_id == MatchTeam.team_season_entry_id,
            )
            .where(MatchPlayer.friend_code_raw == fc, TeamSeasonEntry.clan_tag == tag)
            .order_by(MatchPlayer.match_player_id)
        ).first()

    def audit(self, session, fc="1111-2222-0000", tag="A"):
        player_id, entry_id = self.selected(session, fc, tag)
        return get_standings_audit(
            session,
            league="ctc",
            season="s99",
            division="d1",
            player_id=player_id,
            team_season_entry_id=entry_id,
        )

    def test_round_selection_uses_only_the_selected_matches(self):
        from models import Match, PlayoffSeries
        from standings_service import get_division_standings

        regular = self.import_document(race_document(1, races=12))
        semi = self.import_document(race_document(2, races=16))
        last = self.import_document(race_document(3, races=20))
        with self.database.SessionLocal.begin() as session:
            for mid, stage in [(semi, "semifinals"), (last, "finals")]:
                game = session.get(Match, mid)
                bracket = PlayoffSeries(
                    season_id=game.season_id,
                    division_id=game.division_id,
                    stage=stage,
                    series_number=1,
                    best_of=3,
                )
                session.add(bracket)
                session.flush()
                game.match_type = "playoff"
                game.playoff_series_id = bracket.playoff_series_id
                game.series_match_number = 1
                game.match_number = None
        with self.database.SessionLocal() as session:
            pid, entry = self.selected(session)
            scope = dict(league="ctc", season="s99", division="d1")
            for stage, ids, races in [
                ("regular", [regular], 12),
                ("semifinals", [semi], 16),
                ("finals", [last], 20),
                ("playoffs", [semi, last], 36),
                ("total", [regular, semi, last], 48),
            ]:
                with self.subTest(stage=stage):
                    view = get_division_standings(session, **scope, leaderboard_round=stage)
                    audit = get_standings_audit(
                        session,
                        **scope,
                        leaderboard_round=stage,
                        player_id=pid,
                        team_season_entry_id=entry,
                    )
                    self.assertTrue(audit["reconciled"])
                    self.assertEqual(
                        audit["player"],
                        next(p for p in view["leaderboard"] if p["player_id"] == pid),
                    )
                    self.assertEqual(audit["team_races"], races)
                    self.assertCountEqual([m["match_id"] for m in audit["matches"]], ids)
                    self.assertEqual(len(view["matches"]), 1)
            with self.assertRaises(ValueError):
                get_standings_audit(
                    session,
                    **scope,
                    leaderboard_round="R1",
                    player_id=pid,
                    team_season_entry_id=entry,
                )

    def test_total_retains_unaccounted_rows_from_regular_season(self):
        self.import_document(aggregate_document("gp", 1))
        with self.database.SessionLocal() as session:
            pid, entry = self.selected(session, "1111-2222-3330")
            args = dict(
                league="ctc", season="s99", division="d1", player_id=pid, team_season_entry_id=entry
            )
            original = get_standings_audit(session, **args)
            combined = get_standings_audit(session, **args, leaderboard_round="total")
            self.assertEqual(original["matches"], combined["matches"])
            self.assertTrue(combined["reconciled"])
            with self.assertRaises(ValueError):
                get_standings_audit(session, **args, leaderboard_round="playoffs")

    def test_partial_team_races_and_role_races_reconcile(self):
        self.import_document(race_document())
        with self.database.SessionLocal() as session:
            audit = self.audit(session)
        self.assertTrue(audit["reconciled"])
        self.assertEqual((audit["team_gps"], audit["team_races"]), (3.25, 13))
        self.assertEqual((audit["required_gps"], audit["required_races"]), (13 / 6, 26 / 3))
        self.assertEqual(audit["player"]["runner_gps_played"], 3.25)
        self.assertEqual(audit["matches"][0]["roles"]["runner"], {"points": 39, "races": 13})
        self.assertEqual(audit["flagged_races"], 0)

    def test_role_eligibility_uses_exact_team_races(self):
        document = race_document(races=10)
        roster = document["teams"]["A"]["players"]
        roster["1111-2222-0000"]["race_roles"] = ["runner"] * 6 + ["bagger"] * 4
        roster["1111-2222-0001"]["race_roles"] = ["runner"] * 7 + ["bagger"] * 3
        roster["1111-2222-0004"]["race_roles"] = ["bagger"] * 7 + ["runner"] * 3
        self.import_document(document)
        with self.database.SessionLocal() as session:
            below = self.audit(session)
            above = self.audit(session, fc="1111-2222-0001")
            bagger = self.audit(session, fc="1111-2222-0004")
        self.assertEqual(below["team_gps"], 2.5)
        self.assertEqual(below["player"]["runner_gps_played"], 1.5)
        self.assertFalse(below["player"]["runner_eligible"])
        self.assertTrue(above["player"]["runner_eligible"])
        self.assertTrue(bagger["player"]["bagger_eligible"])
        self.assertFalse(bagger["player"]["runner_eligible"])
        self.assertTrue(all(audit["reconciled"] for audit in (below, above, bagger)))

    def test_partial_matches_sum_actual_races_without_rounding(self):
        self.import_document(race_document(number=1, races=7))
        self.import_document(race_document(number=2, races=3))
        with self.database.SessionLocal() as session:
            audit = self.audit(session)
        self.assertEqual((audit["team_races"], audit["team_gps"]), (10, 2.5))
        self.assertEqual(audit["player"]["gps_played"], 2.5)
        self.assertEqual([match["team_gps"] for match in audit["matches"]], [1.75, 0.75])
        self.assertTrue(audit["player"]["runner_eligible"])
        self.assertTrue(audit["reconciled"])

    def test_nine_finishers_dc_and_zero_awards_remain_reviewable(self):
        document = race_document(races=2)
        player = document["teams"]["A"]["players"]["1111-2222-0000"]
        player["race_positions"] = [None, None]
        player["race_scores"] = [3, 0]
        self.import_document(document)
        with self.database.SessionLocal() as session:
            audit = self.audit(session)
        self.assertEqual(audit["flagged_races"], 2)
        for race in audit["matches"][0]["races"]:
            self.assertEqual(race["room_size"], 9)
            self.assertEqual(set(race["flags"]), {"small_room", "dc_award"})
        self.assertEqual(audit["player"]["runner_races"], 2)
        self.assertEqual(audit["player"]["runner_points"], 3)
        self.assertTrue(audit["reconciled"])

    def test_role_change_baseline_does_not_include_other_divisions_or_teams(self):
        document = race_document()
        document["teams"]["A"]["players"]["1111-2222-0000"]["race_roles"][-1] = "bagger"
        document["teams"]["A"]["players"]["1111-2222-0004"]["race_roles"][-1] = "runner"
        self.import_document(document)
        for other in (
            race_document(2, division="d2", races=60),
            race_document(3, team="C", races=60),
        ):
            for team in other["teams"].values():
                for player in team["players"].values():
                    player["race_roles"] = ["bagger"] * 60
            self.import_document(other)
        with self.database.SessionLocal() as session:
            runner = self.audit(session)
            bagger = self.audit(session, "1111-2222-0004")
        self.assertEqual(runner["role_history"], {"runner": 12, "bagger": 1})
        self.assertEqual(runner["dominant_role"], "runner")
        self.assertEqual(bagger["dominant_role"], "bagger")
        for audit in (runner, bagger):
            self.assertEqual(audit["flagged_races"], 1)
            self.assertIn("unusual_role", audit["matches"][0]["races"][-1]["flags"])

    def test_small_sample_does_not_establish_a_typical_role(self):
        document = race_document(races=5)
        document["teams"]["A"]["players"]["1111-2222-0000"]["race_roles"][-1] = "bagger"
        self.import_document(document)
        with self.database.SessionLocal() as session:
            audit = self.audit(session)
        self.assertIsNone(audit["dominant_role"])
        self.assertEqual(audit["flagged_races"], 0)

    def test_unknown_and_excluded_races_are_explicit_and_reconcile(self):
        match_id = self.import_document(race_document(races=3))
        with self.database.SessionLocal.begin() as session:
            player_id, _ = self.selected(session)
            results = session.scalars(
                select(RacePlayerResult)
                .join(Race)
                .where(Race.match_id == match_id, RacePlayerResult.player_id == player_id)
                .order_by(Race.race_number)
            ).all()
            excluded_id = results[0].race_id
            results[1].role = "unknown"
            results[1].role_source = "unknown"
            results[1].position = None
            results[2].position = None
            results[2].score = None
        with (
            self.database.SessionLocal() as session,
            patch("analytics_eligibility._load_default_exclusions", return_value=()),
        ):
            with (
                patch("standings_audit.analytics_excluded_race_ids", return_value={excluded_id}),
                patch("standings_service.analytics_excluded_race_ids", return_value={excluded_id}),
            ):
                audit = self.audit(session)
        self.assertTrue(audit["reconciled"])
        self.assertEqual(audit["team_races"], 2)
        self.assertEqual(audit["unknown_role_races"], 1)
        self.assertFalse(audit["matches"][0]["races"][0]["included"])
        self.assertIn("unknown_role", audit["matches"][0]["races"][1]["flags"])
        self.assertFalse(audit["matches"][0]["races"][2]["participated"])

    def test_match_without_player_still_explains_team_denominator(self):
        self.import_document(race_document(races=4))
        second = race_document(2, races=4)
        second["teams"]["A"]["players"].pop("1111-2222-0000")
        self.import_document(second)
        with self.database.SessionLocal() as session:
            audit = self.audit(session)
        self.assertEqual(audit["team_races"], 8)
        self.assertEqual(audit["team_gps"], 2)
        self.assertEqual(len(audit["matches"]), 2)
        self.assertEqual(audit["matches"][1]["races"], [])
        self.assertEqual(audit["matches"][1]["roles"]["runner"]["points"], 0)

    def test_aggregate_gp_and_total_entries_expose_inclusive_dc_points(self):
        self.import_document(aggregate_document("gp", 1))
        self.import_document(aggregate_document("totals", 2))
        with self.database.SessionLocal() as session:
            audit = self.audit(session, "1111-2222-3330")
        self.assertTrue(audit["reconciled"])
        self.assertEqual((audit["team_gps"], audit["team_races"]), (6, 24))
        self.assertEqual(audit["player"]["runner_points"], 240)
        for match in audit["matches"]:
            self.assertEqual(match["source"], "unaccounted")
            self.assertEqual(match["races"], [])
            self.assertEqual(match["roles"]["runner"], {"points": 120, "races": 12})
            self.assertTrue(
                all(row["disconnection_points"] == 2 for row in match["aggregate_entries"])
            )

    def test_partial_unaccounted_entries_use_actual_races_in_both_modes(self):
        for number, (mode, races) in enumerate((("gp", 7), ("totals", 10)), start=1):
            document = aggregate_document(mode, number)
            document["races_played"] = races
            for team in document["teams"].values():
                player = next(iter(team["players"].values()))
                player["aggregate_scores"] = (
                    [
                        {"gp_number": 1, "role": "runner", "points": 12, "races": 4},
                        {"gp_number": 2, "role": "runner", "points": 3, "races": 1},
                        {"gp_number": 2, "role": "bagger", "points": 6, "races": 2},
                    ]
                    if mode == "gp"
                    else [
                        {"gp_number": 0, "role": "runner", "points": 21, "races": 7},
                        {"gp_number": 0, "role": "bagger", "points": 9, "races": 3},
                    ]
                )
                player["total_score"] = team["total_score"] = races * 3
            self.import_document(document)
            with self.database.SessionLocal() as session:
                audit = self.audit(session, "1111-2222-3330")
            total_races = 7 if mode == "gp" else 17
            self.assertEqual(audit["team_races"], total_races)
            self.assertEqual(audit["team_gps"], total_races / 4)
            self.assertEqual(audit["player"]["gps_played"], total_races / 4)
            self.assertEqual(audit["required_gps"], total_races / 6)
            self.assertEqual(audit["player"]["runner_races"], 5 if mode == "gp" else 12)
            self.assertTrue(audit["player"]["runner_eligible"])
            self.assertTrue(audit["reconciled"])

    def test_cross_scope_entry_is_rejected(self):
        self.import_document(race_document())
        with self.database.SessionLocal() as session:
            player_id, entry_id = self.selected(session)
            with self.assertRaisesRegex(ValueError, "not part"):
                get_standings_audit(
                    session,
                    league="ctc",
                    season="s99",
                    division="d1",
                    player_id=player_id,
                    team_season_entry_id=entry_id + 99,
                )

    def test_public_endpoint_requires_a_valid_scoped_entry(self):
        from app import app

        self.import_document(race_document())
        with self.database.SessionLocal() as session:
            player_id, entry_id = self.selected(session)
        client = app.test_client()
        query = "league=ctc&season=s99&division=d1"
        with patch("routes.public.stats.SessionLocal", self.database.SessionLocal):
            for suffix in ("", "&player_id=abc", f"&player_id={player_id}"):
                self.assertEqual(
                    client.get(f"/api/standings/audit?{query}{suffix}").status_code, 400
                )
            response = client.get(
                f"/api/standings/audit?{query}&player_id={player_id}&team_season_entry_id={entry_id}"
            )
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json["reconciled"])
        self.assertEqual(response.json["player"]["team_season_entry_id"], entry_id)


if __name__ == "__main__":
    unittest.main()
