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
            for path in paths:
                draft = path.replace("/admin", "")
                self.assertEqual(client.get(draft).status_code, 404)
                self.assertEqual(client.get(draft + "/stats").status_code, 404)
                self.assertEqual(client.get(draft + "/analytics/track-analytics").status_code, 404)
                self.assertEqual(client.get(draft.rsplit("/", 1)[0]).json, [])
            with db.SessionLocal.begin() as session:
                teams = [Team(canonical_name=f"Field {n}", canonical_tag=f"T{n}") for n in range(8)]
                session.add_all(teams)
            event_path = paths[0] + "-draw"
            field = [
                dict(team_id=t.team_id, tag=t.canonical_tag, name=t.canonical_name, players=[])
                for t in teams
            ]
            cup = save(event_path, data | {"entries": field})
            # A valid user tag can match a former temporary tag used during swaps.
            tag_path = event_path + "-tags"
            entries = save(tag_path, data | {"entries": field[:2]})["entries"]
            entries[0]["tag"] = f"__draft_{entries[1]['entry_id']}"
            save(tag_path, data | {"revision": 1, "entries": entries})
            entries[0]["tag"], entries[1]["tag"] = entries[1]["tag"], entries[0]["tag"]
            swapped = save(tag_path, data | {"revision": 2, "entries": entries})
            self.assertEqual(swapped["entries"], entries)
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
            self.assertEqual(saved["review"], construct()["review"])
            self.assertEqual(
                client.get(paths[1] + "-draw/construction", headers=headers).status_code, 404
            )
            self.assertEqual(client.get(url + "?league=gsc", headers=headers).status_code, 400)
            construct(
                "save",
                400,
                revision=2,
                scores={preview["config"]["fixtures"][0]["key"]: [[100, 50]]},
            )
            construct(
                "publish",
                400,
                revision=2,
                config=saved["config"] | {"meetings": 2},
                review=saved["review"],
            )
            meetings = saved["config"]["fixtures"]
            partial = construct(
                "preview", revision=2, config=saved["config"] | {"fixtures": meetings[1:]}
            )
            construct(
                "publish", 400, revision=2, config=partial["config"], review=partial["review"]
            )
            self.assertEqual(len(partial["missing"]), 1)
            self.assertEqual(construct()["revision"], 2)
            construct("save", 400, revision=1, config=preview["config"])
            current = construct()
            config = current["config"]
            key = config["fixtures"][0]["key"]
            config["times"][key] = {"start": "2027-08-01T19:00"}
            preview = construct("preview", revision=2, config=config)
            live = construct("publish", revision=2, config=config, review=preview["review"])
            self.assertEqual(live["ids"], saved["ids"])
            entry = client.get("/api/admin/tournaments/ctc/cup-draw/entry", headers=headers)
            self.assertEqual(entry.status_code, 200, entry.data)
            slots = entry.get_json()["slots"]
            self.assertEqual([s["number"] for s in slots if not s["blocked"]], [1] * 28)
            self.assertEqual(live["calendar"][key]["start"], "2027-08-01T23:00:00+00:00")
            construct("confirm", 400, revision=3, review=construct()["review"])
            construct("save", 400, revision=3, config=config | {"qualifiers": 4})
            res = construct("simulate", revision=3, trial_seeds=True)
            self.assertEqual(len(res["seeds"]), 6)
            self.assertEqual(construct()["seeds"], [])
            from archive_storage import LocalArchiveStorage
            from models import PlayerFriendCode, Track
            from tournament_setup import resolve

            folder = self.enterContext(tempfile.TemporaryDirectory())
            self.enterContext(patch("routes.reviews.SessionLocal", db.SessionLocal))
            self.enterContext(patch("stats_db.SessionLocal", db.SessionLocal))
            self.enterContext(
                patch(
                    "routes.reviews.get_archive_storage",
                    return_value=LocalArchiveStorage(Path(folder)),
                )
            )
            public = event_path.replace("/admin", "")
            catalog = client.get(public + "/entry").json
            with db.SessionLocal.begin() as session:
                owner = resolve(session, "ctc", "cup-draw")
                session.add(Track(league_code="ctc", canonical_name="Test Circuit"))
                for index, entry in enumerate([t["id"] for t in catalog["teams"]]):
                    for n in range(5):
                        player = Player(canonical_name=f"Driver {index}-{n}")
                        session.add(player)
                        session.flush()
                        session.add(
                            PlayerFriendCode(
                                player_id=player.player_id,
                                friend_code=f"1234-5678-{index * 5 + n:04}",
                            )
                        )
                        session.add(
                            PlayerSeasonEntry(
                                tournament_id=owner.tournament_id,
                                team_season_entry_id=entry,
                                player_id=player.player_id,
                                roster_active=True,
                            )
                        )
            catalog = client.get(public + "/entry").json
            import sys

            for module in tuple(sys.modules.values()):
                if (
                    module
                    and getattr(module, "__file__", None)
                    and "SessionLocal" in vars(module)
                    and Path(module.__file__).resolve().parent == Path(__file__).parent
                ):
                    self.enterContext(patch.object(module, "SessionLocal", db.SessionLocal))

            # Supply real league participation for both hosts before importing the events.
            # Shared registrations exercise the profile and track readers as well as standings.
            from import_json_to_db import import_editor_match
            from match_upload import prepare_upload_document

            first_slot = next(g for g in catalog["slots"] if not g["blocked"])
            for host in ("ctc", "gsc"):
                seed = self.scorecard(catalog, first_slot, 12)
                seed.pop("tournament")
                if host == "gsc":
                    seed["tracks"] = ["Division circuit"] * 12
                    with db.SessionLocal.begin() as session:
                        session.add(Track(league_code=host, canonical_name="Division circuit"))
                seed.update(
                    league=host, season="s2", division="d1", match_number=1, match_label="Fixture 1"
                )
                document = prepare_upload_document(seed)
                with db.SessionLocal.begin() as session:
                    import_editor_match(
                        session,
                        seed,
                        source_path=document.source_path,
                        source_filename=document.filename,
                        file_sha256=document.fingerprint,
                    )

            def baseline():
                result = {}
                for league in ("ctc", "gsc"):

                    def capture(endpoint, args):
                        result_key = (league, endpoint, tuple(args.items()))
                        response = client.get(
                            "/api/" + endpoint, query_string={"league": league} | args
                        )
                        self.assertEqual(response.status_code, 200, (endpoint, response.data[:140]))
                        result[result_key] = response.json
                        return response.json

                    selected = dict(season="s2", division="d1")
                    capture("seasons", {})
                    capture("player-directory", dict(all_scopes="1"))
                    for filters in ({}, selected):
                        for endpoint in (
                            "players",
                            "teams",
                            "tracks",
                            "divisions",
                            "standings",
                            "playoff-series",
                            "track-analytics",
                        ):
                            capture(endpoint, filters)
                        matches = capture("matches", filters)
                        detail = capture(f"matches/{matches[0]['match_id']}", filters)
                        team = detail["teams"][0]
                        for name, identifier, views in (
                            ("teams", team["team_id"], ("overview", "roster", "tracks")),
                            (
                                "players",
                                team["players"][0]["player_id"],
                                ("overview", "performance", "tracks"),
                            ),
                        ):
                            for panel in views:
                                capture(f"{name}/{identifier}/{panel}", filters)
                    capture("schedule", selected)
                self.assertEqual(len(result), 66)
                return result

            prior = baseline()
            gsc_path = paths[1] + "-shared"
            with db.SessionLocal() as session:
                resolve(session, "ctc", "cup-draw")
                members = sorted(
                    session.scalars(select(PlayerSeasonEntry)).all(),
                    key=lambda m: m.team_season_entry_id,
                )
                shared = [
                    dict(
                        team_id=t.team_id,
                        name=t.canonical_name,
                        tag=t.canonical_tag,
                        players=[
                            x.player_id for x in members if x.team_season_entry_id == row["id"]
                        ],
                    )
                    for t, row in zip(teams, catalog["teams"])
                ]
            gsc_draft = save(gsc_path, data | dict(entries=shared))
            other = gsc_path + "/construction"
            draft = client.get(other, headers=headers).json
            publication = client.post(
                other,
                headers=headers,
                json=dict(
                    action="publish",
                    revision=gsc_draft["revision"],
                    config=draft["config"],
                    review=draft["review"],
                ),
            )
            self.assertEqual(publication.status_code, 200, publication.data)
            other_public = gsc_path.replace("/admin", "")
            # Change the live field to groups only, then restore the bracket before scoring.
            live_draw = publication.json
            for config in ({"mode": "groups"}, draft["config"]):
                revision = live_draw["revision"]
                preview = client.post(
                    other,
                    headers=headers,
                    json=dict(action="preview", revision=revision, config=config),
                )
                self.assertEqual(preview.status_code, 200, preview.data)
                self.assertTrue(preview.json["draw_changed"])
                self.assertEqual(client.get(other_public).json["calendar"], live_draw["calendar"])
                change = dict(
                    revision=revision,
                    config=preview.json["config"],
                    reason="Correct stage sequence",
                    review=preview.json["review"],
                )
                self.assertEqual(
                    client.post(
                        other, headers=headers, json=dict(action="save", **change)
                    ).status_code,
                    400,
                )
                without_reason = dict(change, action="publish", reason=" ")
                rejected = client.post(other, headers=headers, json=without_reason)
                self.assertEqual(rejected.status_code, 400)
                self.assertIn("reason", rejected.get_data(as_text=True))
                updated = client.post(other, headers=headers, json=dict(action="publish", **change))
                self.assertEqual(updated.status_code, 200, updated.data)
                live_draw = updated.json
                self.assertEqual(live_draw["published_revision"], revision + 1)
                self.assertEqual(client.get(other_public).json["calendar"], live_draw["calendar"])
                self.assertEqual(set(live_draw["ids"]), set(live_draw["calendar"]))
            other_catalog = client.get(other_public + "/entry").json
            other_slot = next(g for g in other_catalog["slots"] if not g["blocked"])
            game_doc = self.scorecard(other_catalog, other_slot, 7)
            with db.SessionLocal.begin() as session:
                session.add(Track(league_code="gsc", canonical_name="Test Circuit"))
            preflight = client.post(other_public + "/matches/preview", json=dict(match=game_doc))
            self.assertEqual(preflight.status_code, 200, preflight.data)
            other_commit = client.post(
                gsc_path + "/matches/commit",
                headers=headers,
                json=dict(
                    match=game_doc,
                    expected_preview_fingerprint=preflight.json["preview"]["fingerprint"],
                ),
            )
            self.assertEqual(other_commit.status_code, 200, other_commit.data)
            other_feed = gsc_path + "/database-additions"
            self.assertEqual(client.get(other_feed).status_code, 401)
            self.assertEqual(
                client.get(other_feed.replace("/gsc/", "/ctc/"), headers=headers).status_code, 400
            )
            self.assertEqual(
                client.get(other_feed, headers=headers).json, other_commit.json["additions"]
            )
            self.assertTrue(
                any(row["entity_type"] == "match" for row in other_commit.json["additions"])
            )
            # All eight registrations, including six unplayed teams, must survive head-only staging.
            import json

            from tournament_archive import export_event, restore_event

            with db.SessionLocal.begin() as session:
                empty_route = (other_catalog["host"], other_catalog["event"])
                provider = LocalArchiveStorage(Path(folder))
                private = export_event(session, *empty_route, provider, None)
            isolated = PostgreSQLTestDatabase()
            self.addCleanup(isolated.close)
            Base.metadata.drop_all(isolated.engine)
            copy_url = (
                make_url(isolated.database_url)
                .update_query_dict({"options": f"-csearch_path={isolated.schema}"})
                .render_as_string(hide_password=False)
            )
            with patch.dict(os.environ, {"DATABASE_URL": copy_url}):
                command.upgrade(
                    Config(str(Path(__file__).resolve().parents[1] / "alembic.ini")), "head"
                )
            event.listen(isolated.SessionLocal, "do_orm_execute", scope_statement)
            with isolated.SessionLocal.begin() as session:
                recovered = restore_event(
                    session,
                    empty_route,
                    json.loads(private),
                    LocalArchiveStorage(Path(folder) / "shared-restored"),
                    None,
                )
                appeared = set(session.scalars(select(MatchTeam.team_season_entry_id).join(Match)))
                self.assertEqual(len({t["id"] for t in recovered["teams"]} - appeared), 6)
                self.assertEqual(len(session.scalars(select(PlayerSeasonEntry)).all()), 40)
            self.assertEqual(
                client.post(public + "/matches/preview", json=dict(match=game_doc)).status_code, 400
            )
            for slot in catalog["slots"]:
                if slot["blocked"]:
                    continue
                doc = self.scorecard(catalog, slot, 12)
                result = client.post(public + "/matches/preview", json=dict(match=doc))
                self.assertEqual(result.status_code, 200, result.data)
                result = client.post(
                    event_path + "/matches/commit",
                    headers=headers,
                    json=dict(
                        match=doc,
                        expected_preview_fingerprint=result.json["preview"]["fingerprint"],
                    ),
                )
                self.assertEqual(result.status_code, 200, result.data)
            official = construct()
            self.assertTrue(official["group_complete"])
            self.assertEqual(official["seeds"], [])
            projected = client.get(public).json
            self.assertTrue(all(projected["series"][0]["teams"]))
            self.assertEqual(projected["seeds"], [])
            self.assertEqual([row["wins"] for row in official["table"]], list(range(7, -1, -1)))
            body = dict(revision=3, review=official["review"], config=official["config"])
            construct("confirm", 400, **(body | {"review": "stale"}))
            confirmed = construct("confirm", **body)
            self.assertEqual(confirmed["seeds"], [row["entry_id"] for row in cup["entries"][:6]])
            self.assertEqual(construct()["confirmed"]["entries"], confirmed["seeds"])
            self.assertEqual(client.get(public + "/entry").status_code, 200)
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
            edited = construct("save", revision=4, config=rescheduled)
            self.assertEqual(edited["changes"], [other])
            self.assertEqual(edited["published_revision"], 3)
            self.assertEqual(client.get(public).json["calendar"], live["calendar"])
            self.assertEqual(
                client.get(public + "?league=" + paths[1].split("/")[-2]).status_code, 400
            )
            self.assertEqual(edited["ids"], live["ids"])
            test = construct(
                "simulate",
                revision=5,
                scores={k: [v[0][::-1]] for k, v in official["results"].items()},
            )
            self.assertTrue(test["affected"])
            manual = construct("preview", revision=5, config=edited["config"])
            self.assertEqual(manual["date_changes"][0]["key"], other)
            self.assertEqual(manual["date_changes"][0]["after"]["start"], "2027-08-10T18:00")
            self.assertEqual(manual["confirmed"]["entries"], confirmed["seeds"])
            self.assertEqual(construct()["seeds"], confirmed["seeds"])
            revised = construct(
                "publish",
                revision=5,
                config=edited["config"],
                review=construct()["review"],
            )
            self.assertEqual(revised["published_revision"], 6)
            self.assertEqual(client.get(public).json["calendar"], revised["calendar"])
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

            self.exercise_entry(db, client, headers, event_path, folder)
            logs = client.get(event_path + "/matches", headers=headers)
            self.assertEqual(logs.status_code, 200, logs.data)
            self.assertEqual(len(logs.json), 34)
            item = sorted(logs.json, key=lambda r: r["id"])[28]

            def withdraw(item, expected):
                path = event_path + "/matches/" + str(item["id"])
                fingerprint = client.get(path, headers=headers).json["fingerprint"]
                response = client.post(
                    path + "/withdraw",
                    json=dict(
                        expected_source_fingerprint=fingerprint, reason="Revisit seed ruling"
                    ),
                    headers=headers,
                )
                self.assertEqual(response.status_code, expected, response.data)

            withdraw(item, 400)
            construct("reopen", 400, revision=6, reason="Revisit tie order")
            feed = event_path + "/database-additions"
            recent = client.get(feed + "?limit=500", headers=headers).json
            removed = sorted(logs.json, key=lambda r: r["id"], reverse=True)[:6]
            for item in removed:
                withdraw(item, 200)
            withdrawn_ids = {row["id"] for row in removed}
            detached_ids = {row["id"] for row in recent if row["match_id"] in withdrawn_ids}
            self.assertTrue(detached_ids)
            for endpoint in (feed, "/api/database-additions"):
                activity = client.get(endpoint + "?limit=500", headers=headers).json
                self.assertTrue(detached_ids.isdisjoint(row["id"] for row in activity))
            reopened = construct("reopen", revision=12, reason="Revisit tie order")
            self.assertIsNone(reopened["confirmed"])
            self.assertEqual(len(reopened["results"]), 28)
            self.assertEqual(client.get(public + "/entry").json["revision"], 13)
            for url, count, race_count in [(public, 28, 336), (other_public, 1, 7)]:
                response = client.get(url)
                self.assertEqual(response.status_code, 200, response.data[:150])
                payload = response.json
                self.assertEqual(len(payload["matches"]), count)
                self.assertEqual(sum(t["played"] for t in payload["table"]), count * 2)
                self.assertNotIn("races", payload["matches"][0])
                totals = client.get(url + "/stats").json
                races = totals["races"]
                self.assertEqual(
                    sum(r["points"] for r in totals["players"] if r["role"] == "all"),
                    race_count * 61,
                )
                self.assertEqual(client.get(url + "/stats?round=playoffs").json["races"], [])
                self.assertEqual(client.get(url + "/stats?minimum=1/0").status_code, 400)
                self.assertEqual(len(races), race_count)
                self.assertEqual(
                    sum(p["points"] for race in races for p in race["players"]), race_count * 61
                )
                self.assertNotIn("friend_code", response.text)
                self.assertNotIn("reason", payload)
                self.assertEqual(client.get(url + "?season=s2").status_code, 400)
                host = url.rsplit("/", 1)[0]
                active_cards = {e["slug"]: e["status"] for e in client.get(host).json}
                self.assertEqual(active_cards[url.split("/")[-1]], "in progress")
            for scope, other in [(public, other_public), (other_public, public)]:
                match_races = 12 if scope == public else 7
                board = client.get(scope + "/stats?summary=1").json["leaderboard"][0]
                lookup = dict(
                    player_id=board["player_id"], team_season_entry_id=board["team_season_entry_id"]
                )
                self.assertEqual(client.get(other + "/audit", query_string=lookup).status_code, 400)
                metrics = scope + "/analytics/"
                for resource in (
                    "teams",
                    "player-directory",
                    "team-scopes",
                    "tracks",
                    "track-analytics",
                    f"players/{board['player_id']}/overview",
                    f"players/{board['player_id']}/performance",
                    f"players/{board['player_id']}/tracks",
                ):
                    response = client.get(metrics + resource)
                    self.assertEqual(response.status_code, 200, (resource, response.data[:250]))
                    self.assertTrue(response.json, resource)
                player_url = metrics + f"players/{board['player_id']}/overview"
                profile = client.get(player_url).json
                self.assertIsNone(profile["identity"]["primary_friend_code"])
                self.assertEqual(profile["identity"]["friend_codes"], [])
                self.assertEqual(profile["metrics"]["races"], board["team_races"])
                self.assertEqual(
                    client.get(player_url + "?role=bagger").json["metrics"]["races"], 0
                )
                self.assertEqual(
                    client.get(player_url + "?round=playoffs").json["metrics"]["races"], 0
                )
                analysis = client.get(metrics + "track-analytics").json
                self.assertEqual(
                    analysis["summary"]["races"], 336 if scope == public else match_races
                )
                self.assertEqual(
                    client.get(metrics + "track-analytics?round=playoffs").json["summary"]["races"],
                    0,
                )
                self.assertEqual(client.get(metrics + "track-analytics?round=bad").status_code, 400)
                who = client.get(metrics + "player-directory").json[0]["name"]
                for role in ("runner", "bagger"):
                    for stage in ("total", "round_robin"):
                        params = dict(name=who, role=role, round=stage)
                        report = client.get(metrics + "player-report", query_string=params)
                        self.assertEqual(report.status_code, 200, report.data[:250])
                        for key, path in (("tracks", "player"), ("average", "player-avg")):
                            legacy = client.get(metrics + path, query_string=params)
                            self.assertEqual(legacy.status_code, 200)
                            self.assertEqual(report.json[key], legacy.json)
                entry = client.get(metrics + "team-scopes").json[0]
                tid = entry["team_id"]
                course = analysis["tracks"][0]["track_id"]
                for invalid in (
                    "season=s1",
                    "division=d1",
                    "round=total&round=playoffs",
                    "match_set=regular",
                ):
                    self.assertEqual(client.get(metrics + "tracks?" + invalid).status_code, 400)
                self.assertEqual(client.get(metrics + "matches").status_code, 404)
                self.assertEqual(
                    client.get(metrics + "track-analytics?round=round_robin").json["summary"],
                    analysis["summary"],
                )
                self.assertEqual(client.get(metrics + "player-directory?round=playoffs").json, [])
                self.assertEqual(client.get(scope).json["teams"][0]["team_id"], tid)
                self.assertEqual(client.get(metrics + "teams/99999999/overview").status_code, 404)
                self.assertEqual(client.get(metrics + "players/99999999/overview").status_code, 404)
                for resource, params in [
                    ("top-tracks", {"track": analysis["tracks"][0]["track_name"]}),
                    ("top-teams-on-track", {"track": analysis["tracks"][0]["track_name"]}),
                    ("player", {"name": who}),
                    ("player-avg", {"name": who}),
                    ("top-team-tracks", {"team": entry["clan_tag"]}),
                    ("top-team-players", {"team": entry["clan_tag"]}),
                    ("track-analytics", {"team_id": tid}),
                    (f"tracks/{course}/analytics", {}),
                    (f"teams/{tid}/overview", {}),
                    (f"teams/{tid}/tracks", {}),
                    (f"teams/{tid}/roster", {}),
                ]:
                    response = client.get(metrics + resource, query_string=params)
                    self.assertEqual(response.status_code, 200, (resource, response.data[:250]))
                mid = client.get(scope).json["matches"][0]["id"]
                self.assertEqual(
                    len(client.get(scope + f"/stats?match={mid}").json["races"]), match_races
                )
                self.assertEqual(client.get(other + f"/stats?match={mid}").status_code, 404)
                self.assertEqual(client.get(other + f"/matches/{mid}").status_code, 404)
                detail = client.get(scope + f"/matches/{mid}")
                self.assertEqual(detail.status_code, 200, detail.data[:180])
                self.assertEqual(len(detail.json["tracks"]), match_races)
                summary = client.get(scope + "/stats?summary=1").json
                self.assertEqual(summary["races"], [])
                self.assertEqual(len(summary["leaderboard"]), 40 if scope == public else 10)
                self.assertEqual(
                    summary["leaderboard"][0]["team_races"], 84 if scope == public else match_races
                )
            self.assertEqual(baseline(), prior)
            # Use the unseeded second host so the awards also exercise real group rankings.
            outstanding = [
                g
                for g in client.get(other_public + "/entry").json["slots"]
                if not g["blocked"] and g["round"] == "round_robin"
            ]
            for game, kind, outcome in zip(
                outstanding, ["mutual_tie", "free_win", "free_win"], [(0, 0), (150, 0), (0, 150)]
            ):
                award = self.scorecard(other_catalog, game, 0)
                award["result_type"] = kind
                for (tag, side), score in zip(award["teams"].items(), outcome):
                    side.update(players={}, total_score=score)
                    if score:
                        award["free_win_winner"] = tag
                preview = client.post(other_public + "/matches/preview", json=dict(match=award))
                self.assertEqual(preview.status_code, 200, preview.data)
                response = client.post(
                    gsc_path + "/matches/commit",
                    headers=headers,
                    json=dict(
                        match=award,
                        expected_preview_fingerprint=preview.json["preview"]["fingerprint"],
                    ),
                )
                self.assertEqual(response.status_code, 200, response.data)
                snapshot = client.get(other_public).json
                row = next(g for g in snapshot["matches"] if g["id"] == response.json["match_id"])
                self.assertEqual(row["result_type"], kind)
                self.assertEqual(row["count"], 0)
                if kind == "mutual_tie":
                    self.assertEqual(sum(row["standings"].values()), 0)
                self.assertEqual(len(client.get(other_public + "/stats").json["races"]), 7)
            self.assertGreaterEqual(len(outstanding), 3)

        with db.SessionLocal() as session:
            self.assertIn("A", session.scalars(select(TeamSeasonEntry.clan_tag)).all())
            self.assertEqual(len(session.scalars(select(PlayerSeasonEntry)).all()), 20)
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
            self.assertEqual(len(session.scalars(select(SourceFile)).all()), 2)
            from tournament_setup import resolve

            resolve(session, "ctc", "cup")
            self.assertIsNone(session.scalar(select(Match)))
        with db.SessionLocal() as session:
            resolve(session, "gsc", "cup")
            self.assertEqual(session.scalar(select(Match.match_id)), game.match_id)

    @patch("import_json_to_db.lookup_mkc_player", return_value={"status": "not_found"})
    def exercise_entry(self, db, client, headers, event_path, folder, _profile_lookup):
        from copy import deepcopy

        from archive_storage import LocalArchiveStorage
        from models import PlayerFriendCode
        from tournament_setup import resolve

        public = event_path.replace("/admin", "")
        catalog = client.get(public + "/entry").get_json()
        slot = next(row for row in catalog["slots"] if not row["blocked"])
        doc = self.scorecard(catalog, slot, 16)
        identity = doc["tournament"]
        # Roster status is managed outside the tournament uploader.

        with db.SessionLocal.begin() as session:
            resolve(session, identity["host"], identity["event"])
            session.query(PlayerSeasonEntry).filter_by(tournament_id=identity["id"]).update(
                {"roster_active": False}
            )
        # Switching teams with a known friend code is not an identity addition.

        switched = deepcopy(doc)
        left, right = [team["players"] for team in switched["teams"].values()]
        left_code, right_code = next(iter(left)), next(iter(right))
        left[right_code] = left.pop(left_code)
        right[left_code] = right.pop(right_code)
        check = client.post(public + "/matches/new-entries", json=dict(match=switched))
        self.assertEqual(check.json, {"new_entries": []})
        trial = client.post(public + "/matches/preview", json=dict(match=switched))
        self.assertEqual(trial.status_code, 200, trial.data)
        self.assertEqual(len(trial.json["match"]["tracks"]), 16)
        with db.SessionLocal() as session:
            resolve(session, identity["host"], identity["event"])
            self.assertEqual(
                session.query(PlayerSeasonEntry).filter_by(tournament_id=identity["id"]).count(), 40
            )
        # A new code can be approved as a link to a player already on this team.

        linked = deepcopy(doc)
        side = next(iter(linked["teams"].values()))["players"]
        alternate = "4321-9876-0001"
        side[alternate] = side.pop(left_code)
        driver = next(row for row in slot["roster"] if row["code"] == left_code)
        request_body = dict(match=linked, player_identity_links={alternate: driver["player_id"]})
        proposal = client.post(public + "/matches/new-entries", json=request_body)
        self.assertEqual(proposal.status_code, 200, proposal.data)
        (link,) = proposal.json["new_entries"]
        self.assertEqual(link["kind"], "existing_player_new_friend_code")
        request_body["approved_new_entries"] = [link["key"]]
        trial = client.post(public + "/matches/preview", json=request_body)
        self.assertEqual(trial.status_code, 200, trial.data)
        with db.SessionLocal() as session:
            self.assertIsNone(
                session.scalar(select(PlayerFriendCode).filter_by(friend_code=alternate))
            )
        # A wrong total, GP or schedule must fail before importing any rows.
        for invalid in (
            dict(scheduled_start="2000-01-01T00:00:00Z"),
            dict(free_win_winner="unexpected"),
        ):
            self.assertEqual(
                client.post(
                    public + "/matches/preview", json=dict(match=doc | invalid)
                ).status_code,
                400,
            )
        tied = self.scorecard(catalog, slot, 0)
        for side in tied["teams"].values():
            side.update(players={}, total_score=0)
        tied["result_type"] = "mutual_tie"
        self.assertEqual(
            client.post(public + "/matches/preview", json=dict(match=tied)).status_code, 400
        )
        for winner in slot["teams"]:
            award = self.scorecard(catalog, slot, 0)
            for key, side in award["teams"].items():
                side["players"] = {}
                if next(t for t in catalog["teams"] if t["id"] == winner)["tag"] == key:
                    side["total_score"] = 150
                    award["free_win_winner"] = key
            award["result_type"] = "free_win"
            response = client.post(public + "/matches/preview", json=dict(match=award))
            self.assertEqual(response.status_code, 200, response.data)
            self.assertEqual(response.json["match"]["tracks"], [])
            self.assertEqual(response.json["match"]["result_type"], "free_win")
            bad = deepcopy(award)
            bad["teams"][award["free_win_winner"]]["missing_player_scores"] = [3]
            self.assertEqual(
                client.post(public + "/matches/preview", json=dict(match=bad)).status_code, 400
            )
        from tournament_entry import ROOM_POINTS

        partial = self.scorecard(catalog, slot, 7)
        side = list(partial["teams"].values())[1]
        # Named disconnect, absent substitute and team award are separate facts.
        for team in partial["teams"].values():
            for person in team["players"].values():
                position = person["race_positions"][0]
                person["race_scores"][0] = ROOM_POINTS[9][position - 1] if position < 10 else 3
                if position == 10:
                    person["race_positions"][0] = None
                person["total_score"] = sum(person["race_scores"])
            team["total_score"] = sum(person["total_score"] for person in team["players"].values())
        side["missing_player_results"] = [dict(race_number=1, score=3, reason="short_roster")]
        side["missing_player_scores"] = [3] + [None] * 6
        side["total_score"] += 3
        partial_preview = client.post(public + "/matches/preview", json=dict(match=partial))
        self.assertEqual(partial_preview.status_code, 200, partial_preview.data)
        for legacy_only in ("missing_player_results", "missing_player_scores"):
            legacy = deepcopy(partial)
            del list(legacy["teams"].values())[1][legacy_only]
            response = client.post(public + "/matches/preview", json=dict(match=legacy))
            self.assertEqual(response.status_code, 200, response.data)
        # A null/null bench race is distinct from an unplaced result worth three.
        first = next(iter(partial["teams"].values()))
        lead = next(iter(first["players"].values()))
        replacement = deepcopy(lead)
        for racer, empty in ((lead, {5, 6}), (replacement, set(range(5)))):
            for i in empty:
                for field in ("race_scores", "race_positions", "race_roles"):
                    racer[field][i] = None
            racer["gp_scores"] = [racer["race_scores"][:4], racer["race_scores"][4:]]
            racer["total_score"] = sum(s or 0 for s in racer["race_scores"])
        with db.SessionLocal() as session:
            resolve(session, identity["host"], identity["event"])
            substitute = session.scalar(
                select(PlayerFriendCode.friend_code)
                .join(PlayerSeasonEntry, PlayerSeasonEntry.player_id == PlayerFriendCode.player_id)
                .where(
                    PlayerSeasonEntry.tournament_id == identity["id"],
                    PlayerSeasonEntry.team_season_entry_id.not_in(slot["teams"]),
                )
            )
        first["players"][substitute] = replacement
        short = client.post(public + "/matches/preview", json=dict(match=partial))
        self.assertEqual(short.status_code, 200, short.data)
        side["total_score"] += 3
        self.assertEqual(
            client.post(public + "/matches/preview", json=dict(match=partial)).status_code, 400
        )
        for overtime in (1, 7, 12, 16, 20):
            extended = self.scorecard(catalog, slot, overtime)
            self.assertEqual(
                client.post(public + "/matches/preview", json=dict(match=extended)).status_code, 200
            )
            first, second = extended["teams"].values()
            first["penalties"] = first["total_score"] - second["total_score"]
            first["total_score"] = second["total_score"]
            self.assertEqual(
                client.post(public + "/matches/preview", json=dict(match=extended)).status_code, 400
            )
        sides = doc["teams"]
        for change in ({"revision": 5}, {"number": 2}, {"host": "gsc"}, {"id": identity["id"] + 1}):
            bad = doc | {"tournament": identity | change}
            self.assertEqual(
                client.post(public + "/matches/preview", json=dict(match=bad)).status_code, 400
            )
        for field in ("division", "season", "league"):
            self.assertEqual(
                client.post(
                    public + "/matches/preview", json=dict(match=doc | {field: "other"})
                ).status_code,
                400,
            )
        self.assertEqual(client.post("/api/matches/preview", json=dict(match=doc)).status_code, 400)
        inbox = event_path + "/review-submissions/"
        payload = dict(match=doc, warnings_acknowledged=True)
        unrelated = client.post(public + "/review-submissions", json=payload)
        self.assertEqual(unrelated.status_code, 202, unrelated.data)
        ticket = unrelated.json["receipt"]
        self.assertEqual(
            client.get("/api/admin/review-submissions/" + ticket, headers=headers).status_code, 404
        )
        self.assertEqual(client.get(inbox + ticket).status_code, 401)
        self.assertEqual(
            client.post(inbox + ticket + "/claim", json={}, headers=headers).status_code, 200
        )
        self.assertEqual(
            client.post(
                inbox + ticket + "/reject", json=dict(note="Check penalty"), headers=headers
            ).status_code,
            200,
        )
        self.assertEqual(client.get(inbox + ticket, headers=headers).json["status"], "rejected")
        self.assertEqual(
            client.get(public + "/review-submissions/" + ticket).json["status"], "rejected"
        )
        untouched = next(
            g for g in client.get(public + "/entry").json["slots"] if g["key"] == slot["key"]
        )
        self.assertEqual(untouched["number"], 1)
        racers = next(iter(doc["teams"].values()))["players"]
        debut = "9876-5432-1000"
        racers[debut] = racers.pop(next(iter(racers))) | {"table_name": "Debut"}
        for number in (1, 2):
            identity["number"] = number
            preflight = client.post(public + "/matches/new-entries", json=dict(match=doc))
            self.assertEqual(preflight.status_code, 200, preflight.data)
            additions = preflight.json["new_entries"]
            self.assertEqual([e["friend_code"] for e in additions], [debut] if number == 1 else [])
            if number == 1:
                denied = client.post(public + "/matches/preview", json=dict(match=doc))
                self.assertEqual(denied.status_code, 400)
            payload = dict(match=doc, approved_new_entries=[e["key"] for e in additions])
            preview = client.post(public + "/matches/preview", json=payload)
            self.assertEqual(preview.status_code, 200, preview.data)
            self.assertEqual(len(preview.json["match"]["tracks"]), 16)
            payload["expected_preview_fingerprint"] = preview.json["preview"]["fingerprint"]
            outdated = client.post(
                public + "/review-submissions",
                json=payload
                | {
                    "match": doc | dict(review_notes="Changed since preview"),
                    "warnings_acknowledged": True,
                },
            )
            self.assertEqual(outdated.status_code, 400)
            queue = client.post(
                public + "/review-submissions",
                json=dict(
                    match=doc,
                    warnings_acknowledged=True,
                    expected_preview_fingerprint=payload["expected_preview_fingerprint"],
                ),
            )
            self.assertEqual(queue.status_code, 202, queue.data)
            url = event_path + "/review-submissions/" + queue.json["receipt"] + "/accept"
            if number == 1:
                stale = client.post(
                    url, json=payload | dict(submitted_fingerprint="wrong"), headers=headers
                )
                self.assertEqual(stale.status_code, 400)
                unapproved = client.post(
                    url, json=payload | {"approved_new_entries": []}, headers=headers
                )
                self.assertEqual(unapproved.status_code, 400, unapproved.data)
                from concurrent.futures import ThreadPoolExecutor
                from threading import Barrier

                ready = Barrier(2)

                def submit(_):
                    with app.test_client() as browser:
                        ready.wait(timeout=10)
                        return browser.post(url, json=payload, headers=headers)

                with ThreadPoolExecutor(2) as executor:
                    replies = list(executor.map(submit, range(2)))
                self.assertEqual(sorted(reply.status_code for reply in replies), [200, 400])
                response = next(reply for reply in replies if reply.status_code == 200)
            else:
                response = client.post(url, json=payload, headers=headers)
            self.assertEqual(response.status_code, 200, response.data)
            self.assertEqual(client.post(url, json=payload, headers=headers).status_code, 400)
        self.assertTrue(
            next(s for s in client.get(public + "/entry").json["slots"] if s["key"] == slot["key"])[
                "blocked"
            ]
        )

        url = event_path + "/matches/" + str(response.json["match_id"])
        original = client.get(url, headers=headers).json
        for field in ("label", "tracks", "review_notes", "import_status"):
            self.assertEqual(response.json["match"][field], original["detail"][field])
        self.assertEqual(response.json["message"], "Match committed and archived successfully.")
        feed = event_path + "/database-additions"
        latest = client.get(feed + "?limit=1", headers=headers).json
        self.assertEqual(latest, response.json["additions"][-1:])
        cursor = latest[0]["id"]
        self.assertFalse(client.get(feed + f"?after_id={cursor}", headers=headers).json)
        self.assertEqual(original["match"], doc)
        self.assertEqual(len(original["detail"]["tracks"]), 16)

        def saved_metadata():
            from models import DatabaseAdditionLog, ReviewSubmission

            match_id = response.json["match_id"]
            with db.engine.connect() as connection:
                return (
                    connection.scalar(select(Match.created_at).where(Match.match_id == match_id)),
                    set(
                        connection.scalars(
                            select(ReviewSubmission.submission_id).where(
                                ReviewSubmission.accepted_match_id == match_id
                            )
                        )
                    ),
                    set(
                        connection.scalars(
                            select(DatabaseAdditionLog.addition_log_id).where(
                                DatabaseAdditionLog.match_id == match_id
                            )
                        )
                    ),
                )

        original_time, original_reviews, original_logs = saved_metadata()
        self.assertTrue(original_time and original_reviews and original_logs)
        unchanged = client.post(
            url + "/preview",
            json=dict(
                match=original["match"],
                expected_source_fingerprint=original["fingerprint"],
                reason="Check original",
            ),
            headers=headers,
        )
        self.assertEqual(unchanged.status_code, 400, unchanged.data)
        self.assertIn("No match changes", unchanged.json["error"])
        doc["review_notes"] = "Corrected table"
        payload = dict(
            match=doc,
            expected_source_fingerprint=original["fingerprint"],
            reason="Table correction",
        )
        preview = client.post(url + "/preview", json=payload, headers=headers)
        self.assertEqual(preview.status_code, 200, preview.data)
        self.assertEqual(
            preview.json["preview"]["expected_source_fingerprint"], original["fingerprint"]
        )
        summary = preview.json["preview"]["edit_summary"]
        self.assertTrue(summary["changes"])
        self.assertTrue(summary["references_before"]["review_submissions"])
        self.assertEqual(summary["references_before"], summary["references_after"])
        self.assertEqual(client.get(feed + f"?after_id={cursor}", headers=headers).json, [])
        payload["expected_preview_fingerprint"] = preview.json["preview"]["fingerprint"]
        from phase3_maintenance import repair_accepted_archives
        from routes.reviews import get_archive_storage

        with patch.object(get_archive_storage(), "promote", side_effect=OSError("offline")):
            corrected = client.patch(url, json=payload, headers=headers)
        self.assertEqual(corrected.status_code, 202, corrected.data)
        self.assertEqual(corrected.json["status"], "updated")
        self.assertEqual(corrected.json["message"], "Match updated; its archive requires repair.")
        self.assertEqual(corrected.json["match"]["review_notes"], "Corrected table")
        updates = client.get(feed + f"?after_id={cursor}", headers=headers).json
        self.assertEqual(updates, corrected.json["additions"])
        self.assertEqual(updates[-1]["operation_type"], "edit")
        self.assertEqual(updates[-1]["match_id"], response.json["match_id"])
        self.assertEqual(updates[-1]["entity_type"], "match")
        league_feed = client.get("/api/database-additions", headers=headers).json
        league_ids = {row["id"] for row in league_feed}
        self.assertTrue(league_ids.isdisjoint(row["id"] for row in updates))
        self.assertEqual(repair_accepted_archives(db.SessionLocal, get_archive_storage()), (1, 0))
        created_at, reviews, logs = saved_metadata()
        self.assertEqual(created_at, original_time)
        self.assertEqual(reviews, original_reviews)
        self.assertTrue(original_logs.issubset(logs))
        self.assertEqual(client.patch(url, json=payload, headers=headers).status_code, 400)

        import json

        from models import Race
        from tournament_archive import export_event, restore_event

        target = PostgreSQLTestDatabase()
        self.addCleanup(target.close)
        route = (identity["host"], identity["event"])

        # Reverse the second game of a sweep. The same pairing must reopen at M3.
        def patch_winner(endpoint):
            current = client.get(endpoint, headers=headers).json
            changed = current["match"]
            leader, other = sorted(changed["teams"].values(), key=lambda t: -t["total_score"])
            leader["penalties"] = leader["total_score"] - other["total_score"] + 1
            leader["total_score"] = other["total_score"] - 1
            edit = dict(
                match=changed,
                reason="Official team penalty",
                expected_source_fingerprint=current["fingerprint"],
            )
            pre = client.post(endpoint + "/preview", json=edit, headers=headers)
            if pre.status_code != 200:
                return pre
            edit["expected_preview_fingerprint"] = pre.json["preview"]["fingerprint"]
            return client.patch(endpoint, json=edit, headers=headers)

        def play(game, catalog, count):
            result = self.scorecard(catalog, game, count)
            preview = client.post(public + "/matches/preview", json=dict(match=result))
            self.assertEqual(preview.status_code, 200, preview.data)
            accepted = client.post(
                event_path + "/matches/commit",
                headers=headers,
                json=dict(
                    match=result,
                    expected_preview_fingerprint=preview.json["preview"]["fingerprint"],
                ),
            )
            self.assertEqual(accepted.status_code, 200, accepted.data)
            return accepted.json["match_id"]

        self.assertEqual(patch_winner(url).status_code, 200)
        refreshed = client.get(public + "/entry").json
        third = next(g for g in refreshed["slots"] if g["key"] == slot["key"])
        self.assertEqual(third["number"], 3)
        deciding_id = play(third, refreshed, 20)
        event_view = client.get(public)
        self.assertEqual(event_view.status_code, 200, event_view.data[:200])
        series = next(s for s in event_view.json["series"] if s["key"] == slot["key"])
        self.assertEqual(sum(series["wins"]), 3)
        self.assertEqual(series["remaining"], 0)
        stage = client.get(public + "/stats", query_string={"round": series["round"]}).json
        for phase in ("round_robin", series["round"], "playoffs", "total"):
            board = client.get(public + "/stats", query_string={"round": phase, "summary": 1}).json[
                "leaderboard"
            ]
            player = next(
                (p for p in board if p["team_races"] == 52 and p["races_played"] == 52), board[0]
            )
            args = dict(
                round=phase,
                player_id=player["player_id"],
                team_season_entry_id=player["team_season_entry_id"],
            )
            response = client.get(public + "/audit", query_string=args)
            self.assertEqual(response.status_code, 200, response.data[:180])
            detail = response.json
            self.assertEqual(detail["player"], player)
            self.assertTrue(detail["reconciled"])
            self.assertEqual(detail["team_races"], player["team_races"])
            self.assertEqual(detail["round"], phase)
            self.assertEqual(
                client.get(
                    public + "/audit", query_string=args | {"team_season_entry_id": 2147483647}
                ).status_code,
                400,
            )
            self.assertEqual(
                client.get(
                    public + "/audit", query_string=args | {"round": "unpublished"}
                ).status_code,
                400,
            )
            if phase == series["round"]:
                self.assertEqual(detail["team_races"], 52)
                self.assertEqual(len(detail["matches"]), 3)
                self.assertEqual(max(len(m["races"]) for m in detail["matches"]), 20)
        self.assertEqual(
            client.get(public + "/audit", query_string=args | {"season": "s2"}).status_code, 400
        )
        # Compare shared dashboard totals with the independent public scorecard projection.
        for stage_code, expected in (
            ("round_robin", 336),
            (series["round"], 52),
            ("playoffs", 52),
            ("total", 388),
        ):
            request_args = {"round": stage_code}
            track_data = client.get(
                public + "/analytics/track-analytics", query_string=request_args
            )
            self.assertEqual(track_data.status_code, 200, track_data.data[:200])
            self.assertEqual(track_data.json["summary"]["races"], expected)
            self.assertEqual(sum(row["appearances"] for row in track_data.json["tracks"]), expected)
        self.assertEqual(len(stage["races"]), 52)
        self.assertEqual(len(client.get(public + "/stats").json["races"]), 388)
        self.assertEqual(sum(p["races"] for p in stage["players"] if p["role"] == "all"), 520)
        self.assertTrue(all(p["teamRaces"] == 52 for p in stage["players"]))
        self.assertEqual(
            client.get(public + "/stats?round=round_robin").json["players"][0]["teamRaces"], 84
        )
        self.assertEqual(client.get(public + "/stats?round=total&round=playoffs").status_code, 400)
        self.assertEqual(client.get(public + "/stats?division=d1").status_code, 400)
        active = client.get(public + "/entry").json
        other = next(g for g in active["slots"] if not g["blocked"] and g["round"] == slot["round"])
        for n in (1, 2):
            other["number"] = n
            play(other, active, 12)
        next_view = client.get(public + "/entry").json
        extended_detail = client.get(event_path + "/matches/" + str(deciding_id), headers=headers)
        self.assertEqual(extended_detail.status_code, 200, extended_detail.data)
        self.assertEqual(len(extended_detail.json["detail"]["tracks"]), 20)
        prior_slot = extended_detail.json["slot"]
        self.assertEqual(prior_slot["number"], 3)
        self.assertEqual({row["entry"] for row in prior_slot["roster"]}, set(prior_slot["teams"]))
        self.assertIn(client.get("/api/matches/" + str(deciding_id)).status_code, (400, 404))
        semi = next(g for g in next_view["slots"] if not g["blocked"])
        self.assertEqual(semi["number"], 1)
        play(semi, next_view, 12)
        conflict = patch_winner(event_path + "/matches/" + str(deciding_id))
        self.assertEqual(conflict.status_code, 400, conflict.data)
        self.assertEqual(
            next(g for g in client.get(public + "/entry").json["slots"] if g["key"] == semi["key"])[
                "number"
            ],
            2,
        )
        # Change a played semifinal to an award, preserving game identity and the actual winner.
        endpoint = (
            event_path
            + "/matches/"
            + str(
                next(
                    row["id"]
                    for row in client.get(public).json["matches"]
                    if row["key"] == semi["key"]
                )
            )
        )
        accepted_source = client.get(endpoint, headers=headers).json
        replacement = self.scorecard(next_view, semi, 0)
        replacement["result_type"] = "free_win"
        for index, (tag, side) in enumerate(replacement["teams"].items()):
            side.update(players={}, total_score=150 if index == 0 else 0)
            if not index:
                replacement["free_win_winner"] = tag
        replacement["tournament"] = accepted_source["match"]["tournament"]

        def replace(data):
            current = client.get(endpoint, headers=headers).json
            changes = dict(
                match=data,
                reason="Apply the adjudication",
                expected_source_fingerprint=current["fingerprint"],
            )
            preview = client.post(endpoint + "/preview", json=changes, headers=headers)
            self.assertEqual(preview.status_code, 200, preview.data)
            changes["expected_preview_fingerprint"] = preview.json["preview"]["fingerprint"]
            applied = client.patch(endpoint, json=changes, headers=headers)
            self.assertEqual(applied.status_code, 200, applied.data)

        replace(replacement)
        self.assertEqual(client.get(endpoint, headers=headers).json["detail"]["tracks"], [])
        self.assertEqual(
            client.get(endpoint, headers=headers).json["detail"]["result_type"], "free_win"
        )
        replace(accepted_source["match"])
        reinstated = client.get(endpoint, headers=headers).json
        self.assertEqual(reinstated["fingerprint"], accepted_source["fingerprint"])
        self.assertEqual(reinstated["match"], accepted_source["match"])
        replace(replacement)
        replace(accepted_source["match"] | dict(review_notes="Reinstated races"))
        replace(replacement | dict(review_notes="Award confirmed"))
        storage = LocalArchiveStorage(Path(folder))
        from models import MatchPlayer, RacePlayerResult
        from sqlalchemy import func
        from tournament_setup import resolve

        def totals(factory):
            with factory() as session:
                resolve(session, *route)
                return session.execute(
                    select(
                        RacePlayerResult.player_id, func.count(), func.sum(RacePlayerResult.score)
                    )
                    .join(
                        MatchPlayer, MatchPlayer.match_player_id == RacePlayerResult.match_player_id
                    )
                    .join(MatchTeam, MatchTeam.match_team_id == MatchPlayer.match_team_id)
                    .join(Match, Match.match_id == MatchTeam.match_id)
                    .where(Match.tournament_id == identity["id"])
                    .group_by(RacePlayerResult.player_id)
                    .order_by(RacePlayerResult.player_id)
                ).all()

        aggregate = totals(db.SessionLocal)
        self.assertEqual(sum(row[1] for row in aggregate), (28 * 12 + 32 + 20 + 24) * 10)
        self.assertEqual(sum(row[2] for row in aggregate), (28 * 12 + 32 + 20 + 24) * 61)
        with db.SessionLocal.begin() as session:
            bundle = export_event(session, *route, storage, None)
        Base.metadata.drop_all(target.engine)
        config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
        url = (
            make_url(target.database_url)
            .update_query_dict({"options": f"-csearch_path={target.schema}"})
            .render_as_string(hide_password=False)
        )
        with patch.dict(os.environ, {"DATABASE_URL": url}):
            command.upgrade(config, "head")
        event.listen(target.SessionLocal, "do_orm_execute", scope_statement)
        with target.SessionLocal.begin() as session:
            restored = restore_event(
                session,
                route,
                json.loads(bundle),
                LocalArchiveStorage(Path(folder) / "recovered"),
                None,
            )
            self.assertEqual(
                restored["results"][slot["key"]][0], list(s["total_score"] for s in sides.values())
            )
            self.assertEqual(len(session.scalars(select(Race)).all()), 28 * 12 + 32 + 20 + 24)
            self.assertEqual(
                session.scalar(
                    select(Match.result_type).where(
                        Match.match_id == int(endpoint.rsplit("/", 1)[1])
                    )
                ),
                "free_win",
            )
            self.assertEqual(len(restored["teams"]), 8)
            from models import AdminAuditLog

            self.assertTrue(
                session.scalar(
                    select(AdminAuditLog).where(
                        AdminAuditLog.action == "tournament.review.rejected"
                    )
                )
            )
            self.assertEqual(len(session.scalars(select(SourceFile)).all()), 39)
            self.assertFalse(session.scalar(select(Match).where(Match.season_id.is_not(None))))

        self.assertEqual(aggregate, totals(target.SessionLocal))

    def scorecard(self, catalog, slot, count):
        from tournament_entry import POINTS

        identity = {k: slot[k] for k in ("key", "number", "round", "pairing_id")}
        identity.update(
            host=catalog["host"],
            event=catalog["event"],
            id=catalog["id"],
            revision=catalog["revision"],
        )

        sides = {}
        for index, entry in enumerate(sorted(slot["teams"])):
            row = next(team for team in catalog["teams"] if team["id"] == entry)
            players = {}
            for n, person in enumerate([p for p in slot["roster"] if p["entry"] == entry][:5]):
                pos = index * 5 + n + 1
                players[person["code"]] = dict(
                    race_positions=[pos] * count,
                    race_scores=[POINTS[pos - 1]] * count,
                    race_roles=["runner"] * count,
                    total_score=count * POINTS[pos - 1],
                )
            sides[row["tag"]] = dict(
                players=players, total_score=sum(p["total_score"] for p in players.values())
            )
        doc = dict(
            tournament=identity,
            teams=sides,
            tracks=["Test Circuit"] * count,
            races_played=count,
            format="5v5",
            match_label="Quarterfinal",
        )
        return doc
