"""Tournament construction and projection. Sources are entry, seed, winner or loser IDs."""

from collections import Counter, defaultdict
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from schedule_format import circle_rounds
from standings_service import _apply_result, _empty_record, _rank_records, _tied_match_metrics

CRITERIA = ("wins", "ties", "losses", "head_to_head", "point_differential")
DEFAULT_POINTS = {"win": 3, "draw": 2, "bonus": 1, "threshold": 20}
GROUP = "round_robin"


def number(value, low, high, name):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"{name} must be between {low} and {high}.")
    return value


def fields(value, allowed):
    if not isinstance(value, dict) or value.keys() - set(allowed):
        raise ValueError("Unexpected or invalid construction fields.")
    return value


def group_key(a, b, meeting):
    return f"G{min(a, b)}-{max(a, b)}-{meeting}"


def generate(entries, meetings):
    """Keep the circle passes private. Each pair owns its own meeting counter."""
    result = []
    for wave, pairs in enumerate(circle_rounds(entries), 1):
        for slot, (a, b) in enumerate(pairs):
            if a is None or b is None:
                continue
            if slot == 0 and wave % 2 == 0:
                a, b = b, a
            result.append(dict(home=a, away=b, meeting=1, wave=wave))
    if meetings == 2:
        result += [
            dict(
                home=item["away"],
                away=item["home"],
                meeting=2,
                wave=item["wave"] + len(entries) - 1 + len(entries) % 2,
            )
            for item in result
        ]
    return result


def group_fixtures(entries, meetings, manual):
    generated = generate(entries, meetings)
    expected = {group_key(r["home"], r["away"], r["meeting"]): r for r in generated}
    if manual is None:
        manual = generated
    if not isinstance(manual, list) or len(manual) > len(expected):
        raise ValueError("Too many group matches for this field.")
    rows = []
    for row in manual:
        fields(row, ("home", "away", "meeting", "wave", "key"))
        a, b, m = row.get("home"), row.get("away"), row.get("meeting")
        if (
            any(type(x) is not int for x in (a, b, m))
            or a == b
            or a not in entries
            or b not in entries
        ):
            raise ValueError("Choose two different entries from this tournament.")
        key = group_key(a, b, m)
        if row.get("key", key) != key or key not in expected:
            raise ValueError(f"Duplicate or invalid meeting: {a} vs {b}, M{m}.")
        original = expected.pop(key)
        rows.append(dict(key=key, home=a, away=b, meeting=m, wave=original["wave"]))
    return rows, list(expected.values())


def draw(qualifiers, placement, overrides, settings):
    """Expand the mirrored field, carrying byes forward without creating a series."""
    number(qualifiers, 2, 2147483647, "Qualifiers")
    size = 1 << (qualifiers - 1).bit_length()
    order = [1, 2]
    while len(order) < size:
        order = [item for seed in order for item in (seed, 2 * len(order) + 1 - seed)]
    pool = [f"S{seed}" if seed <= qualifiers else None for seed in order]
    rounds = {}
    series = []
    byes = []
    for n in range(1, size.bit_length()):
        key = f"R{n}"
        count = len(pool) // 2
        default = {1: "Final", 2: "Semifinals", 4: "Quarterfinals"}.get(
            count, f"Round of {count * 2}"
        )
        next_pool = []
        games = []
        for i in range(count):
            a, b = pool[2 * i : 2 * i + 2]
            if not a or not b:
                next_pool.append(a or b)
                byes.append(int((a or b)[1:]))
                continue
            code = f"{key}-{i + 1}"
            games.append(dict(key=code, round=key, sources=[a, b], position=i + 1))
            next_pool.append(f"W:{code}")
        _configure_round(rounds, series, key, default, games, overrides, settings)
        pool = next_pool
    if placement:
        if qualifiers < 4:
            raise ValueError("Third place requires two semifinals.")
        semis = series[-3:-1]
        game = dict(key="P-1", round="P", position=1, sources=[f"L:{x['key']}" for x in semis])
        _configure_round(rounds, series, "P", "Third place", [game], overrides, settings)
    if set(overrides) - {row["key"] for row in series} or set(settings) - rounds.keys():
        raise ValueError("Draw changed. Regenerate and review the round settings.")
    return series, rounds, sorted(byes)


