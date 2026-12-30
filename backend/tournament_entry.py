"""Resolve a published fixture and its registered identities in the caller's transaction."""

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

from import_json_to_db import (
    find_track_by_name,
    get_or_create_player,
    import_match,
    is_missing_player_placeholder,
    load_player_identities,
)
from match_results import result_type
from match_upload import UploadDocument, canonical_json_bytes, validate_race_payload
from models import (
    Match,
    Player,
    PlayerFriendCode,
    PlayerSeasonEntry,
    PlayoffSeries,
    SourceFile,
)
from sqlalchemy import select
from tournament_construction import build
from tournament_format import GROUP, entry_slots, validate_entry
from tournament_setup import registrations, resolve

POINTS = (15, 12, 10, 8, 6, 4, 3, 2, 1, 0)


ROOM_POINTS = {
    7: (15, 10, 7, 5, 3, 1, 0),
    8: (15, 11, 8, 6, 4, 2, 1, 0),
    9: (15, 11, 8, 6, 4, 3, 2, 1, 0),
    10: POINTS,
    11: (15, 12, 10, 9, 8, 7, 6, 5, 4, 2, 1),
    12: (15, 12, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1),
}


def missing_points(team, count):
    legacy = team.get("missing_player_scores") or []
    explicit = team.get("missing_player_results") or []
    if not isinstance(legacy, list) or not isinstance(explicit, list) or len(legacy) > count:
        raise ValueError("Check missing-player award arrays.")
    totals = [None] * count
    for award in explicit:
        if not isinstance(award, dict):
            raise ValueError("Supply a race number and missing-player score.")
        number = award.get("race_number")
        score = award.get("score")
        if (
            type(number) is not int
            or not 1 <= number <= count
            or type(score) is not int
            or score < 0
            or award.get("reason", "unknown")
            not in ("short_roster", "unreplaced_disconnect", "unknown")
        ):
            raise ValueError(f"Check the missing-player award for race {number}.")
        totals[number - 1] = (totals[number - 1] or 0) + score
    for index, score in enumerate(legacy):
        if score is None:
            continue
        if type(score) is not int or score < 0 or (explicit and totals[index] != score):
            raise ValueError(f"Check missing-player totals for race {index + 1}.")
        totals[index] = score
    return totals


def roster(session, event):
    return session.execute(
        select(PlayerSeasonEntry, PlayerFriendCode.friend_code, Player.canonical_name)
        .join(Player, Player.player_id == PlayerSeasonEntry.player_id)
        .join(PlayerFriendCode, PlayerFriendCode.player_id == Player.player_id)
        .where(PlayerSeasonEntry.tournament_id == event.tournament_id)
    ).all()


def editor_roster(members, sides):
    return [
        dict(
            code=code,
            name=name,
            entry=member.team_season_entry_id,
            player_id=member.player_id,
            registration_id=member.player_season_entry_id,
        )
        for member, code, name in members
        if member.team_season_entry_id in sides
    ]


def original_slot(identity):
    return identity["key"], identity["number"] if identity["round"] != GROUP else 1


def correction_slot(session, event, identity):
    view = build(session, identity["host"], identity["event"], before_slot=original_slot(identity))
    slot = next(row for row in entry_slots(view) if row["key"] == identity["key"])
    slot["start"] = fixture_time(view, identity)
    slot["roster"] = editor_roster(roster(session, event), slot["teams"])
    return slot


