# ruff: noqa: E402
"""Construction acceptance cases use identity IDs, never team tags as advancement keys."""

import unittest
from types import SimpleNamespace

from test_support import configure_test_environment

configure_test_environment()

from tournament_format import construct, generate, plan, seed_order, validate_scores


def field(size=8):
    return [
        SimpleNamespace(
            team_season_entry_id=i,
            team_id=i,
            display_name=f"Team {i}",
            clan_tag=str(i),
            hex_color=None,
            competition_status="active",
            competition_status_note=None,
        )
        for i in range(1, size + 1)
    ]


class ConstructionTests(unittest.TestCase):
    def test_group_meetings_and_manual_calendar(self):
        ids = list(range(1, 9))
        generated = generate(ids, 1)
        self.assertEqual(len(generated), 28)
        windows = [4, 4, 5, 5, 5, 5]
        times = {}
        manual = []
        for date, total in enumerate(windows, 1):
            for hour in range(total):
                game = generated.pop()
                a, b = game["home"], game["away"]
                manual.append(dict(home=b, away=a, meeting=1))
                times[f"G{min(a, b)}-{max(a, b)}-1"] = dict(
                    start=f"2027-07-{date:02d}T{hour + 10}:00"
                )
        schedule = plan(field(), dict(fixtures=manual, times=times), "America/New_York", {})
        self.assertEqual([d["count"] for d in schedule["days"]], windows)
        self.assertEqual(list(schedule["loads"].values()), [7] * 8)
        self.assertTrue(all(g["meeting"] == 1 for g in schedule["config"]["fixtures"]))
        self.assertTrue(
            all(
                "T1" in row["start"] for k, row in schedule["calendar"].items() if k.startswith("G")
            )
        )
        self.assertEqual([schedule["minimum"], schedule["maximum"]], [38, 43])
        self.assertEqual(len(generate(range(1, 10), 1)), 36)
        self.assertEqual(len(generate(ids, 2)), 56)
        self.assertEqual(len({game["key"] for game in schedule["config"]["fixtures"]}), 28)
        self.assertEqual(schedule["config"]["fixtures"][0]["home"], manual[0]["home"])
        with self.assertRaises(ValueError):
            construct(ids, dict(fixtures=[manual[0], manual[0]]))
        self.assertEqual(len(construct(ids, dict(fixtures=manual[:-1]))[3]), 1)

    def test_byes_advancement_and_placement(self):
        for count in [2, 3, 4, 5, 6, 7, 8, 9, 12, 16]:
            view = plan(field(count), dict(mode="playoffs"), "UTC", {})
            self.assertEqual(len(view["series"]), count - 1)
            self.assertEqual(
                view["byes"], list(range(1, (1 << (count - 1).bit_length()) - count + 1))
            )
        rehearsal = plan(field(), {}, "UTC", {})
        self.assertEqual(rehearsal["byes"], [1, 2])
        self.assertEqual({g["round"] for g in rehearsal["series"] if g["can_reseed"]}, {"R2"})
        results = {}

        def draw(reseed):
            return plan(
                field(),
                dict(placement=True, rounds={"R2": {"reseed": reseed}}),
                "UTC",
                results,
                simulate=True,
                trial_seeds=True,
            )

        def semis(reseed):
            return [g["seeds"] for g in draw(reseed)["series"] if g["round"] == "R2"]

        quarter_a, quarter_b, semi_a, semi_b, final, third = [
            g["key"] for g in draw(False)["series"]
        ]
        results[quarter_a] = [[42, 10], [43, 20]]
        self.assertEqual(semis(False), [[1, 4], [2, None]])
        self.assertEqual(semis(True), [[None, None], [None, None]])
        results[quarter_b] = [[2, 9], [7, 10]]
        self.assertEqual(semis(False), [[1, 4], [2, 6]])
        self.assertEqual(semis(True), [[1, 6], [2, 4]])
        results[quarter_b] = [[9, 2], [7, 10], [20, 15]]
        self.assertEqual(semis(True), [[1, 4], [2, 3]])
        results[semi_a] = results[semi_b] = results[final] = results[third] = [[4, 2], [8, 1]]
        self.assertEqual((draw(True)["champion"], draw(True)["third"]), (1, 4))
        for invalid in ([[1, 1]], [[4, 2], [8, 1], [4, 0]]):
            with self.assertRaises(ValueError):
                validate_scores(invalid, 3, playoff=True)

    def test_rules_and_seed_review(self):
        teams = field(4)
        scores = {"G1-2-1": [[30, 10]], "G1-3-1": [[31, 10]], "G1-4-1": [[10, 10]]}
        for fixture in generate([1, 2, 3, 4], 1):
            a, b = fixture["home"], fixture["away"]
            if b == 1:
                scores[f"G1-{a}-1"][0].reverse()
        table = plan(teams, {}, "UTC", scores)["table"]
        records = {row["team_id"]: row for row in table}
        self.assertEqual(records[1]["standings_points"], 8)
        self.assertEqual(records[2]["standings_points"], 1)
        self.assertEqual(records[3]["standings_points"], 0)
        tied = plan(teams, {}, "UTC", {})["table"]
        with self.assertRaises(ValueError):
            seed_order(tied, 2, None, "")
        self.assertEqual(seed_order(tied, 2, [3, 1, 2, 4], "Official ruling"), [3, 1])
        with self.assertRaises(ValueError):
            seed_order(table, 2, [2, 3, 1, 4], "Ignore wins")

    def test_windows_and_structure(self):
        for params in [
            {"times": {"G1-2-1": {"start": "2027-03-14T02:30"}}},
            {"times": {"G1-2-1": {"start": "2027-11-07T01:30"}}},
            {"times": {k: {"start": "2027-02-05T10:30"} for k in ("G1-2-1", "G1-3-1")}},
            {"rounds": {"R1": {"best_of": 2}}},
            {"rounds": {"R3": {"reseed": True}}},
            {"slots": {"R1-2": ["S4", "S4"]}},
            {"slots": {"R1-2": ["W:R3-1", "S5"]}},
            {"qualifiers": 9},
        ]:
            with self.subTest(params=params), self.assertRaises(ValueError):
                plan(field(), params, "America/New_York", {})

    def test_provisional_standings_and_configured_bonus(self):
        teams = field(4)
        # A published partial table is never enough evidence to advance a seed.
        scores = {}
        for g in generate([1, 2, 3, 4], 1):
            a, b = g["home"], g["away"]
            if 1 in (a, b):
                scores[f"G1-{max(a, b)}-1"] = [[50, 37] if a == 1 else [37, 50]]
        rehearsal = plan(teams, {"points": {"win": 2}}, "UTC", scores, simulate=True)
        top = rehearsal["table"][0]
        self.assertEqual(
            (top["wins"], top["losses"], top["point_differential"], top["standings_points"]),
            (3, 0, 39, 6),
        )
        self.assertEqual(rehearsal["seeds"], [])
        partial = plan(teams, {}, "UTC", {"G1-2-1": [[100, 80]], "G2-3-1": [[100, 79]]})
        self.assertTrue(partial["table"])
        with self.assertRaises(ValueError):
            plan(teams, {}, "UTC", {"G1-2-1": [[100]]})
        for gap in [20, 21]:
            # All three competitors tie on W/L for head-to-head review, even
            # when the configured league points omit the close-loss award.
            rows = plan(
                field(3),
                dict(
                    mode="groups",
                    criteria=["head_to_head", "wins", "ties", "losses", "point_differential"],
                ),
                "UTC",
                {key: [[100, 100 - gap]] for key in ("G1-2-1", "G1-3-1", "G2-3-1")},
            )["table"]
            for row in rows:
                if row.get("tiebreak"):
                    self.assertEqual(row["tiebreak"]["points"], row["standings_points"])

    def test_ctwc_probe_handles_an_upset_in_both_quarters_and_limits_feed_edits(self):
        cup = plan(field(), {}, "UTC", {})
        left, right, semi, next_semi, final = cup["series"]
        scores = {left["key"]: [[90, 120], [60, 80]], right["key"]: [[72, 100], [40, 20], [30, 32]]}

        def project(config):
            return plan(field(), config, "UTC", scores, simulate=True, trial_seeds=True)

        fixed = project({})
        self.assertEqual(fixed["series"][2]["teams"], [1, 5])
        self.assertEqual(fixed["series"][3]["teams"], [2, 6])
        self.assertEqual(
            project({"rounds": {"R2": {"reseed": True}}})["series"][2]["teams"], [1, 6]
        )
        custom = {
            semi["key"]: ["S1", "W:" + right["key"]],
            next_semi["key"]: ["S2", "W:" + left["key"]],
        }
        override = project({"slots": custom})
        self.assertFalse(override["series"][2]["can_reseed"])
        with self.assertRaises(ValueError):
            project({"slots": custom, "rounds": {"R2": {"reseed": True}}})
        self.assertEqual(project({"rounds": {"R1": {"best_of": 5}}})["series"][0]["winner"], None)

    def test_simultaneous_meetings_and_reverse_second_leg(self):
        entries = field(5)
        result = plan(entries, dict(meetings=2, mode="groups"), "UTC", {})
        games = result["config"]["fixtures"]
        for first, second in zip(games[:10], games[10:]):
            self.assertEqual((first["home"], first["away"]), (second["away"], second["home"]))
        config = result["config"]
        config["times"] = {g["key"]: {"start": "2027-01-01T01:00"} for g in games if g["wave"] == 1}
        pending = plan(entries, config, "UTC", {games[-1]["key"]: [[50, 40]]})
        self.assertEqual(pending["days"][0]["count"], 2)
        self.assertEqual(sum(row["played"] for row in pending["table"]), 2)
        self.assertEqual(set(pending["loads"].values()), {8})
        self.assertFalse(pending["series"])

    def test_result_orientation_and_changed_downstream_dependencies(self):
        settings = dict(mode="playoffs", rounds={"R2": {"reseed": True}})

        def playoff(corrections):
            return plan(field(6), settings, "UTC", corrections, recorded=played, simulate=True)

        base = plan(field(6), settings, "UTC", {})
        a, b, c, d, final = [game["key"] for game in base["series"]]
        played = {
            a: {2: {5: 2, 4: 7}, 1: {5: 3, 4: 7}},
            b: {1: {6: 9, 3: 2}, 2: {6: 8, 3: 2}},
            c: {1: {6: 9, 1: 1}},
        }
        self.assertEqual(playoff({})["series"][2]["teams"], [1, 6])
        correction = {b: [[12, 9], [17, 5]]}
        trial = playoff(correction)
        self.assertEqual(trial["series"][2]["teams"], [1, 4])
        self.assertEqual(trial["series"][2]["wins"], [0, 0])
        self.assertNotIn(c, trial["results"])
        with self.assertRaises(ValueError):
            plan(field(6), settings, "UTC", correction, recorded=played)

    def test_reversed_seeding_sources_and_complete_tie(self):
        teams = field(4)
        base = plan(teams, {"mode": "playoffs"}, "UTC", {})
        first, second, final = base["series"]
        swaps = {first["key"]: ["S2", "S4"], second["key"]: ["S1", "S3"]}
        self.assertEqual(
            plan(teams, {"mode": "playoffs", "slots": swaps}, "UTC", {})["series"][0]["seeds"],
            [2, 4],
        )
        ties = {
            game["key"]: [[10, 10]] for game in plan(teams, {}, "UTC", {})["config"]["fixtures"]
        }
        self.assertEqual(plan(teams, {}, "UTC", ties, simulate=True)["seeds"], [])
        reviewed = plan(
            teams, {}, "UTC", ties, simulate=True, order=[3, 1, 2, 4], reason="Official ruling"
        )
        self.assertEqual(reviewed["seeds"], [3, 1, 2, 4])
        with self.assertRaises(ValueError):
            plan(
                teams,
                {},
                "UTC",
                ties,
                confirmed=[1, 2, 3, 4],
                reason="Official ruling",
                order=[3, 1, 2, 4],
            )

    def test_calendar_boundaries_and_game_overrides(self):
        bracket = plan(field(), {}, "UTC", {})
        key = bracket["series"][0]["key"]
        start = "2027-11-07T01:30:00-04:00"
        end = "2027-11-07T01:30:00-05:00"
        slot = {"start": start, "end": end, "games": {"2": "2027-11-07T01:05:00-05:00"}}
        event = plan(field(), dict(times={key: slot}), "America/New_York", {})
        self.assertTrue(event["calendar"][key]["games"]["2"].endswith("06:05:00+00:00"))
        with self.assertRaises(ValueError):
            plan(field(), dict(times={key: slot | {"games": {"4": end}}}), "America/New_York", {})


