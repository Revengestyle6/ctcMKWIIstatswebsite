from collections import Counter, defaultdict
from datetime import date
from itertools import combinations
from random import Random

PAIRED = "paired"
CONFERENCES = "conferences"
SINGLE = "single_round_robin"
SAME_CONFERENCE_WEEKS = (0, 2, 4)


def fixture_key(number, teams):
    return (number, *sorted(teams))


def _fixture(number, teams, evidence, sides_known=False):
    return {
        "id": "-".join(map(str, fixture_key(number, teams))),
        "number": number,
        "teams": list(teams),
        "sides_known": sides_known,
        "evidence": evidence,
    }


def _document(format_code, origin, weeks, seed=None):
    return {
        "format": format_code,
        "origin": origin,
        "seed": seed,
        "weeks": [{"start_date": None, "fixtures": [], "byes": []} for _ in range(weeks)],
    }


def circle_rounds(entries):
    entries = list(entries)
    if len(entries) % 2:
        entries.append(None)
    for _ in range(len(entries) - 1):
        yield list(zip(entries[: len(entries) // 2], reversed(entries[len(entries) // 2 :])))
        entries.insert(1, entries.pop())


def _calendar(format_code, roster):
    if format_code == CONFERENCES:
        groups = defaultdict(list)
        for entry, conference in roster.items():
            groups[conference].append(entry)
        if None in groups or sorted(map(len, groups.values())) != [4, 4]:
            raise ValueError(
                "A conference schedule needs two conferences of four registered teams."
            )
        return 5, sorted((sorted(group) for group in groups.values()))
    if len(roster) < 2:
        raise ValueError("Register at least two teams to set up a schedule.")
    if format_code == SINGLE:
        if len(roster) % 2:
            raise ValueError("A historical single round robin needs an even number of teams.")
        return len(roster) - 1, []
    return len(roster) - 1 + (len(roster) % 2), []


def generate_schedule(format_code, roster, seed):
    if format_code not in (PAIRED, CONFERENCES):
        raise ValueError("Select a supported generation format.")
    weeks, groups = _calendar(format_code, roster)
    document = _document(format_code, "generated", weeks, seed)
    random = Random(seed)
    if format_code == PAIRED:
        entries = sorted(roster)
        random.shuffle(entries)
        for week, pairs in enumerate(circle_rounds(entries)):
            for a, b in pairs:
                _add_pair(document, week, (a, b), "generated")
    else:
        first_group, second_group = groups
        random.shuffle(first_group)
        random.shuffle(second_group)
        for week, left, right in zip(
            SAME_CONFERENCE_WEEKS, circle_rounds(first_group), circle_rounds(second_group)
        ):
            for pair in left + right:
                _add_pair(document, week, pair, "generated")
        group_size = len(second_group)
        rounds = list(range(group_size))
        random.shuffle(rounds)
        # Draw disjoint host pairings independently of the fixture rounds. Each team
        # in either conference hosts half of its cross-conference fixtures.
        host_order = random.sample(second_group, group_size)
        host_offsets = random.sample(range(group_size), group_size // 2)
        first_group_hosts = {
            (entry, host_order[(index + offset) % group_size])
            for index, entry in enumerate(first_group)
            for offset in host_offsets
        }
        for number, offset in zip((3, 4, 7, 8), rounds):
            for index, entry in enumerate(first_group):
                pair = (entry, second_group[(index + offset) % group_size])
                if pair not in first_group_hosts:
                    pair = pair[::-1]
                document["weeks"][(number - 1) // 2]["fixtures"].append(
                    _fixture(number, pair, "generated", True)
                )
    return document


def _add_pair(document, week, pair, evidence):
    a, b = pair
    first = 2 * week + 1
    data = document["weeks"][week]
    if a is None or b is None:
        entry = b if a is None else a
        data["byes"].append({"entry": entry, "numbers": [first, first + 1]})
    else:
        sides_known = evidence == "generated"
        data["fixtures"].extend(
            (
                _fixture(first, (a, b), evidence, sides_known),
                _fixture(first + 1, (b, a), evidence, sides_known),
            )
        )


def _round_options(entries):
    if not entries:
        yield frozenset()
        return
    first, *rest = entries
    for opponent in rest:
        for remaining in _round_options([entry for entry in rest if entry != opponent]):
            yield remaining | {(first, opponent)}


def _complete_rounds(required, options):
    candidates = {
        position: [draw for draw in options[position] if known <= draw]
        for position, known in required.items()
    }
    order = sorted(candidates, key=lambda position: len(candidates[position]))
    current = {}

    def visit(index, used):
        if index == len(order):
            yield current.copy()
            return
        position = order[index]
        for draw in candidates[position]:
            if not draw & used:
                current[position] = draw
                yield from visit(index + 1, used | draw)

    solutions = visit(0, frozenset())
    first = next(solutions, None)
    if first is None:
        raise ValueError(
            "Recorded matches conflict with this schedule format. Review the match numbers."
        )
    return first if next(solutions, None) is None else required


def reconstruct_schedule(roster, conference_based, matches):
    if not matches:
        raise ValueError("This division has no accepted regular-season results to reconstruct.")
    slots = _recorded_slots(matches, roster)
    pairs = {key[1:] for key in slots}
    single_history = (
        len(roster) == 10
        and len(slots) == len(pairs) == 45
        and all(number <= 9 for number, *_ in slots)
    )
    format_code = CONFERENCES if conference_based else SINGLE if single_history else PAIRED
    count, _ = _calendar(format_code, roster)
    document = _document(format_code, "historical", count)
    if format_code == SINGLE:
        for number, a, b in slots:
            document["weeks"][number - 1]["fixtures"].append(_fixture(number, (a, b), "observed"))
        return document

    required = {}
    for week in range(count):
        positions = (2 * week + 1, 2 * week + 2)
        if format_code == CONFERENCES and week not in SAME_CONFERENCE_WEEKS:
            required.update({number: set() for number in positions})
        else:
            required[positions[0]] = set()
    for number, a, b in slots:
        week = (number - 1) // 2
        if week >= count:
            raise ValueError(f"Match number M{number} falls outside the expected schedule.")
        doubled = format_code == PAIRED or week in SAME_CONFERENCE_WEEKS
        if format_code == CONFERENCES and doubled != (roster[a] == roster[b]):
            raise ValueError(
                f"Match number M{number} conflicts with the division's conference rounds."
            )
        required[2 * week + 1 if doubled else number].add((a, b))

    assigned = {}
    for position, known in required.items():
        for pair in known:
            if pair in assigned and assigned[pair] != position:
                raise ValueError("A recorded pairing appears in more than one round.")
            assigned[pair] = position
        if len({entry for pair in known for entry in pair}) != 2 * len(known):
            raise ValueError(f"Recorded opponents conflict in the round beginning at M{position}.")

    # The historical catalogs use at most eight entries in these formats.
    # For larger divisions, retain observed pairings and their forced companion legs.
    rounds = required
    if len(roster) <= 8:
        entries = sorted(roster)
        if len(entries) % 2:
            entries.insert(0, 0)
        options = tuple(_round_options(entries))
        if format_code == CONFERENCES:
            inside = [draw for draw in options if all(roster[a] == roster[b] for a, b in draw)]
            outside = [draw for draw in options if all(roster[a] != roster[b] for a, b in draw)]
            choices = {
                number: inside if (number - 1) // 2 in SAME_CONFERENCE_WEEKS else outside
                for number in required
            }
        else:
            choices = dict.fromkeys(required, options)
        rounds = _complete_rounds(required, choices)

    for first, draw in rounds.items():
        week = (first - 1) // 2
        doubled = format_code == PAIRED or week in SAME_CONFERENCE_WEEKS
        for a, b in sorted(draw):
            if a == 0:
                _add_pair(document, week, (None, b), "inferred")
                continue
            for number in (first, first + 1) if doubled else (first,):
                evidence = "observed" if (number, a, b) in slots else "inferred"
                document["weeks"][week]["fixtures"].append(_fixture(number, (a, b), evidence))
    return document


def _recorded_slots(matches, roster):
    occupied = set()
    slots = {}
    for match in matches:
        number, teams = match["number"], match["teams"]
        if (
            type(number) is not int
            or number < 1
            or len(teams) != 2
            or not set(teams) <= roster.keys()
        ):
            raise ValueError(f"Match #{match['id']} has an invalid number or team entry.")
        for team in teams:
            position = (number, team)
            if position in occupied:
                raise ValueError(
                    f"Match #{match['id']} repeats a team at M{number}. Correct the accepted results first."
                )
            occupied.add(position)
        slots[fixture_key(number, teams)] = match
    return slots


def validate_schedule(document, roster, conference_based):
    if not isinstance(document, dict) or document.get("origin") not in ("generated", "historical"):
        raise ValueError("Create a schedule draft first.")
    format_code = document.get("format")
    if (
        format_code not in (PAIRED, CONFERENCES, SINGLE)
        or conference_based != (format_code == CONFERENCES)
        or (format_code == SINGLE and document["origin"] != "historical")
    ):
        raise ValueError("The schedule format does not match the division setup.")
    count, _ = _calendar(format_code, roster)
    weeks = document.get("weeks")
    if not isinstance(weeks, list) or len(weeks) != count:
        raise ValueError("The schedule has the wrong number of weeks or rounds.")
    seed = document.get("seed")
    if document["origin"] == "generated" and (type(seed) is not int or not 0 <= seed < 2**32):
        raise ValueError("The draw seed is invalid.")
    pair_slots = defaultdict(dict)
    fixture_ids = set()
    result = _document(format_code, document["origin"], count, seed)
    complete = True
    for index, (week, clean) in enumerate(zip(weeks, result["weeks"])):
        if not isinstance(week, dict):
            raise ValueError("Each schedule week must be an object.")
        first = index + 1 if format_code == SINGLE else 2 * index + 1
        numbers = {first} if format_code == SINGLE else {first, first + 1}
        start_date = week.get("start_date")
        if start_date is not None:
            try:
                parsed = date.fromisoformat(start_date)
                if parsed.isoformat() != start_date:
                    raise ValueError()
            except (ValueError, TypeError) as error:
                raise ValueError("Use YYYY-MM-DD for suggested week dates.") from error
        clean["start_date"] = start_date
        occupied = {number: set() for number in numbers}
        fixtures = week.get("fixtures")
        byes = week.get("byes")
        if not isinstance(fixtures, list) or not isinstance(byes, list):
            raise ValueError("Each week needs a list of matchups and a list of byes.")
        for fixture in fixtures:
            if not isinstance(fixture, dict):
                raise ValueError("Each matchup must be a JSON object.")
            fid, number, teams = fixture.get("id"), fixture.get("number"), fixture.get("teams")
            evidence, sides_known = fixture.get("evidence"), fixture.get("sides_known")
            if (
                not isinstance(fid, str)
                or not 0 < len(fid) <= 80
                or fid in fixture_ids
                or type(number) is not int
                or number not in numbers
                or not isinstance(teams, list)
                or len(teams) != 2
                or any(type(team) is not int or team not in roster for team in teams)
                or teams[0] == teams[1]
                or type(sides_known) is not bool
                or evidence not in ("generated", "observed", "inferred", "verified")
            ):
                raise ValueError(f"Invalid matchup in the group beginning at M{first}.")
            if occupied[number].intersection(teams):
                raise ValueError(f"A team appears more than once at M{number}.")
            a, b = teams
            if format_code == CONFERENCES and (
                (roster[a] == roster[b]) != (index in SAME_CONFERENCE_WEEKS)
            ):
                raise ValueError(f"M{number} has the wrong conference pairing.")
            occupied[number].update(teams)
            fixture_ids.add(fid)
            pair_slots[tuple(sorted(teams))][number] = (teams, sides_known)
            clean["fixtures"].append(
                {
                    "id": fid,
                    "number": number,
                    "teams": teams,
                    "evidence": evidence,
                    "sides_known": sides_known,
                }
            )
        if len(byes) > 1 or (byes and (format_code != PAIRED or len(roster) % 2 == 0)):
            raise ValueError(f"Invalid bye in the group beginning at M{first}.")
        if not byes and format_code == PAIRED and len(roster) % 2:
            missing = [roster.keys() - used for used in occupied.values()]
            if len(missing[0]) == 1 and missing[0] == missing[1]:
                byes = [{"entry": next(iter(missing[0])), "numbers": [first, first + 1]}]
        if byes:
            bye = byes[0]
            entry = bye.get("entry") if isinstance(bye, dict) else None
            if (
                type(entry) is not int
                or entry not in roster
                or bye.get("numbers") != [first, first + 1]
                or any(entry in used for used in occupied.values())
            ):
                raise ValueError(
                    f"A bye must cover both numbers for an idle team in M{first}–M{first + 1}."
                )
            for used in occupied.values():
                used.add(entry)
            clean["byes"].append({"entry": entry, "numbers": [first, first + 1]})
        complete &= all(used == roster.keys() for used in occupied.values())
        clean["fixtures"].sort(key=lambda item: (item["number"], sorted(item["teams"])))

    for a, b in combinations(roster, 2):
        doubled = format_code == PAIRED or (format_code == CONFERENCES and roster[a] == roster[b])
        slots = pair_slots[tuple(sorted((a, b)))]
        numbers = sorted(slots)
        if doubled and numbers:
            first = (numbers[0] - 1) // 2 * 2 + 1
            if not set(numbers) <= {first, first + 1}:
                raise ValueError("Both matches against the same opponent belong in the same week.")
            if len(numbers) == 2 and all(sides_known for _, sides_known in slots.values()):
                if slots[first][0] != slots[first + 1][0][::-1]:
                    raise ValueError(
                        f"Home and away must reverse across M{first} and M{first + 1}."
                    )
        elif not doubled and len(numbers) > 1:
            raise ValueError("A single-round pairing appears more than once.")
        complete &= len(numbers) == (2 if doubled else 1)
    if not complete and document["origin"] == "generated":
        raise ValueError("Generated schedules must include all matchups and byes.")
    return result, complete


def validate_generated_hosting(document):
    if document["origin"] != "generated":
        return

    balance = Counter()
    for week in document["weeks"]:
        for fixture in week["fixtures"]:
            if not fixture["sides_known"]:
                raise ValueError("Every generated fixture needs a home and away team.")
            home, away = fixture["teams"]
            balance[home] += 1
            balance[away] -= 1
    if any(balance.values()):
        raise ValueError("Each team must host half of its fixtures in a generated schedule.")