def checked(session, route, data, replacement=None, *, replay=False):
    if not isinstance(data, dict):
        raise ValueError("Provide one match document.")
    host, slug = route
    event = resolve(session, host, slug, lock=True)
    identity = data.get("tournament")
    before = None
    if replacement:
        original = json.loads(replacement.raw_json)["tournament"]
        if not isinstance(identity, dict) or identity != original | {"revision": event.revision}:
            raise ValueError("A correction must keep the original slot.")
        before = original_slot(original)
    if (
        not isinstance(identity, dict)
        or type(identity.get("id")) is not int
        or identity.get("host") != host
        or identity.get("event") != slug
        or identity.get("id") != event.tournament_id
    ):
        raise ValueError("Tournament document and route must match.")
    if set(data).intersection(
        (
            "league_id",
            "competition",
            "tournament_host",
            "tournament_slug",
            "tournament_pairing_id",
            "season_id",
            "division_id",
            "playoff_format",
            "best_of",
            "playoff_series_id",
            "pairing_id",
            "scrimmage_track_pool",
            "review_submission_id",
            "submission_id",
            "league",
            "season",
            "division",
            "week",
            "match_number",
            "playoff_stage",
            "series_match_number",
            "playoff_series_number",
            "tournament_id",
            "match_type",
            "score_source",
        )
    ):
        raise ValueError("Remove conflicting competition metadata.")
    if not isinstance(data.get("result_type", "played"), str):
        raise ValueError("Supply an explicit result type.")
    kind = result_type(data)
    if "result_type" in data and data["result_type"] != kind:
        raise ValueError("Use an explicit result type.")
    if data.get("format") != "5v5" or "entry_mode" in data:
        raise ValueError("Enter a 5v5 result.")
    if (
        not isinstance(data.get("teams"), dict)
        or len(data["teams"]) != 2
        or not all(
            isinstance(t, dict) and isinstance(t.get("players", {}), dict)
            for t in data["teams"].values()
        )
    ):
        raise ValueError("Select two scheduled teams.")
    if kind == "played" and (data.get("free_win_winner") or data.get("award")):
        raise ValueError("Remove the award recipient for a played match.")
    if kind != "played":
        if data.get("races_played") != 0 or data.get("tracks", []) != []:
            raise ValueError("Use zero races and an empty track list for an award.")
        data.setdefault("tracks", [])
        for team in data["teams"].values():
            team.setdefault("players", {})
    if (
        type(identity.get("number")) is not int
        or type(identity.get("pairing_id")) is not int
        or type(identity.get("revision")) is not int
        or not isinstance(identity.get("key"), str)
    ):
        raise ValueError("Choose a match from the published draw.")
    if not isinstance(data.get("tracks"), list):
        raise ValueError("Supply registered teams and a track list.")
    if type(data.get("races_played")) is not int or data.get("races_played") != len(data["tracks"]):
        raise ValueError("Supply every race.")
    if not all(isinstance(t, str) and 0 < len(t.strip()) <= 512 for t in data["tracks"]) or not all(
        find_track_by_name(session, t, host) for t in set(data["tracks"])
    ):
        raise ValueError("Select tracks from the host catalog.")
    if not all(
        isinstance(side.get("players"), dict)
        and all(
            isinstance(person, dict)
            and isinstance(person.get("race_positions"), list)
            and isinstance(person.get("race_scores"), list)
            and not person.get("aggregate_scores")
            for person in side["players"].values()
        )
        for side in data["teams"].values()
    ):
        raise ValueError("Provide player scores and positions for each side.")
    if any(
        not isinstance(player.get("race_roles", []), list)
        for team in data["teams"].values()
        for player in team["players"].values()
    ):
        raise ValueError("Use an array of race roles.")
    validate_race_payload(data, tournament=True)
    entries = {e.clan_tag: e for e in registrations(session, event)}
    view = build(session, host, slug, before_slot=before)
    if identity.get("key") not in view["ids"]:
        raise ValueError("Unknown pairing.")
    scheduled = next((row for row in entry_slots(view) if row["key"] == identity["key"]), None)
    if not scheduled or scheduled["blocked"]:
        raise ValueError(scheduled["blocked"] if scheduled else "Select a published pairing.")
    slot = {k: v for k, v in identity.items() if k not in ("host", "event", "id")}
    sides = scheduled["teams"]
    start = fixture_time(view, identity)
    if not replay and data.get("scheduled_start", start) != start:
        raise ValueError("Reload the published start for this pairing.")
    members = {
        (member.player_id, member.team_season_entry_id): member
        for member in session.scalars(
            select(PlayerSeasonEntry).where(PlayerSeasonEntry.tournament_id == event.tournament_id)
        )
    }
    codes = [
        code
        for team in data["teams"].values()
        for code, person in team["players"].items()
        if not is_missing_player_placeholder(person)
    ]
    known = dict(
        session.execute(
            select(PlayerFriendCode.friend_code, PlayerFriendCode.player_id).where(
                PlayerFriendCode.friend_code.in_(codes)
            )
        ).all()
    )
    participants = {}
    players = {}
    seen = set()
    count = len(data["tracks"])
    positions = [{} for _ in range(count)]
    for tag, team in data["teams"].items():
        if tag not in entries:
            raise ValueError("Unknown tournament team.")
        entry = entries[tag]
        participants[tag] = entry
        if kind != "played":
            continue
        awards = missing_points(team, count)
        gross = sum(s or 0 for s in awards)
        for code, player in team["players"].items():
            placeholder = is_missing_player_placeholder(player)
            pid = known.get(code)
            member = members.get((pid, entry.team_season_entry_id))
            if not placeholder and (code in players or (pid is not None and pid in seen)):
                raise ValueError("Use each racer only once.")
            if not placeholder:
                if pid is not None:
                    seen.add(pid)
                players[code] = member
            if len(player["race_positions"]) != count or len(player["race_scores"]) != count:
                raise ValueError("Include every player race.")
            roles = player.get("race_roles") or []
            if roles and (
                len(roles) != count or any(role not in (None, "runner", "bagger") for role in roles)
            ):
                raise ValueError("Check the race roles.")
            individual = 0
            for i, (pos, score) in enumerate(zip(player["race_positions"], player["race_scores"])):
                if pos is None and score is None:
                    continue
                if type(score) is not int or score < 0 or (not placeholder and score > 15):
                    raise ValueError(f"{tag} {code}, race {i + 1}: check points.")
                if pos is None:
                    if placeholder:
                        if awards[i] is None:
                            awards[i] = score
                            gross += score
                        continue
                elif type(pos) is not int or not 1 <= pos <= 12 or placeholder:
                    raise ValueError(f"{tag} {code}, race {i + 1}: invalid position.")
                elif pos in positions[i]:
                    raise ValueError(f"Race {i + 1}: finish position {pos} was used twice.")
                else:
                    positions[i][pos] = score
                gross += score
                individual += score
            if placeholder:
                continue
            groups = [player["race_scores"][i : i + 4] for i in range(0, count, 4)]
            if player.get("gp_scores", groups) != groups:
                raise ValueError("GP splits must match the four-race blocks.")
            subtraction = player.get("penalties", 0)
            if type(subtraction) is not int or subtraction < 0:
                raise ValueError("Enter valid player penalties.")
            individual -= subtraction
            gross -= subtraction
            if type(player.get("total_score")) is not int or player["total_score"] != individual:
                raise ValueError("Player points must match race scores.")
        penalty = team.get("penalties", 0)
        if (
            type(team.get("total_score")) is not int
            or type(penalty) is not int
            or penalty < 0
            or gross - penalty != team.get("total_score")
        ):
            raise ValueError(f"Check {tag} totals after awards and penalties.")
    for number, finishes in enumerate(positions, 1):
        table = ROOM_POINTS.get(len(finishes))
        if not table or sorted(finishes) != list(range(1, len(finishes) + 1)):
            raise ValueError(f"Race {number}: check the room size and consecutive positions.")
        for pos, score in finishes.items():
            if score != table[pos - 1]:
                raise ValueError(f"Race {number}: position {pos} earns {table[pos - 1]} points.")
    ids = [e.team_season_entry_id for e in participants.values()]
    if not all(sides) or sorted(ids) != sorted(sides):
        raise ValueError("Use the scheduled participants.")
    by_id = dict(zip(ids, [team["total_score"] for team in data["teams"].values()]))
    scores = [by_id[i] for i in sides]
    validate_entry(view, slot, sides, count, scores, kind)
    data.setdefault("match_label", f"{slug} {slot['round']} {slot['key']} M{slot['number']}")
    content = canonical_json_bytes(data)
    fingerprint = hashlib.sha256(content).hexdigest()
    filename = f"{slot['pairing_id']}-M{slot['number']}-{fingerprint}.json"
    path = Path("tournaments") / str(event.tournament_id) / filename
    document = UploadDocument(content, fingerprint, path, path.as_posix(), filename)
    return document, participants, players