def _configure_round(rounds, series, key, default, games, overrides, settings):
    options = fields(settings.get(key, {}), ("name", "best_of", "reseed"))
    name = options.get("name", default)
    best = number(options.get("best_of", 3), 1, 99, "Best of")
    if not isinstance(name, str) or not name.strip() or len(name) > 60 or best % 2 == 0:
        raise ValueError("Choose a round name and an odd best-of.")
    pool = [source for game in games for source in game["sources"]]
    # Restrict overrides to a permutation of this round's incoming field. This
    # also proves that every advance is used once and all dependencies point back.
    for game in games:
        sources = overrides.get(game["key"], game["sources"])
        if (
            not isinstance(sources, list)
            or len(sources) != 2
            or not all(isinstance(x, str) for x in sources)
        ):
            raise ValueError("Each series requires two slot sources.")
        game["sources"] = sources
    slots = [s for game in games for s in game["sources"]]
    if sorted(slots) != sorted(pool):
        raise ValueError(f"{name}: use each incoming seed or advance exactly once.")
    locked = slots != pool
    can_reseed = (
        len(games) > 1
        and sum(src.startswith("W:") for src in pool) >= 2
        and key != "P"
        and not locked
    )
    reseed = options.get("reseed", False)
    if type(reseed) is not bool or (reseed and not can_reseed):
        raise ValueError(f"{name}: reseeding is unavailable for this draw. Reset the policy.")
    rounds[key] = dict(name=name.strip(), best_of=best, reseed=reseed)
    for game in games:
        game.update(pool=pool, can_reseed=can_reseed, locked=locked)
    series.extend(games)


def construct(ids, params):
    fields(
        params,
        (
            "mode",
            "meetings",
            "qualifiers",
            "placement",
            "points",
            "criteria",
            "fixtures",
            "rounds",
            "slots",
            "times",
        ),
    )
    if len(ids) < 2 or len(ids) != len(set(ids)):
        raise ValueError("Register a complete, distinct field.")
    mode = params.get("mode", "both")
    if mode not in ("both", "groups", "playoffs"):
        raise ValueError("Choose a supported stage sequence.")
    groups = mode != "playoffs"
    meetings = number(params.get("meetings", 1), 1, 2, "Meetings")
    q = (
        number(params.get("qualifiers", min(6, len(ids))), 2, len(ids), "Qualifiers")
        if mode == "both"
        else len(ids)
    )
    placement = params.get("placement", False)
    if type(placement) is not bool or (placement and mode == "groups"):
        raise ValueError("Placement requires elimination.")
    points = DEFAULT_POINTS | fields(params.get("points", {}), DEFAULT_POINTS)
    for key, value in points.items():
        number(value, 0, 100000, key)
    criteria = params.get("criteria", list(CRITERIA))
    if (
        not isinstance(criteria, list)
        or any(type(k) is not str for k in criteria)
        or sorted(criteria) != sorted(CRITERIA)
    ):
        raise ValueError("Use each supported tie-break once.")
    fixtures, missing = (
        group_fixtures(ids, meetings, params.get("fixtures")) if groups else ([], [])
    )
    series, rounds, byes = [], {}, []
    if not isinstance(params.get("slots", {}), dict) or not isinstance(
        params.get("rounds", {}), dict
    ):
        raise ValueError("Invalid series or round configuration.")
    if mode == "groups" and (params.get("slots") or params.get("rounds")):
        raise ValueError("Remove bracket settings for a group-only tournament.")
    if mode == "playoffs" and params.get("fixtures"):
        raise ValueError("Remove group matches for an elimination-only tournament.")
    if mode != "groups":
        series, rounds, byes = draw(q, placement, params.get("slots", {}), params.get("rounds", {}))
    config = dict(
        mode=mode,
        meetings=meetings,
        qualifiers=q,
        placement=placement,
        points=points,
        criteria=criteria,
        fixtures=fixtures,
        rounds=rounds,
        slots={g["key"]: g["sources"] for g in series},
        times=params.get("times", {}),
    )
    return config, series, byes, missing


