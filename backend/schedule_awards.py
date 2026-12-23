import json
import logging
import uuid
from datetime import datetime, timezone

import stats_db as stats
from acceptance_service import finish_archive
from admin_auth import record_audit
from archive_storage import accepted_object_key
from database_text import database_text_key
from division_schedule import ScheduleConflict, _entries, _matches
from import_json_to_db import import_editor_match, load_database_team_aliases, resolve_team_alias
from match_upload import prepare_upload_document, validate_committable_match
from models import Division, DivisionSchedule, MatchTeam, ReviewSubmission, Season, TeamSeasonEntry
from review_queue import ACTIVE_SUBMISSION_STATUSES
from schedule_format import fixture_key
from sqlalchemy import select

logger = logging.getLogger(__name__)


def _pending_slots(session, storage, scope, entries, numbers):
    active = session.scalars(
        select(ReviewSubmission.queue_object_key).where(
            ReviewSubmission.status.in_(ACTIVE_SUBMISSION_STATUSES),
            ReviewSubmission.expires_at > datetime.now(timezone.utc),
        )
    )
    aliases = load_database_team_aliases(session)
    by_tag = {database_text_key(session, entry.clan_tag): key for key, entry in entries.items()}
    pending = set()
    for key in active:
        try:
            data = json.loads(storage.read(key))
        except FileNotFoundError:
            # A queue object may expire while the submission row is being reconciled.
            continue
        if (
            tuple(
                str(data.get(field) or "").strip().lower()
                for field in ("league", "season", "division")
            )
            != scope
            or data.get("match_type") == "playoff"
        ):
            continue
        number = data.get("match_number", data.get("week"))
        if type(number) is not int or number not in numbers:
            continue
        for tag in data.get("teams") or {}:
            resolved = resolve_team_alias(
                aliases, *scope, data.get("match_label") or "", tag, session=session
            )
            entry = by_tag.get(database_text_key(session, tag))
            if entry is None:
                entry = by_tag.get(database_text_key(session, resolved["canonical_tag"]))
            if entry is not None:
                pending.add((number, entry))
    return pending


def _candidates(session, storage, entry_id, *, lock=False):
    division_query = (
        select(Division, Season)
        .join(Season)
        .join(TeamSeasonEntry, TeamSeasonEntry.division_id == Division.division_id)
        .where(TeamSeasonEntry.team_season_entry_id == entry_id)
    )
    if lock:
        division_query = division_query.with_for_update(of=Division)
    context = session.execute(division_query).one_or_none()
    if context is None:
        raise LookupError("Team season entry was not found.")
    division, season = context
    schedule = session.get(DivisionSchedule, division.division_id)
    if not schedule or not schedule.published:
        return None, {}
    entries = _entries(session, division)
    if entries[entry_id].competition_status != "dropped":
        raise ValueError("Save the team's dropped status before awarding matches.")
    scope = (season.league_code, season.season_code, division.division_code)
    occupied = {
        (match["number"], team) for match in _matches(session, division) for team in match["teams"]
    }
    open_fixtures = [
        (week["start_date"], fixture)
        for week in schedule.published["weeks"]
        for fixture in week["fixtures"]
        if entry_id in fixture["teams"]
        and not any(
            (fixture["number"], team) in occupied or team not in entries
            for team in fixture["teams"]
        )
    ]
    if not open_fixtures:
        return schedule.revision, {}
    pending = _pending_slots(
        session, storage, scope, entries, {fixture["number"] for _, fixture in open_fixtures}
    )
    candidates = {}
    for date, fixture in open_fixtures:
        number, teams = fixture["number"], fixture["teams"]
        is_pending = any((number, team) in pending for team in teams)
        active = [team for team in teams if entries[team].competition_status != "dropped"]
        kind = "free_win" if active else "mutual_tie"
        tags = [entries[team].clan_tag for team in teams]
        scores = [150 if team in active else 0 for team in teams]
        match = dict(zip(("league", "season", "division"), scope))
        match.update(
            {
                "match_type": "regular",
                "match_number": number,
                "result_type": kind,
                "format": "5v5",
                "races_played": 0,
                "rxx": [],
                "tracks": [],
                "title_str": "#title 0 races\n",
                "teams": {
                    tag: {"total_score": score, "penalties": 0, "players": {}}
                    for tag, score in zip(tags, scores)
                },
                "review_notes": f"Schedule fixture {fixture['id']}: award after team season entry #{entry_id} dropped.",
            }
        )
        document = prepare_upload_document(match)
        candidates[fixture["id"]] = (
            match,
            document,
            teams,
            {
                "fixture": fixture["id"],
                "number": number,
                "date": date,
                "pending": is_pending,
                "fingerprint": document.fingerprint,
                "type": kind,
                "teams": [entries[team].display_name or entries[team].clan_tag for team in teams],
                "scores": scores,
            },
        )
    return schedule.revision, candidates