def correction_archive(session, old, document):
    """Reuse a superseded version only when no current result owns it."""

    source = session.scalar(
        select(SourceFile).where(SourceFile.file_sha256 == document.fingerprint)
    )
    if source is None:
        return None
    if source.source_file_id == old.source_file_id:
        raise ValueError("No match changes to save. Edit the result before previewing.")
    in_use = session.scalar(
        select(Match.match_id).where(Match.source_file_id == source.source_file_id)
    )
    if (
        source.tournament_id != old.tournament_id
        or source.archive_status != "complete"
        or not source.storage_object_key
        or in_use is not None
    ):
        raise ValueError("That archive is unavailable for this correction.")
    return source


def store_result(
    session,
    route,
    data,
    document,
    participants,
    players,
    metadata,
    match_id=None,
    *,
    replacement=None,
    archived_source=None,
    links=None,
    profiles=None,
):
    identity = data["tournament"]
    if None in players.values():
        identities = load_player_identities()
        used = set()
        for tag, team in data["teams"].items():
            for code, person in team["players"].items():
                if is_missing_player_placeholder(person):
                    continue
                member = players[code]
                if member is None:
                    player = get_or_create_player(
                        session, code, person, identities, links, profiles
                    )
                    # An approved alternate code can point to an existing team member.
                    team_id = participants[tag].team_season_entry_id
                    member = session.scalar(
                        select(PlayerSeasonEntry).filter_by(
                            tournament_id=identity["id"],
                            team_season_entry_id=team_id,
                            player_id=player.player_id,
                        )
                    )
                    if member is None:
                        member = PlayerSeasonEntry(
                            tournament_id=identity["id"],
                            team_season_entry_id=team_id,
                            player_id=player.player_id,
                            roster_active=True,
                        )
                        session.add(member)
                    players[code] = member
                if member.player_id in used:
                    raise ValueError("Use each racer only once.")
                used.add(member.player_id)
        session.flush()
    if replacement:
        from match_management import (
            _delete_match_rows,
            _detach_match_references,
            _restore_audit_links,
        )

        match_id = replacement.match_id
        created_at = replacement.created_at
        references = _detach_match_references(session, match_id)
        _delete_match_rows(session, replacement)
    source = archived_source
    if source is None:
        source = SourceFile(
            tournament_id=identity["id"],
            source_path=document.source_path,
            source_filename=document.filename,
            file_sha256=document.fingerprint,
            json_shape="single_match",
            **metadata,
        )
        session.add(source)
        session.flush()
    series = None
    if identity["round"] != GROUP:
        series = session.scalars(
            select(PlayoffSeries).where(PlayoffSeries.pairing_id == identity["pairing_id"])
        ).one()
    match = import_match(
        session,
        source,
        None,
        None,
        data,
        Path(document.filename),
        0,
        {},
        {},
        route[0],
        "",
        "",
        match_id_override=match_id,
        event_entries=(participants, players, series),
    )
    if replacement:
        match.created_at = created_at
        _restore_audit_links(session, match_id, *references)
    session.flush()
    build(session, *route)
    return match