def rank_groups(entries, fixtures, results, config, kinds=None):
    records = {entry.team_season_entry_id: _empty_record(entry, None, None) for entry in entries}
    lookup = {entry.team_season_entry_id: entry for entry in entries}
    matches = []
    rules = config["points"]
    for game in fixtures:
        scores = results.get(game["key"])
        if not scores:
            continue
        a, b = game["home"], game["away"]
        left, right = scores[0]
        awarded, outcomes = _apply_result(
            records,
            (lookup[a], lookup[b]),
            {a: left, b: right},
            False,
            (kinds or {}).get(game["key"], "played"),
            points=(rules["win"], rules["draw"], rules["bonus"], rules["threshold"]),
        )
        matches.append(
            {
                "teams": [
                    dict(
                        team_season_entry_id=entry,
                        standings_points=awarded[entry],
                        outcome=outcomes[entry],
                        adjusted_score=score,
                        adjusted_opponent_score=other,
                    )
                    for entry, score, other in ((a, left, right), (b, right, left))
                ]
            }
        )
    if config["criteria"] == list(CRITERIA):
        ordered = _rank_records(records, matches, force_general=True)
        totals = Counter(row["rank"] for row in ordered)
        return [row | dict(shared=totals[row["rank"]] > 1) for row in ordered]
    for row in records.values():
        row["point_differential"] = row["points_for"] - row["points_against"]
    # Partition ties in the configured order. A display tiebreak never breaks a shared rank.
    groups = [list(records)]
    for criterion in ["standings_points", *config["criteria"]]:
        ordered = []
        for group in groups:
            if len(group) < 2:
                ordered.append(group)
                continue
            metrics = (
                _tied_match_metrics(group, matches, cross_conference=False)
                if criterion == "head_to_head"
                else {}
            )
            buckets = defaultdict(list)
            for entry_id in group:
                row = records[entry_id]
                if metrics:
                    row["tiebreak"] = metrics[entry_id]
                    metric = metrics[entry_id]
                    key = (
                        metric["points"],
                        metric["wins"],
                        metric["ties"],
                        -metric["losses"],
                        metric["differential"],
                    )
                else:
                    key = (-1 if criterion == "losses" else 1) * row[criterion]
                buckets[key].append(entry_id)
            ordered.extend(buckets[key] for key in sorted(buckets, reverse=True))
        groups = ordered
    table = []
    for group in groups:
        rank = len(table) + 1
        for entry_id in sorted(group, key=lambda i: records[i]["name"].casefold()):
            table.append(records[entry_id] | dict(rank=rank, shared=len(group) > 1))
    return table


def validate_scores(scores, best=1, *, playoff=False):
    if not isinstance(scores, list) or len(scores) > best:
        raise ValueError("Too many matches for this pairing.")
    wins = [0, 0]
    target = best // 2 + 1
    for game in scores:
        if max(wins) >= target:
            raise ValueError("A completed series cannot have another match.")
        if (
            not isinstance(game, list)
            or len(game) != 2
            or any(type(x) is not int or abs(x) > 2147483647 for x in game)
        ):
            raise ValueError("Supply two integer scores for each played match.")
        if game[0] == game[1]:
            if playoff:
                raise ValueError("Playoff matches require a winner.")
        else:
            wins[int(game[1] > game[0])] += 1
    return wins, wins.index(target) if target in wins else None


def orient(played, sides):
    result = []
    for index in sorted(played):
        game = played[index]
        if index != len(result) + 1 or len(game) != 2 or set(game) != set(sides):
            raise ValueError(
                "Accepted participants or series numbers conflict. Review downstream results first."
            )
        result.append([game[entry] for entry in sides])
    return result


def project(series, rounds, seeds, results, recorded):
    # Source values are original seed numbers until the final lookup.
    advances = {f"S{i}": i for i in range(1, len(seeds) + 1)}
    champion = None
    placement = None
    for key, rule in rounds.items():
        games = [g for g in series if g["round"] == key]
        incoming = [advances.get(s) for s in games[0]["pool"]]
        if rule["reseed"] and all(incoming):
            incoming.sort()
        for i, match in enumerate(games):
            if rule["reseed"]:
                slots = [incoming[i], incoming[-i - 1]] if all(incoming) else [None, None]
            else:
                slots = [advances.get(source) for source in match["sources"]]
            teams = [seeds[slot - 1] if slot else None for slot in slots]
            key_id = match["key"]
            if (
                key_id in recorded
                and key_id not in results
                and set(teams) == set(next(iter(recorded[key_id].values())))
            ):
                results[key_id] = orient(recorded[key_id], teams)
            score = results.get(key_id, [])
            if score and not all(teams):
                raise ValueError("Resolve both participants before scoring a series.")
            wins, side = validate_scores(score, rule["best_of"], playoff=True)
            match.update(
                teams=teams,
                seeds=slots,
                wins=wins,
                winner=None,
                remaining=0 if side is not None else rule["best_of"] - len(score),
            )
            if side is not None:
                advances["W:" + match["key"]] = slots[side]
                advances["L:" + match["key"]] = slots[1 - side]
                match["winner"] = teams[side]
                if key == "P":
                    placement = teams[side]
                elif len(games) == 1:
                    champion = teams[side]
    return champion, placement


