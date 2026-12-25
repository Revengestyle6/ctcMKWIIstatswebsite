# ruff: noqa: E402
"""Run the actual migration and draft API inside a disposable PostgreSQL schema."""

import io
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from test_support import PostgreSQLTestDatabase, configure_test_environment

configure_test_environment()

from alembic import command
from alembic.config import Config
from app import app
from competition_scope import scope_statement
from database import Base
from media_storage import LocalMediaStorage
from models import (
    AdminUser,
    Division,
    Match,
    MatchTeam,
    Player,
    PlayerSeasonEntry,
    Season,
    SourceFile,
    Team,
    TeamSeasonEntry,
    Tournament,
)
from PIL import Image
from sqlalchemy import event, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import IntegrityError


class TournamentIsolation(unittest.TestCase):
    def test_migration_and_private_drafts_isolate_shared_identities(self):
        db = PostgreSQLTestDatabase()
        self.addCleanup(db.close)
        Base.metadata.drop_all(db.engine)
        config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
        url = (
            make_url(db.database_url)
            .update_query_dict({"options": f"-csearch_path={db.schema}"})
            .render_as_string(hide_password=False)
        )
        with patch.dict(os.environ, {"DATABASE_URL": url}):
            command.upgrade(config, "20261225_0022")
        with db.SessionLocal.begin() as session:
            team = Team(canonical_name="Alpha", canonical_tag="A")
            player = Player(canonical_name="Guest")
            season = Season(league_code="ctc", season_code="s2", name="Season two")
            session.add_all(
                [
                    team,
                    player,
                    season,
                    AdminUser(
                        email="owner@example.com",
                        normalized_email="owner@example.com",
                        role="owner",
                        status="active",
                    ),
                ]
            )
            session.flush()
            division = Division(
                season_id=season.season_id, division_code="d1", division_name="First"
            )
            session.add(division)
            session.flush()
            # Insert league rows through the legacy column set before widening.
            session.execute(
                text("""INSERT INTO team_season_entries
                (team_id,season_id,division_id,display_name,clan_tag,competition_status,last_update_at)
                VALUES (:team,:season,:division,'Alpha','A','active',now())"""),
                dict(team=team.team_id, season=season.season_id, division=division.division_id),
            )
        with patch.dict(os.environ, {"DATABASE_URL": url}):
            command.upgrade(config, "head")
        event.listen(db.SessionLocal, "do_orm_execute", scope_statement)
        data = dict(
            name="Cup",
            revision=0,
            field_size=8,
            time_zone="UTC",
            accent="#111111",
            entries=[dict(team_id=team.team_id, tag="A", name="Alpha", players=[player.player_id])],
        )
        headers = {"X-Dev-Admin-Email": "owner@example.com"}
        paths = ["/api/admin/tournaments/" + host + "/cup" for host in ("ctc", "gsc")]
        with (
            patch.dict(os.environ, {"ALLOW_DEV_AUTH": "true"}),
            patch("admin_auth.SessionLocal", db.SessionLocal),
            patch("routes.admin.stats.SessionLocal", db.SessionLocal),
            app.test_client() as client,
        ):
            self.assertEqual(client.get(paths[0]).status_code, 401)
            self.assertEqual(client.post(paths[0], json=data).status_code, 401)

            def save(path, payload):
                response = client.post(path, headers=headers, json=payload)
                self.assertEqual(response.status_code, 200, response.data)
                return response.json

            image = io.BytesIO()
            Image.new("RGB", (2, 2), "blue").save(image, format="PNG")
            image.seek(0)
            with (
                tempfile.TemporaryDirectory() as directory,
                patch(
                    "media_storage.get_media_storage",
                    return_value=LocalMediaStorage(Path(directory)),
                ),
            ):
                uploaded = client.post(
                    "/api/admin/tournaments/ctc/assets/upload",
                    headers=headers,
                    data={"image": (image, "logo.png")},
                )
                self.assertEqual(uploaded.status_code, 200, uploaded.data)
                ref = uploaded.json["logo_ref"]
                self.assertEqual(client.get(ref).status_code, 401)
                self.assertTrue(
                    client.get(ref, headers=headers).json["preview"].startswith("data:image/webp")
                )
            data["time_zone"] = "America/New_York"
            first = save(paths[0], data)
            self.assertEqual(first["time_zone"], "America/New_York")
            self.assertEqual(client.get(paths[1], headers=headers).status_code, 404)
            second = save(paths[1], data)
            catalog = client.get("/api/admin/tournaments/gsc", headers=headers)
            self.assertEqual(catalog.status_code, 200, catalog.data)
            self.assertEqual(catalog.json["drafts"], [{"slug": "cup", "name": "Cup"}])
            self.assertEqual(client.get(paths[0], headers=headers).json, first)
            self.assertNotEqual(first["entries"], second["entries"])
            edit = data | {"revision": 1, "entries": first["entries"]}
            self.assertEqual(client.post(paths[1], headers=headers, json=edit).status_code, 400)
            self.assertEqual(client.get(paths[0] + "?league=gsc", headers=headers).status_code, 400)
            self.assertEqual(client.get("/api/seasons?tournament=cup").status_code, 400)
            for change in (
                {"revision": 0},
                {"status": "upcoming"},
                {"tournament_id": 123},
                {"time_zone": "../UTC"},
            ):
                self.assertIn(
                    client.post(paths[0], headers=headers, json=edit | change).status_code,
                    (400, 409),
                )
            self.assertEqual(client.get(paths[0], headers=headers).json, first)
            edit["entries"][0]["players"] = []
            save(paths[0], edit)
            self.assertEqual(client.post(paths[0], headers=headers, json=edit).status_code, 400)
            self.assertEqual(client.get(paths[1], headers=headers).json, second)
            with db.SessionLocal.begin() as session:
                teams = [Team(canonical_name=f"Field {n}", canonical_tag=f"T{n}") for n in range(8)]
                session.add_all(teams)
            event_path = paths[0] + "-draw"
            cup = save(
                event_path,
                data
                | {
                    "entries": [
                        dict(
                            team_id=t.team_id,
                            tag=t.canonical_tag,
                            name=t.canonical_name,
                            players=[],
                        )
                        for t in teams
                    ]
                },
            )
            url = event_path + "/construction"
            self.assertEqual(client.get(url).status_code, 401)

            def construct(command=None, status=200, **options):
                res = (
                    client.post(url, headers=headers, json={"action": command, **options})
                    if command
                    else client.get(url, headers=headers)
                )
                self.assertEqual(res.status_code, status, res.data[:300])
                return res.json

            preview = construct()
            self.assertEqual(len(preview["config"]["fixtures"]), 28)
            self.assertEqual(len(preview["series"]), 5)
            saved = construct("save", revision=cup["revision"], config=preview["config"])
            self.assertEqual(len(saved["ids"]), 33)
            self.assertEqual(saved["review"],construct()["review"])
            self.assertEqual(client.get(paths[1]+"-draw/construction",headers=headers).status_code,404)
            self.assertEqual(client.get(url+"?league=gsc",headers=headers).status_code,400)
            construct("save",400,revision=2,scores={preview["config"]["fixtures"][0]["key"]:[[100,50]]})
            construct("publish",400,revision=2,config=saved["config"]|{"meetings":2},review=saved["review"])
            meetings=saved["config"]["fixtures"]
            partial=construct("preview",revision=2,config=saved["config"]|{"fixtures":meetings[1:]})
            construct("publish",400,revision=2,config=partial["config"],review=partial["review"])
            self.assertEqual(len(partial["missing"]),1)
            self.assertEqual(construct()["revision"],2)
            construct("save", 400, revision=1, config=preview["config"])
            current = construct()
            config = current["config"]
            key = config["fixtures"][0]["key"]
            config["times"][key] = {"start": "2027-08-01T19:00"}
            preview = construct("preview", revision=2, config=config)
            live = construct("publish", revision=2, config=config, review=preview["review"])
            self.assertEqual(live["ids"], saved["ids"])
            self.assertEqual(live["calendar"][key]["start"], "2027-08-01T23:00:00+00:00")
            construct("confirm", 400, revision=3, review=construct()["review"])
            construct("save", 400, revision=3, config=config | {"qualifiers": 4})
            res = construct("simulate", revision=3, trial_seeds=True)
            self.assertEqual(len(res["seeds"]), 6)
            self.assertEqual(construct()["seeds"], [])
            # Load accepted fixtures through the existing score chain. No HTTP result writer.
            with db.SessionLocal.begin() as session:
                from tournament_setup import resolve

                tournament = resolve(session, "ctc", "cup-draw")
                owner = tournament.tournament_id
                for fixture in live["config"]["fixtures"]:
                    code = fixture["key"]
                    pair_id = live["ids"][code]
                    source = SourceFile(
                        tournament_id=owner,
                        source_path=f"tournaments/{owner}/{pair_id}/M1.json",
                        source_filename=code + ".json",
                        file_sha256=f"{pair_id:064x}",
                        json_shape="object",
                    )
                    session.add(source)
                    session.flush()
                    match = Match(
                        tournament_id=owner,
                        pairing_id=pair_id,
                        source_file_id=source.source_file_id,
                        match_label="M1",
                        races_played=12,
                    )
                    session.add(match)
                    session.flush()
                    for entry_id in (fixture["away"], fixture["home"]):
                        session.add(
                            MatchTeam(
                                match_id=match.match_id,
                                team_season_entry_id=entry_id,
                                raw_team_key=str(entry_id),
                                final_score=400 - entry_id,
                            )
                        )
            official = construct()
            self.assertTrue(official["group_complete"])
            self.assertEqual(official["seeds"], [])
            self.assertEqual([row["wins"] for row in official["table"]], list(range(7, -1, -1)))
            body = dict(revision=3, review=official["review"], config=official["config"])
            construct("confirm", 400, **(body | {"review": "stale"}))
            confirmed = construct("confirm", **body)
            self.assertEqual(confirmed["seeds"], [row["entry_id"] for row in cup["entries"][:6]])
            self.assertEqual(construct()["confirmed"]["entries"], confirmed["seeds"])
            construct("reset", 400, revision=4)
            construct("save", 400, revision=4, config=official["config"])
            times = official["config"]["times"]
            construct(
                "save",
                400,
                revision=4,
                config=official["config"] | {"times": {}},
                reason="Remove an occupied start",
            )
            other = live["series"][0]["key"]
            rescheduled = official["config"] | {
                "times": times | {other: {"start": "2027-08-10T18:00"}}
            }
            edited = construct("save", revision=4, config=rescheduled, reason="Quarterfinals moved")
            self.assertEqual(edited["changes"], [other])
            self.assertEqual(edited["published_revision"], 3)
            self.assertEqual(edited["ids"], live["ids"])
            test = construct("simulate", revision=5, scores={key: [[1, 90]]})
            self.assertTrue(test["affected"])
            manual=construct("preview",revision=5,config=edited["config"])
            self.assertEqual(manual["date_changes"][0]["key"],other)
            self.assertEqual(manual["date_changes"][0]["after"]["start"],"2027-08-10T18:00")
            self.assertEqual(manual["confirmed"]["entries"],confirmed["seeds"])
            self.assertEqual(construct()["seeds"], confirmed["seeds"])
            revised = construct(
                "publish",
                revision=5,
                config=edited["config"],
                reason="Venue moved",
                review=construct()["review"],
            )
            self.assertEqual(revised["published_revision"], 6)
            self.assertEqual(revised["changes"], [])
            self.assertEqual(revised["ids"], live["ids"])
            self.assertEqual(revised["standings_revision"], 3)
            self.assertEqual(
                client.get(paths[1] + "-draw/construction", headers=headers).status_code, 404
            )
            self.assertEqual(
                client.post(event_path, headers=headers, json=data | {"revision": 6}).status_code,
                400,
            )
            self.assertIn(
                "cup-draw",
                [
                    d["slug"]
                    for d in client.get("/api/admin/tournaments/ctc", headers=headers).json[
                        "drafts"
                    ]
                ],
            )

        with db.SessionLocal() as session:
            self.assertEqual(session.scalars(select(TeamSeasonEntry.clan_tag)).all(), ["A"])
            self.assertIsNone(session.scalar(select(PlayerSeasonEntry)))
            ctc, gsc = session.scalars(
                select(Tournament.tournament_id)
                .where(Tournament.slug == "cup")
                .order_by(Tournament.host)
            ).all()

        def reject(row):
            with self.assertRaises(IntegrityError), db.SessionLocal.begin() as session:
                session.add(row)
                session.flush()

        reject(
            PlayerSeasonEntry(
                tournament_id=ctc,
                player_id=player.player_id,
                team_season_entry_id=second["entries"][0]["entry_id"],
            )
        )
        reject(
            TeamSeasonEntry(
                tournament_id=gsc,
                team_id=team.team_id,
                season_id=season.season_id,
                division_id=division.division_id,
                display_name="Wrong",
                clan_tag="X",
            )
        )
        with db.SessionLocal.begin() as session:
            source = SourceFile(
                tournament_id=gsc,
                source_path=f"tournaments/{gsc}/cup/file",
                source_filename="file",
                file_sha256="a" * 64,
                json_shape="object",
            )
            session.add(source)
            session.flush()
        reject(
            Match(
                season_id=season.season_id,
                division_id=division.division_id,
                source_file_id=source.source_file_id,
                match_label="M1",
                races_played=12,
            )
        )
        from models import MatchPlayer, TournamentPairing

        with db.SessionLocal.begin() as session:
            pair = TournamentPairing(
                tournament_id=gsc,
                stage="round_robin",
                round_number=1,
                position=1,
                home_source={"seed": 1},
                away_source={"seed": 2},
            )
            session.add(pair)
            session.flush()
            game = Match(
                tournament_id=gsc,
                pairing_id=pair.pairing_id,
                source_file_id=source.source_file_id,
                match_label="M1",
                races_played=12,
            )
            session.add(game)
            session.flush()
            side = MatchTeam(
                match_id=game.match_id,
                team_season_entry_id=second["entries"][0]["entry_id"],
                raw_team_key="A",
            )
            session.add(side)
            session.flush()
        reject(
            MatchTeam(
                match_id=game.match_id,
                team_season_entry_id=first["entries"][0]["entry_id"],
                raw_team_key="B",
            )
        )
        reject(
            MatchPlayer(
                match_team_id=side.match_team_id, player_id=player.player_id, friend_code_raw="test"
            )
        )
        with db.SessionLocal() as session:
            self.assertIsNone(session.get(Match, game.match_id))
            self.assertIsNone(session.scalar(select(SourceFile)))
            from tournament_setup import resolve

            resolve(session, "ctc", "cup")
            self.assertIsNone(session.scalar(select(Match)))
        with db.SessionLocal() as session:
            resolve(session, "gsc", "cup")
            self.assertEqual(session.scalar(select(Match.match_id)), game.match_id)