def review_players(session, data, approved, requested):
    from match_review import mkc_profiles_from_entries, unapproved_entries

    entries, pending, links, _ = unapproved_entries(
        session, data, approved, requested, lookup_mkc_profiles=True
    )
    if pending:
        raise ValueError("Review and approve new player identities and friend codes first.")
    return entries, links, mkc_profiles_from_entries(entries)


def preview_result(session, route, data, approved, requested, old=None):
    from match_management import _changes, _inventory
    from stats_queries import tournament_detail

    document, participants, players = checked(session, route, data, old)
    archived_source = correction_archive(session, old, document) if old else None
    entries, links, profiles = review_players(session, data, approved, requested)
    match_id = old.match_id if old else None
    summary = None
    before = _inventory(session, old, match_id) if old else None
    if old:
        prior_draw = build(session, *route)
    with session.begin_nested() as trial:
        match = store_result(
            session,
            route,
            data,
            document,
            participants,
            players,
            dict(archive_status="pending"),
            replacement=old,
            archived_source=archived_source,
            links=links,
            profiles=profiles,
        )
        detail = tournament_detail(session, *route, match.match_id)
        if before:
            after = _inventory(session, match, match_id)
            projected = build(session, *route)

            def progression(draw):
                return {
                    "seeds": draw["seeds"],
                    "champion": draw["champion"],
                    "standings": draw["table"],
                    "series": {
                        g["key"]: {
                            name: g[name] for name in ("teams", "wins", "winner", "remaining")
                        }
                        for g in draw["series"]
                    },
                }

            summary = dict(
                changes=_changes(before["original_json"], data)
                + _changes(progression(prior_draw), progression(projected), "draw"),
                records_before=before["records_deleted"],
                records_after=after["records_deleted"],
                record_ids_before=before["record_ids_deleted"],
                references_before=before["references_updated_not_deleted"],
                references_after=after["references_updated_not_deleted"],
                shared_records_preserved=before["shared_records_preserved"],
                new_entries=entries,
            )
        trial.rollback()
    return dict(
        match=detail,
        preview=dict(
            fingerprint=document.fingerprint,
            archive_path=document.display_path,
            new_entries=entries,
            edit_summary=summary,
            expected_source_fingerprint=before["source"]["fingerprint"] if before else None,
        ),
    )