def instant(value, zone):
    if not isinstance(value, str) or len(value) > 50:
        raise ValueError("Enter a date and time.")
    try:
        local = datetime.fromisoformat(value)
        if local.tzinfo:
            utc = local.astimezone(timezone.utc)
            if utc.astimezone(zone).replace(tzinfo=None) != local.replace(tzinfo=None):
                raise ValueError
            return utc
        possible = set()
        for fold in (0, 1):
            utc = local.replace(tzinfo=zone, fold=fold).astimezone(timezone.utc)
            if utc.astimezone(zone).replace(tzinfo=None) == local:
                possible.add(utc)
    except (ValueError, OverflowError):
        raise ValueError(f"Invalid time in {zone}: {value}.") from None
    if len(possible) != 1:
        raise ValueError(
            f"{value} is skipped or repeated in {zone}. Supply an explicit UTC offset or choose another time."
        )
    return possible.pop()


def calendar(config, series, zone_name):
    zone = ZoneInfo(zone_name)
    limits = {g["key"]: 1 for g in config["fixtures"]}
    limits.update({g["key"]: config["rounds"][g["round"]]["best_of"] for g in series})
    windows = fields(config["times"], limits)
    by_day = defaultdict(list)
    calendar = {}
    for key, limit in limits.items():
        row = fields(windows.get(key, {}), ("start", "end", "games"))
        games = fields(row.get("games", {}), [str(i) for i in range(1, limit + 1)])
        if limit == 1 and games:
            raise ValueError("Use the match start time for a best-of-one series.")
        start = instant(row["start"], zone) if row.get("start") else None
        end = instant(row["end"], zone) if row.get("end") else None
        if end and (not start or end <= start):
            raise ValueError(f"{key}: the window must end after it starts.")
        overrides = {}
        for n, value in games.items():
            if not value:
                continue
            game = instant(value, zone)
            if (start and game < start) or (end and game >= end):
                raise ValueError(f"{key}: M{n} is outside the series window.")
            overrides[n] = game.isoformat()
        sequence = [stamp for _, stamp in sorted(overrides.items(), key=lambda item: int(item[0]))]
        if sequence != sorted(set(sequence)):
            raise ValueError(f"{key}: individual match starts must increase in series order.")
        calendar[key] = {
            "start": start.isoformat() if start else None,
            "end": end.isoformat() if end else None,
            "games": overrides,
        }
    for game in config["fixtures"]:
        start = calendar[game["key"]]["start"]
        if start:
            day = datetime.fromisoformat(start).astimezone(zone).date().isoformat()
            by_day[day].append(game)
    return calendar, [
        dict(
            date=day,
            count=len(group),
            loads=Counter(team for g in group for team in (g["home"], g["away"])),
        )
        for day, group in sorted(by_day.items())
    ]


def check_calendar(config, series, calendar):
    """Check actual team conflicts, including match-specific times in playoff series."""
    occupied = defaultdict(list)
    for game in [*config["fixtures"], *series]:
        key = game["key"]
        teams = game["teams"] if "teams" in game else [game["home"], game["away"]]
        window = calendar[key]
        start, end = window["start"], window["end"]
        if start and end:
            slots = [(start, end)]
        elif start and not window["games"].get("1"):
            slots = [(start, start)]
        else:
            slots = []
        slots.extend((v, v) for v in window["games"].values())
        for team in teams:
            if not team:
                continue
            for left, right in slots:
                for a, b, prior in occupied[team]:
                    if key != prior and (left == a or (a <= left < b) or (left <= a < right)):
                        raise ValueError(f"Entry {team} is booked twice: {prior} and {key}.")
                occupied[team].append((left, right, key))


def seed_order(table, count, order, reason):
    ranked = [row["team_season_entry_id"] for row in table]
    if order is not None:
        if (
            not isinstance(order, list)
            or any(type(n) is not int for n in order)
            or sorted(order) != sorted(ranked)
        ):
            raise ValueError("Submit every entry once in the seeding review.")
        ranks = {row["team_season_entry_id"]: row["rank"] for row in table}
        if [ranks[i] for i in order] != [ranks[i] for i in ranked]:
            raise ValueError("Only entries sharing a rank can be reordered.")
        ranked = order
    tied = any(row["shared"] for row in table[:count])
    if tied and (not order or not isinstance(reason, str) or not reason.strip()):
        raise ValueError(
            "Review the shared ranks and record a tie decision before assigning seeds."
        )
    return ranked[:count]