def preview_drop_awards(session, storage, entry_id):
    revision, candidates = _candidates(session, storage, entry_id)
    return {"revision": revision, "fixtures": [item[3] for item in candidates.values()]}


def award_dropped_fixtures(storage, actor, entry_id, revision, approved):
    if not isinstance(approved, dict) or not approved:
        raise ValueError("Choose at least one reviewed match to award.")
    staged = []
    try:
        with stats.SessionLocal.begin() as session:
            latest_revision, candidates = _candidates(session, storage, entry_id, lock=True)
            if latest_revision is None or revision != latest_revision:
                raise ScheduleConflict("The schedule changed. Preview the awards again.")
            for fixture_id, fingerprint in approved.items():
                candidate = candidates.get(fixture_id)
                if (
                    not candidate
                    or candidate[3]["pending"]
                    or candidate[1].fingerprint != fingerprint
                ):
                    raise ScheduleConflict(
                        "A scheduled match changed or has a result awaiting review. Preview the awards again."
                    )

            for fixture_id in approved:
                match_data, document, entries, summary = candidates[fixture_id]
                validate_committable_match(match_data)
                accepted_key = accepted_object_key(document)
                temp_key = f"queue/schedule-awards/{uuid.uuid4()}.json"
                match = import_editor_match(
                    session,
                    match_data,
                    source_path=document.source_path,
                    source_filename=document.filename,
                    file_sha256=document.fingerprint,
                    source_metadata={
                        "storage_provider": storage.provider,
                        "storage_object_key": accepted_key,
                        "archive_status": "pending",
                        "accepted_by_admin_user_id": actor.admin_user_id,
                    },
                )
                imported_entries = session.scalars(
                    select(MatchTeam.team_season_entry_id).where(
                        MatchTeam.match_id == match.match_id
                    )
                ).all()
                if fixture_key(summary["number"], imported_entries) != fixture_key(
                    summary["number"], entries
                ):
                    raise ScheduleConflict(
                        "The award resolved to different team entries. Check the team tags."
                    )
                record_audit(
                    session,
                    actor,
                    "schedule.drop_award",
                    target_type="match",
                    target_id=match.match_id,
                    details={
                        "fixture": fixture_id,
                        "dropped_entry": entry_id,
                        "result": summary["type"],
                    },
                )
                staged.append(
                    (
                        match.match_id,
                        match.source_file_id,
                        temp_key,
                        accepted_key,
                        document.fingerprint,
                    )
                )
                storage.put_temporary(temp_key, document.content)
    except Exception:
        for _, _, key, _, _ in staged:
            try:
                storage.delete(key)
            except Exception:
                logger.warning("Could not clean up staged award object %s", key, exc_info=True)
        raise

    results = []
    for match_id, source_id, temp_key, accepted_key, fingerprint in staged:
        status, _ = finish_archive(
            storage,
            source_file_id=source_id,
            temporary_key=temp_key,
            accepted_key=accepted_key,
            fingerprint=fingerprint,
            submission_id=None,
        )
        results.append({"match_id": match_id, "archive_status": status})
    return results