def accept_result(
    storage,
    actor,
    route,
    data,
    fingerprint,
    submission_id=None,
    correction=None,
    *,
    approved=(),
    requested=None,
    submitted_fingerprint=None,
):
    import uuid

    import stats_db as stats
    from acceptance_service import finish_archive, match_save_message
    from admin_auth import record_audit
    from archive_storage import accepted_object_key
    from models import ReviewSubmission
    from stats_queries import tournament_detail

    temporary = f"queue/admin/{uuid.uuid4()}.json"
    with stats.SessionLocal.begin() as session:
        old = None
        if correction:
            old, prior = correction_target(session, route, *correction)
        document, entries, players = checked(session, route, data, old)
        if fingerprint != document.fingerprint:
            raise ValueError("Preview the current document before accepting.")
        _, links, profiles = review_players(session, data, approved, requested)
        if submission_id:
            submission = session.scalar(
                select(ReviewSubmission)
                .where(ReviewSubmission.submission_id == submission_id)
                .with_for_update()
            )
            if (
                not submission
                or submission.status not in ("pending", "in_review")
                or submission.claimed_by_admin_user_id not in (None, actor.admin_user_id)
            ):
                raise ValueError("Submission unavailable or already reviewed.")
            if submission.expires_at <= datetime.now(timezone.utc):
                raise ValueError("Submission expired.")
            if (
                submitted_fingerprint is not None
                and submitted_fingerprint != submission.fingerprint
            ):
                raise ValueError("Reload the submitted original before reviewing this edit.")
            raw = storage.read(submission.queue_object_key)
            if hashlib.sha256(raw).hexdigest() != submission.fingerprint:
                raise ValueError("Reload the submitted file. Its fingerprint has changed.")
            original = json.loads(raw)
            if (
                submission.tournament_id != data["tournament"]["id"]
                or original["tournament"] != data["tournament"]
                or submission.pairing_id != data["tournament"]["pairing_id"]
            ):
                raise ValueError("Review the original tournament slot.")
        key = accepted_object_key(document)
        archived_source = None
        if old:
            archived_source = correction_archive(session, old, document)
            if archived_source:
                key = archived_source.storage_object_key
                try:
                    archived = storage.read(key)
                except OSError as error:
                    raise ValueError("Check storage before restoring this archive.") from error
                if archived != document.content:
                    raise ValueError("Repair the archived result before restoring it.")
        elif session.scalar(select(SourceFile).where(SourceFile.file_sha256 == fingerprint)):
            raise ValueError("That exact archive was previously accepted.")
        from match_upload import (
            AdditionCapture,
            record_addition_logs,
            record_database_log,
            serialize_addition_log,
        )

        capture = AdditionCapture(session)
        match = store_result(
            session,
            route,
            data,
            document,
            entries,
            players,
            dict(
                storage_provider=storage.provider,
                storage_object_key=key,
                archive_status="pending",
                accepted_by_admin_user_id=actor.admin_user_id,
                review_submission_id=submission_id,
            ),
            replacement=old,
            archived_source=archived_source,
            links=links,
            profiles=profiles,
        )
        if old:
            record_audit(
                session,
                actor,
                "tournament.correct",
                target_type="match",
                target_id=match.match_id,
                details={
                    "previous": prior.file_sha256,
                    "archive": prior.storage_object_key,
                    "replacement": fingerprint,
                    "reason": correction[2],
                },
            )
        match_id = match.match_id
        source_id = match.source_file_id
        detail = tournament_detail(session, *route, match_id)
        created = capture.stop()
        if old:
            created.remove(match)
        logs = record_addition_logs(session, created, match_id, actor=actor)
        if old:
            logs.append(
                record_database_log(
                    session,
                    match_id=match_id,
                    operation_type="edit",
                    entity_type="match",
                    entity_id=match_id,
                    summary=f"Edited match {match.match_label}",
                    details={
                        "source_fingerprint_before": prior.file_sha256,
                        "source_fingerprint_after": fingerprint,
                        "reason": correction[2],
                    },
                    actor=actor,
                )
            )
        additions = [serialize_addition_log(log) for log in logs]
        if submission_id:
            original_key = submission.queue_object_key
            submission.status = "accepted"
            submission.accepted_match_id = match_id
            submission.reviewed_at = datetime.now(timezone.utc)
            submission.reviewed_by_admin_user_id = actor.admin_user_id
        record_audit(
            session,
            actor,
            "tournament.accept",
            target_type="match",
            target_id=match_id,
            details={
                "fingerprint": fingerprint,
                "slot": data["tournament"],
                "submission": submission_id,
            },
        )
        if archived_source is None:
            storage.put_temporary(temporary, document.content)
    if archived_source is not None:
        status = "complete"
    else:
        status, _ = finish_archive(
            storage,
            source_file_id=source_id,
            temporary_key=temporary,
            accepted_key=key,
            fingerprint=fingerprint,
            submission_id=submission_id,
            tournament_id=data["tournament"]["id"],
        )
    if submission_id:
        try:
            storage.delete(original_key)
        except Exception:
            # Queue lifecycle also expires abandoned edited copies.
            pass
    return dict(
        status="updated" if correction else "committed",
        match=detail,
        additions=additions,
        message=match_save_message(status, editing=bool(correction)),
        match_id=match_id,
        archive_status=status,
        archive_path=key,
        fingerprint=fingerprint,
    ), 200 if status == "complete" else 202


