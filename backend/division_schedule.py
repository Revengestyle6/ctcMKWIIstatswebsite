from collections import defaultdict
from secrets import randbits

from competition_scope import require_league_scope
from models import Division, DivisionSchedule, Match, MatchTeam, Season, TeamSeasonEntry
from schedule_format import (
    CONFERENCES,
    PAIRED,
    fixture_key,
    generate_schedule,
    reconstruct_schedule,
    validate_generated_hosting,
    validate_schedule,
)
from sqlalchemy import select
from standings_service import _adjusted_match, regular_match_rows


class ScheduleConflict(ValueError):
    pass


def find_division(session, scope, *, lock=False):
    require_league_scope(scope)
    league, season, division = (
        str(scope.get(key) or "").strip().lower() for key in ("league", "season", "division")
    )
    if not all((league, season, division)):
        raise ValueError("League, season, and division are required.")
    query = (
        select(Division, Season)
        .join(Season)
        .where(
            Season.league_code == league,
            Season.season_code == season,
            Division.division_code == division,
        )
    )
    if lock:
        query = query.with_for_update(of=Division)
    result = session.execute(query).one_or_none()
    if result is None:
        raise LookupError("Division was not found.")
    return result


def _entries(session, division):
    return {
        row.team_season_entry_id: row
        for row in session.scalars(
            select(TeamSeasonEntry)
            .where(TeamSeasonEntry.division_id == division.division_id)
            .order_by(TeamSeasonEntry.display_name, TeamSeasonEntry.team_season_entry_id)
        )
    }


def _roster(entries, division):
    return {
        key: entry.conference_id if division.is_conference_based else None
        for key, entry in entries.items()
    }


def _matches(session, division):
    grouped = defaultdict(list)
    for row in regular_match_rows(session, division.season_id, division.division_id):
        grouped[row.match_id].append(row)
    return [
        {
            "id": match_id,
            "number": rows[0].match_number,
            "teams": [row.team_season_entry_id for row in rows],
            "rows": rows,
            "type": rows[0].result_type,
        }
        for match_id, rows in grouped.items()
    ]


def _fixture_slots(document):
    if document is None:
        return {}
    return {
        fixture_key(fixture["number"], fixture["teams"]): fixture
        for week in document["weeks"]
        for fixture in week["fixtures"]
    }


def _complete(document, entries, division):
    if not document:
        return False
    try:
        return validate_schedule(
            document, _roster(entries, division), division.is_conference_based
        )[1]
    except ValueError:
        # A roster change is visible immediately. The saved public schedule remains readable.
        return False


def _results(document, entries, matches):
    slots = _fixture_slots(document)
    records = {key: {"status": entry.competition_status} for key, entry in entries.items()}
    matched = defaultdict(list)
    for match in matches:
        if len(match["teams"]) != 2 or not set(match["teams"]) <= entries.keys():
            continue
        key = fixture_key(match["number"], match["teams"])
        if key in slots:
            matched[key].append(match)
    results = {}
    for key, candidates in matched.items():
        if len(candidates) != 1:
            continue
        match = candidates[0]
        scores, adjusted, _ = _adjusted_match(match["rows"], records, match["type"])
        results[slots[key]["id"]] = {
            "id": match["id"],
            "type": match["type"],
            "scores": scores,
            "adjusted": adjusted,
        }
    return results


def _response(division, season, entries, document, matches):
    return {
        "league": season.league_code,
        "season": season.season_code,
        "division": division.division_code,
        "division_name": division.division_name,
        "season_name": season.name,
        "schedule": document,
        "complete": _complete(document, entries, division),
        "teams": [
            {
                "id": key,
                "name": entry.display_name,
                "tag": entry.clan_tag,
                "status": entry.competition_status,
                "conference_id": entry.conference_id,
            }
            for key, entry in entries.items()
        ],
        "results": _results(document, entries, matches),
    }


def read_schedule(session, scope, *, admin=False, include_match_numbers=False):
    division, season = find_division(session, scope)
    row = session.get(DivisionSchedule, division.division_id)
    document = (row.draft if admin else row.published) if row else None
    if document is None and not admin and not include_match_numbers:
        return {"schedule": None}
    matches = _matches(session, division)
    response = (
        _response(division, season, _entries(session, division), document, matches)
        if admin or document
        else {"schedule": None}
    )
    if include_match_numbers:
        response["recorded_matches"] = [
            {key: match[key] for key in ("id", "number", "teams")} for match in matches
        ]
    if admin:
        response.update(
            {
                "revision": row.revision if row else 0,
                "published": bool(row and row.published),
                "unpublished_changes": bool(row and row.draft != row.published),
                "has_results": bool(matches),
                "format": CONFERENCES if division.is_conference_based else PAIRED,
            }
        )
    return response


