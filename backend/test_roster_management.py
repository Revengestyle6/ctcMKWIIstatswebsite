# ruff: noqa: E402

import os
import unittest
from unittest.mock import patch

from test_support import PostgreSQLTestDatabase, configure_test_environment

configure_test_environment()

from app import app
from import_json_to_db import get_or_create_player_entry
from match_editor_catalog import list_player_team_memberships, list_team_roster_pool
from models import (
    AdminAuditLog,
    AdminUser,
    Division,
    Match,
    Player,
    PlayerFriendCode,
    PlayerSeasonEntry,
    Season,
    SourceFile,
    Team,
    TeamSeasonEntry,
)
from roster_management import change_roster, preview_roster, register_player, roster_target
from sqlalchemy import select
from stats_queries import _get_scope, _valid_players


class RosterTests(unittest.TestCase):
    def setUp(self):
        self.db = PostgreSQLTestDatabase()
        self.addCleanup(self.db.close)
        self.session = self.db.SessionLocal()
        self.addCleanup(self.session.close)
        self.addCleanup(self.session.rollback)
        self.host = {"league": "ctc", "season": "s2", "division": "d1"}
        self.season = Season(league_code="ctc", season_code="s2", season_number=2, name="Season 2")
        self.team = Team(canonical_name="Alpha", canonical_tag="A")
        self.session.add_all([self.season, self.team])
        self.session.flush()
        self.division = Division(
            season_id=self.season.season_id, division_code="d1", division_name="D1"
        )
        self.session.add(self.division)
        self.session.flush()
        self.target = self.entry(self.division, "Alpha")
        self.player = register_player(
            self.session, {"canonical_name": "June", "friend_code": "012345678901"}
        )
        self.pid = self.player["id"]
        self.session.add(PlayerFriendCode(player_id=self.pid, friend_code="2222-2222-2222"))
        self.session.flush()

    def entry(self, division, name):
        team = TeamSeasonEntry(
            team_id=self.team.team_id,
            season_id=division.season_id,
            division_id=division.division_id,
            display_name=name,
            clan_tag=name,
        )
        self.session.add(team)
        self.session.flush()
        return team

    def change(self, action="add", target=None, *, code=None):
        member = {"player_id": self.pid}
        if code is not None:
            member["friend_code"] = code
        return change_roster(
            self.session, target or self.target, {"action": action, "members": [member]}
        )

    def test_preview_deduplicates_by_player_and_never_creates_unknown_codes(self):
        preview = preview_roster(
            self.session,
            self.target,
            "0123–4567–8901, 222222222222\n0123-4567-8901; invalid 9999-9999-9999",
        )
        self.assertEqual(
            [row["status"] for row in preview],
            ["add", "duplicate", "duplicate", "invalid", "unknown"],
        )
        self.assertEqual(preview[0]["name"], "June")
        self.assertEqual(preview[0]["friend_code"], "0123-4567-8901")
        self.assertEqual(self.session.query(Player).count(), 1)
        self.assertEqual(self.session.query(PlayerSeasonEntry).count(), 0)
        with self.assertRaisesRegex(ValueError, "already"):
            register_player(
                self.session, {"canonical_name": "Other", "friend_code": "0123-4567-8901"}
            )
        with self.assertRaisesRegex(ValueError, "100"):
            preview_roster(self.session, self.target, "111122223333 " * 101)

    def test_retry_recheck_and_scope_isolation(self):
        sibling = self.entry(self.division, "Second")
        second = Division(season_id=self.season.season_id, division_code="d2", division_name="D2")
        self.session.add(second)
        self.session.flush()
        other = self.entry(second, "Third")
        self.assertEqual(self.change(code="012345678901")["changed"], [self.pid])
        self.assertEqual(self.change()["unchanged"], [self.pid])
        self.assertIn("Alpha", preview_roster(self.session, sibling, "222222222222")[0]["status"])
        self.assertEqual(self.change(target=sibling)["rejected"][0]["player_id"], self.pid)
        self.assertEqual(self.change(target=other)["changed"], [self.pid])
        for key, value in (("league", "gsc"), ("season", "s3"), ("division", "d2")):
            with self.assertRaises(LookupError):
                roster_target(
                    self.session, self.target.team_season_entry_id, {**self.host, key: value}
                )
        self.assertEqual(self.change("remove")["players"], [])
        self.assertEqual(self.change("remove")["unchanged"], [self.pid])
        self.assertEqual(self.change(target=sibling)["changed"], [self.pid])
        self.assertEqual(self.session.query(PlayerSeasonEntry).count(), 2)

    def test_recheck_code_owner_and_reject_conflict_while_adding_other_valid_players(self):
        another = register_player(
            self.session, {"canonical_name": "May", "friend_code": "333333333333"}
        )
        row = self.session.scalar(
            select(PlayerFriendCode).where(PlayerFriendCode.friend_code == "2222-2222-2222")
        )
        row.player_id = another["id"]
        self.session.flush()
        result = change_roster(
            self.session,
            self.target,
            {
                "action": "add",
                "members": [
                    {"player_id": self.pid, "friend_code": "2222-2222-2222"},
                    {"player_id": another["id"], "friend_code": "3333-3333-3333"},
                ],
            },
        )
        self.assertEqual(result["changed"], [another["id"]])
        self.assertEqual(result["rejected"][0]["player_id"], self.pid)

    def test_debut_remove_and_restore_preserve_history_and_editor_selection(self):
        entry_id = self.change()["players"][0]["player_season_entry_id"]
        pool_args = (self.session, "ctc", "s2", "d1", self.team.team_id)
        self.assertEqual(list_team_roster_pool(*pool_args)[0]["player_id"], self.pid)
        self.assertEqual(_valid_players(self.session, _get_scope(self.session, "s2", "d1")), [])
        source = SourceFile(
            season_id=self.season.season_id,
            division_id=self.division.division_id,
            source_path="JSON/ctc/s2/d1/a.json",
            source_filename="a.json",
            file_sha256="x",
            json_shape="single",
        )
        self.session.add(source)
        self.session.flush()
        match = Match(
            season_id=self.season.season_id,
            division_id=self.division.division_id,
            source_file_id=source.source_file_id,
            match_number=1,
            match_label="M1",
            format="5v5",
            races_played=12,
        )
        self.session.add(match)
        self.session.flush()
        entry = get_or_create_player_entry(
            self.session,
            self.session.get(Player, self.pid),
            self.target,
            self.season,
            self.division,
            {"flag": "us"},
            match.match_id,
        )
        self.assertEqual(entry.player_season_entry_id, entry_id)
        self.assertEqual(entry.first_seen_match_id, match.match_id)
        self.assertEqual(entry.last_seen_match_id, match.match_id)
        self.assertFalse(self.change("remove")["players"][0]["active"])
        self.assertEqual(list_team_roster_pool(*pool_args), [])
        self.assertEqual(list_player_team_memberships(*pool_args[:4], [self.pid]), [])
        self.assertEqual(len(_valid_players(self.session, _get_scope(self.session, "s2", "d1"))), 1)
        self.assertEqual(self.change()["players"][0]["player_season_entry_id"], entry_id)
        self.assertEqual(self.session.query(PlayerSeasonEntry).count(), 1)

    def test_automatic_discovery_still_works_without_setup_and_is_idempotent(self):
        entry = get_or_create_player_entry(
            self.session,
            self.session.get(Player, self.pid),
            self.target,
            self.season,
            self.division,
            {},
            None,
        )
        self.assertIsNone(entry.roster_active)
        self.assertEqual(self.change()["unchanged"], [self.pid])
        self.assertEqual(self.session.query(PlayerSeasonEntry).count(), 1)

    def test_sibling_registration_does_not_conflict_in_another_league(self):
        self.change()
        other = Season(league_code="gsc", season_code="s2", season_number=2, name="Grand Star Cup")
        self.session.add(other)
        self.session.flush()
        division = Division(season_id=other.season_id, division_code="d1", division_name="D1")
        self.session.add(division)
        self.session.flush()
        sibling = self.entry(division, "Alpha")
        self.assertEqual(self.change(target=sibling)["changed"], [self.pid])
        self.assertEqual(self.change("remove")["players"], [])
        self.assertEqual(
            len(list_team_roster_pool(self.session, "gsc", "s2", "d1", self.team.team_id)), 1
        )

    def test_admin_preview_confirm_and_audit(self):
        self.session.add(
            AdminUser(
                email="owner@example.com",
                normalized_email="owner@example.com",
                role="owner",
                status="active",
            )
        )
        self.session.commit()
        path = f"/api/admin/competition-setup/team-season-entries/{self.target.team_season_entry_id}/roster"
        headers = {"X-Dev-Admin-Email": "owner@example.com"}
        with (
            patch.dict(os.environ, {"ALLOW_DEV_AUTH": "true"}),
            patch("admin_auth.SessionLocal", self.db.SessionLocal),
            patch("routes.admin.stats.SessionLocal", self.db.SessionLocal),
            app.test_client() as client,
        ):
            for method, endpoint in (
                ("get", path),
                ("post", path),
                ("post", path + "/preview"),
                ("post", "/api/admin/aliases/players"),
            ):
                self.assertEqual(getattr(client, method)(endpoint).status_code, 401)
            invalid = client.get(path, query_string=self.host | {"league": "gsc"}, headers=headers)
            self.assertEqual(invalid.status_code, 404)
            created = client.post(
                "/api/admin/aliases/players",
                headers=headers,
                json={"canonical_name": "Sam", "friend_code": "333333333333"},
            )
            self.assertEqual(created.status_code, 201, created.get_json())
            response = client.post(
                path + "/preview",
                json=self.host | {"codes": "012345678901 333333333333"},
                headers=headers,
            )
            self.assertEqual(response.status_code, 200, response.get_json())
            rows = response.get_json()["rows"]
            self.assertEqual(len(rows), 2)
            self.assertEqual(
                client.get(path, headers=headers, query_string=self.host).get_json()["players"], []
            )
            payload = self.host | {"action": "add", "members": rows}
            for count in (2, 0):
                response = client.post(path, headers=headers, json=payload)
                self.assertEqual(response.status_code, 200, response.get_json())
                self.assertEqual(len(response.get_json()["changed"]), count)
            self.assertEqual(
                self.session.query(AdminAuditLog).filter_by(action="roster.updated").count(), 1
            )