def plan(
    entries,
    params,
    zone,
    results,
    *,
    confirmed=None,
    recorded=None,
    simulate=False,
    order=None,
    reason="",
    trial_seeds=False,
):
    ids = [entry.team_season_entry_id for entry in entries]
    config, series, byes, missing = construct(ids, params)
    fixtures = config["fixtures"]
    calendar_rows, days = calendar(config, series, zone)
    keys = {g["key"] for g in fixtures + series}
    recorded = recorded or {}
    fields(recorded, keys)
    results = dict(fields(results, keys))
    kinds = {}
    for game in fixtures:
        if game["key"] in recorded and game["key"] not in results:
            kinds[game["key"]] = getattr(recorded[game["key"]][1], "kind", "played")
            results[game["key"]] = orient(recorded[game["key"]], [game["home"], game["away"]])
        if game["key"] in results:
            validate_scores(results[game["key"]])
    table = (
        rank_groups(entries, fixtures, results, config, kinds)
        if config["mode"] != "playoffs"
        else []
    )
    complete = not missing and all(results.get(g["key"]) for g in fixtures)
    q = config["qualifiers"]
    seeds = confirmed or []
    if config["mode"] == "groups":
        seeds = []
    elif not table:
        seeds = ids
    elif simulate and trial_seeds:
        seeds = ids[:q]
    elif complete and (simulate or confirmed):
        if simulate and not order and any(row["shared"] for row in table[:q]):
            seeds = []
        else:
            seeds = seed_order(table, q, order, reason)
        if confirmed and not simulate and confirmed != seeds:
            raise ValueError("Standings changed. Review the original results before advancing.")
    champion, third = project(series, config["rounds"], seeds, results, recorded)
    if not simulate and recorded.keys() - results.keys():
        raise ValueError(
            "Accepted series depend on changed participants. Review downstream results first."
        )
    check_calendar(config, series, calendar_rows)
    loads = Counter(t for g in fixtures for t in (g["home"], g["away"]))
    minimum = maximum = len(fixtures)
    for event in series:
        best = config["rounds"][event["round"]]["best_of"]
        minimum += best // 2 + 1
        maximum += best
    return dict(
        config=config,
        missing=missing,
        series=series,
        byes=byes,
        table=table,
        seeds=seeds,
        group_complete=complete,
        champion=champion,
        third=third,
        calendar=calendar_rows,
        days=days,
        loads=loads,
        minimum=minimum,
        maximum=maximum,
        results=results,
        untimed=sum(not row["start"] for row in calendar_rows.values()),
    )


def entry_slots(view):
    """Derive the next official match for each published pairing."""
    slots = []
    for game in view["config"]["fixtures"]:
        key = game["key"]
        blocked = "Meeting already recorded." if view["results"].get(key) else None
        slots.append(
            dict(
                key=key,
                round=GROUP,
                teams=[game["home"], game["away"]],
                number=game["meeting"],
                blocked=blocked,
            )
        )
    for game in view["series"]:
        blocked = None
        if game["winner"] is not None:
            blocked = "Series already decided."
        elif not all(game["teams"]):
            blocked = "Awaiting confirmed seeds or earlier results."
        slots.append(
            dict(
                key=game["key"],
                round=game["round"],
                teams=game["teams"],
                number=None if blocked else sum(game["wins"]) + 1,
                blocked=blocked,
            )
        )
    return slots


def validate_entry(view, identity, teams, race_count, final_scores, kind="played"):
    """Check slot identity and post-penalty totals against an official projection."""
    if (
        view.get("simulation")
        or not view.get("published_revision")
        or (view["revision"] != view["published_revision"] and not view.get("confirmed_revision"))
    ):
        raise ValueError("Use the current published draw.")
    for slot in entry_slots(view):
        if identity.get("key") == slot["key"]:
            break
    else:
        raise ValueError("Unknown pairing.")
    if slot["blocked"]:
        raise ValueError(slot["blocked"])
    expected = dict(
        key=slot["key"],
        pairing_id=view["ids"][slot["key"]],
        revision=view["revision"],
        round=slot["round"],
        number=slot["number"],
    )
    if identity != expected or any(type(identity[k]) is not type(v) for k, v in expected.items()):
        raise ValueError("Reload the pairing and match number.")
    if teams != slot["teams"] or any(type(team) is not int for team in teams):
        raise ValueError("Use the scheduled participants in draw order.")
    playoff = slot["round"] != GROUP
    if kind not in ("played", "free_win", "mutual_tie"):
        raise ValueError("Choose a published result type.")
    if kind != "played" and (type(race_count) is not int or race_count != 0):
        raise ValueError("Use zero races for an administrative decision.")
    if kind == "played" and (type(race_count) is not int or race_count < 1):
        raise ValueError("Include at least one played race.")
    validate_scores([final_scores], playoff=playoff)