def preview_schedule(session, scope, action, draft=None):
    division, season = find_division(session, scope)
    entries = _entries(session, division)
    roster = _roster(entries, division)
    matches = _matches(session, division)
    if action == "generate":
        if matches:
            raise ValueError(
                "This division has results. Reconstruct its schedule from those results."
            )
        document = generate_schedule(
            CONFERENCES if division.is_conference_based else PAIRED, roster, randbits(32)
        )
    elif action == "reconstruct":
        document = reconstruct_schedule(roster, division.is_conference_based, matches)
        if draft:
            draft, _ = validate_schedule(draft, roster, division.is_conference_based)
            previous = _fixture_slots(draft)
            for key, fixture in _fixture_slots(document).items():
                existing = previous.get(key)
                if existing:
                    fixture["id"] = existing["id"]
                    fixture["teams"] = existing["teams"]
                    fixture["sides_known"] = existing["sides_known"]
    else:
        raise ValueError("Select a schedule preview action.")
    if isinstance(draft, dict) and isinstance(draft.get("weeks"), list):
        for week, existing in zip(document["weeks"], draft["weeks"]):
            if isinstance(existing, dict):
                week["start_date"] = existing.get("start_date")
    document, _ = validate_schedule(document, roster, division.is_conference_based)
    validate_generated_hosting(document)
    return _response(division, season, entries, document, matches)


def save_schedule(session, scope, draft, revision, *, publish):
    division, season = find_division(session, scope, lock=True)
    row = session.get(DivisionSchedule, division.division_id)
    if type(revision) is not int or revision != (row.revision if row else 0):
        raise ScheduleConflict("This schedule changed. Reload it before saving again.")
    entries = _entries(session, division)
    document, complete = validate_schedule(
        draft, _roster(entries, division), division.is_conference_based
    )
    validate_generated_hosting(document)
    document["complete"] = complete
    matches = _matches(session, division)
    if publish:
        if not any(week["fixtures"] for week in document["weeks"]):
            raise ValueError("Add at least one matchup before publishing.")
        proposed = _fixture_slots(document)
        previous = _fixture_slots(row.published) if row else {}
        occupied = set()
        for match in matches:
            key = fixture_key(match["number"], match["teams"])
            fixture = proposed.get(key)
            if fixture is None and row and row.published and key not in previous:
                continue
            if key in occupied or fixture is None:
                raise ScheduleConflict(
                    f"Match #{match['id']} conflicts with the draft. "
                    "Keep the accepted matchup and match number in the schedule."
                )
            occupied.add(key)
            if key in previous and previous[key]["id"] != fixture["id"]:
                raise ScheduleConflict(
                    f"Keep the scheduled matchup for accepted match #{match['id']}."
                )
    if row is None:
        row = DivisionSchedule(division_id=division.division_id, revision=0)
        session.add(row)
    row.revision += 1
    row.draft = document
    if publish:
        row.published = document
    response = _response(division, season, entries, document, matches)
    response.update(
        {
            "revision": row.revision,
            "published": bool(row.published),
            "unpublished_changes": row.draft != row.published,
            "has_results": bool(matches),
            "format": CONFERENCES if division.is_conference_based else PAIRED,
        }
    )
    audit = {
        "revision": row.revision,
        "complete": complete,
        "format": document["format"],
        "seed": document["seed"],
        "weeks": document["weeks"],
    }
    return response, division.division_id, audit


def match_team_entries(session, match_id):
    return list(
        session.scalars(
            select(MatchTeam.team_season_entry_id).where(MatchTeam.match_id == match_id)
        )
    )


def _check_occupied_match_number(session, division_id, number, teams, *, exclude_match_id=None):
    if not teams:
        return
    query = (
        select(Match.match_id, TeamSeasonEntry.clan_tag)
        .join(MatchTeam, MatchTeam.match_id == Match.match_id)
        .join(
            TeamSeasonEntry, TeamSeasonEntry.team_season_entry_id == MatchTeam.team_season_entry_id
        )
        .where(
            Match.division_id == division_id,
            Match.match_type == "regular",
            Match.match_number == number,
            MatchTeam.team_season_entry_id.in_(teams),
        )
        .order_by(TeamSeasonEntry.clan_tag, Match.match_id)
    )
    if exclude_match_id is not None:
        query = query.where(Match.match_id != exclude_match_id)
    occupied = session.execute(query).all()
    if occupied:
        clashes = ", ".join(f"{tag} (match #{match_id})" for match_id, tag in occupied)
        raise ValueError(f"M{number} already has a result for {clashes}.")


def validate_regular_match_number(session, division_id, number, teams, *, exclude_match_id=None):
    _check_occupied_match_number(
        session, division_id, number, teams, exclude_match_id=exclude_match_id
    )
    schedule = session.get(DivisionSchedule, division_id)
    if schedule is None or schedule.published is None:
        return
    if fixture_key(number, teams) not in _fixture_slots(schedule.published):
        raise ValueError(f"M{number} is unavailable for these teams on the published schedule.")