class EntryTests(unittest.TestCase):
    def test_dated_roster_change_includes_start_and_excludes_end(self):
        from tournament_entry import editor_roster

        member = SimpleNamespace(
            team_season_entry_id=1, player_season_entry_id=2, player_id=3, roster_active=False
        )
        change = dict(
            start="2027-01-01T12:00:00+00:00", end="2027-01-01T13:00:00+00:00", active=True
        )

        def roster_at(start):
            return editor_roster([(member, "FC", "Driver")], {"2": [change]}, [1, 4], start)

        self.assertEqual(len(roster_at("2027-01-01T07:00:00-05:00")), 1)
        self.assertEqual(roster_at("2027-01-01T08:00:00-05:00"), [])
        with self.assertRaisesRegex(ValueError, "match date"):
            roster_at(None)

    def test_official_series(self):
        from tournament_format import entry_slots, validate_entry

        def draw(scores):
            view = plan(field(2), {"mode": "playoffs"}, "UTC", scores)
            view.update(revision=3, published_revision=3, ids={view["series"][0]["key"]: 7})
            return view

        view = draw({})
        slot = entry_slots(view)[0]
        key = slot["key"]
        identity = dict(key=key, pairing_id=7, revision=3, round=slot["round"], number=1)
        for count in (12, 16, 20, 24):
            validate_entry(view, identity, slot["teams"], count, [120, 121])
        for count, score in [(14, [1, 2]), (16, [100, 100])]:
            with self.assertRaises(ValueError):
                validate_entry(view, identity, slot["teams"], count, score)
        for change in ({"revision": 2}, {"number": 2}, {"pairing_id": 8}):
            with self.assertRaises(ValueError):
                validate_entry(view, identity | change, slot["teams"], 12, [1, 2])
        self.assertTrue(entry_slots(draw({key: [[1, 2], [1, 2]]}))[0]["blocked"])
        self.assertEqual(entry_slots(draw({key: [[1, 2], [2, 1]]}))[0]["number"], 3)