def correction_target(session, route, match_id, expected, reason):
    resolve(session, *route, lock=True)
    match = session.get(Match, match_id)
    if not match or match.tournament_id != session.info["verified_tournament_id"]:
        raise ValueError("Unknown event match.")
    source = session.get(SourceFile, match.source_file_id)
    if not expected or source.file_sha256 != expected or source.archive_status != "complete":
        raise ValueError("Reload the accepted archive before correcting.")
    if not isinstance(reason, str) or not reason.strip() or len(reason) > 1200:
        raise ValueError("Record a reason for this correction.")
    return match, source


def fixture_time(view, slot):
    window = view["calendar"][slot["key"]]
    return window["games"].get(str(slot["number"]), window["start"])


def withdraw_last(session, actor, route, match_id, expected, reason):
    """Remove only an accepted leaf. The immutable source stays in the archive."""
    from admin_auth import record_audit
    from match_management import _delete_match_rows, _detach_match_references
    from models import TournamentDefinition
    from tournament_setup import snapshot

    match, source = correction_target(session, route, match_id, expected, reason)
    event = resolve(session, *route, lock=True)
    if event.revision != event.published_revision and not build(session, *route).get(
        "confirmed_revision"
    ):
        raise ValueError("Publish pending changes before withdrawing results.")
    slot = json.loads(match.raw_json)["tournament"]
    draw = build(session, *route)
    if slot["round"] == GROUP and draw["table"] and event.confirmed_seeds:
        raise ValueError("Reopen group seeding before removing the result.")
    if slot["round"] != GROUP and len(draw["results"][slot["key"]]) != slot["number"]:
        raise ValueError("Withdraw later series games first.")
    _detach_match_references(session, match_id)
    _delete_match_rows(session, match)
    build(session, *route)
    prior = session.get(TournamentDefinition, (event.tournament_id, event.revision))
    event.revision += 1
    settings = prior.settings | dict(
        operation="withdraw", decision=reason, draft=snapshot(session, event)
    )
    session.add(
        TournamentDefinition(
            tournament_id=event.tournament_id, revision=event.revision, settings=settings
        )
    )
    session.flush()
    event.published_revision = event.revision
    record_audit(
        session,
        actor,
        "tournament.withdraw",
        target_type="tournament",
        target_id=event.tournament_id,
        details=dict(match_id=match_id, slot=slot, fingerprint=source.file_sha256, reason=reason),
    )
    return dict(revision=event.revision, withdrawn=match_id)
