"""Resolve a published fixture and its registered identities in the caller's transaction."""

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

from import_json_to_db import (
    find_track_by_name,
    get_or_create_player,
    import_match,
    load_player_identities,
)
from match_upload import UploadDocument, canonical_json_bytes, validate_race_payload
from models import (
    Player,
    PlayerFriendCode,
    PlayerSeasonEntry,
    PlayoffSeries,
    SourceFile,
    TeamSeasonEntry,
)
from sqlalchemy import select
from tournament_construction import build
from tournament_format import GROUP, entry_slots, validate_entry
from tournament_setup import registrations, resolve

POINTS = (15, 12, 10, 8, 6, 4, 3, 2, 1, 0)


def roster(session, event):
    return session.execute(
        select(PlayerSeasonEntry, PlayerFriendCode.friend_code, Player.canonical_name)
        .join(Player, Player.player_id == PlayerSeasonEntry.player_id)
        .join(PlayerFriendCode, PlayerFriendCode.player_id == Player.player_id)
        .where(PlayerSeasonEntry.tournament_id == event.tournament_id)
    ).all()


def eligible_roster(members, intervals, sides, start):
    for member, code, name in members:
        if member.team_season_entry_id in sides and eligible(
            member, intervals.get(str(member.player_season_entry_id), []), start
        ):
            yield member, code, name


def editor_roster(members, intervals, sides, start):
    return [
        dict(
            code=code,
            name=name,
            entry=member.team_season_entry_id,
            player_id=member.player_id,
            registration_id=member.player_season_entry_id,
        )
        for member, code, name in eligible_roster(members, intervals, sides, start)
    ]


def original_slot(identity):
    return identity["key"], identity["number"] if identity["round"] != GROUP else 1


def correction_slot(session, event, identity):
    view = build(session, identity["host"], identity["event"], before_slot=original_slot(identity))
    slot = next(row for row in entry_slots(view) if row["key"] == identity["key"])
    slot["start"] = fixture_time(view, identity)
    slot["roster"] = editor_roster(
        roster(session, event), windows(session, event), slot["teams"], slot["start"]
    )
    return slot


def checked(session, route, data, replacement=None):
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
            "season_id",
            "division_id",
            "playoff_format",
            "best_of",
            "playoff_series_id",
            "pairing_id",
            "scrimmage_track_pool",
            "league",
            "season",
            "division",
            "week",
            "match_number",
            "playoff_stage",
            "series_match_number",
            "playoff_series_number",
            "tournament_id",
            "tournament_slug",
            "match_type",
            "score_source",
        )
    ):
        raise ValueError("Remove conflicting competition metadata.")
    if data.get("format") != "5v5" or data.get("result_type", "played") != "played":
        raise ValueError("Enter a played 5v5 result.")
    if (
        type(identity.get("number")) is not int
        or type(identity.get("pairing_id")) is not int
        or type(identity.get("revision")) is not int
        or not isinstance(identity.get("key"), str)
    ):
        raise ValueError("Choose a match from the published draw.")
    if not isinstance(data.get("teams"), dict) or not isinstance(data.get("tracks"), list):
        raise ValueError("Supply registered teams and a track list.")
    if type(data.get("races_played")) is not int or data.get("races_played") != len(data["tracks"]):
        raise ValueError("Supply every race.")
    if not 12 <= len(data["tracks"]) or (len(data["tracks"]) % 4):
        raise ValueError("Supply complete four-race GPs.")
    if not all(isinstance(t, str) and 0 < len(t.strip()) <= 512 for t in data["tracks"]) or not all(
        find_track_by_name(session, t, host) for t in set(data["tracks"])
    ):
        raise ValueError("Select tracks from the host catalog.")
    if not all(
        isinstance(side, dict)
        and isinstance(side.get("players"), dict)
        and all(
            isinstance(person, dict)
            and isinstance(person.get("race_positions"), list)
            and isinstance(person.get("race_scores"), list)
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
    validate_race_payload(data)
    entries = {e.clan_tag: e for e in registrations(session, event)}
    view = build(session, host, slug, before_slot=before)
    intervals = windows(session, event)
    if identity.get("key") not in view["ids"]:
        raise ValueError("Unknown pairing.")
    scheduled = next((row for row in entry_slots(view) if row["key"] == identity["key"]), None)
    if not scheduled or scheduled["blocked"]:
        raise ValueError(scheduled["blocked"] if scheduled else "Select a published pairing.")
    slot = {k: v for k, v in identity.items() if k not in ("host", "event", "id")}
    sides = scheduled["teams"]
    start = fixture_time(view, identity)
    members = {
        member.player_id: member
        for member in session.scalars(
            select(PlayerSeasonEntry).where(PlayerSeasonEntry.tournament_id == event.tournament_id)
        )
    }
    codes = [code for team in data["teams"].values() for code in team["players"]]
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
    positions = [set() for _ in range(count)]
    if len(data["teams"]) != 2:
        raise ValueError("Select two scheduled teams.")
    for tag, team in data["teams"].items():
        if team.get("missing_player_results") or team.get("missing_player_scores"):
            raise ValueError("Account for all five registered racers.")
        if tag not in entries:
            raise ValueError("Unknown tournament team.")
        entry = entries[tag]
        participants[tag] = entry
        totals = [0] * count
        gross = 0
        for code, player in team["players"].items():
            pid = known.get(code)
            member = members.get(pid)
            if member and (
                member.team_season_entry_id != entry.team_season_entry_id
                or not eligible(
                    member, intervals.get(str(member.player_season_entry_id), []), start
                )
            ):
                raise ValueError("Player is not eligible for this team at match time.")
            if pid is not None and pid in seen:
                raise ValueError("Use unique registered players on their scheduled team.")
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
                if (
                    type(pos) is not int
                    or not 1 <= pos <= 10
                    or type(score) is not int
                    or score != POINTS[pos - 1]
                ):
                    raise ValueError("Check race positions and points.")
                if pos in positions[i]:
                    raise ValueError("A finish position was used twice.")
                positions[i].add(pos)
                totals[i] += 1
                gross += score
                individual += score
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
            or totals != [5] * count
            or type(penalty) is not int
            or penalty < 0
            or gross - penalty != team.get("total_score")
        ):
            raise ValueError("Check five racers per side and totals after penalties.")
    ids = [e.team_season_entry_id for e in participants.values()]
    if not all(sides) or sorted(ids) != sorted(sides):
        raise ValueError("Use the scheduled participants.")
    by_id = dict(zip(ids, [team["total_score"] for team in data["teams"].values()]))
    scores = [by_id[i] for i in sides]
    validate_entry(view, slot, sides, count, scores)
    data.setdefault("match_label", f"{slug} {slot['round']} {slot['key']} M{slot['number']}")
    content = canonical_json_bytes(data)
    fingerprint = hashlib.sha256(content).hexdigest()
    filename = f"{slot['pairing_id']}-M{slot['number']}-{fingerprint}.json"
    path = Path("tournaments") / str(event.tournament_id) / filename
    document = UploadDocument(content, fingerprint, path, path.as_posix(), filename)
    return document, participants, players


def store_result(session, route, data, document, participants, players, metadata, match_id=None):
    identity = data["tournament"]
    # Only persist first appearances inside the accepted result transaction.
    if None in players.values():
        identities = load_player_identities()
        used = set()
        for tag, team in data["teams"].items():
            for code, person in team["players"].items():
                member = players[code]
                if member is None:
                    player = get_or_create_player(session, code, person, identities)
                    member = PlayerSeasonEntry(
                        tournament_id=identity["id"],
                        team_season_entry_id=participants[tag].team_season_entry_id,
                        player_id=player.player_id,
                        roster_active=True,
                    )
                    players[code] = member
                    session.add(member)
                if member.player_id in used:
                    raise ValueError("Use each racer only once.")
                used.add(member.player_id)
        session.flush()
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
    session.flush()
    build(session, *route)
    return match


def accept_result(storage, actor, route, data, fingerprint, submission_id=None, correction=None):
    import uuid

    import stats_db as stats
    from acceptance_service import finish_archive
    from admin_auth import record_audit
    from archive_storage import accepted_object_key
    from models import ReviewSubmission

    temporary = f"queue/admin/{uuid.uuid4()}.json"
    with stats.SessionLocal.begin() as session:
        old = None
        if correction:
            old, prior = correction_target(session, route, *correction)
        document, entries, players = checked(session, route, data, old)
        if fingerprint != document.fingerprint:
            raise ValueError("Preview the current document before accepting.")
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
            original = json.loads(storage.read(submission.queue_object_key))
            if (
                original["tournament"] != data["tournament"]
                or submission.pairing_id != data["tournament"]["pairing_id"]
            ):
                raise ValueError("Review the original tournament slot.")
        if session.scalar(select(SourceFile).where(SourceFile.file_sha256 == fingerprint)):
            raise ValueError("That exact archive was previously accepted.")
        key = accepted_object_key(document)
        previous_id = None
        if old:
            from match_management import _delete_match_rows, _detach_match_references

            previous_id = old.match_id
            references = _detach_match_references(session, previous_id)
            _delete_match_rows(session, old)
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
            match_id=previous_id,
        )
        if old:
            from match_management import _restore_audit_links

            _restore_audit_links(session, previous_id, *references)
            record_audit(
                session,
                actor,
                "tournament.correct",
                target_type="match",
                target_id=previous_id,
                details={
                    "previous": prior.file_sha256,
                    "archive": prior.storage_object_key,
                    "replacement": fingerprint,
                    "reason": correction[2],
                },
            )
        match_id = match.match_id
        source_id = match.source_file_id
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
        storage.put_temporary(temporary, document.content)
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
        status="committed",
        match_id=match_id,
        archive_status=status,
        archive_path=key,
        fingerprint=fingerprint,
    ), 200 if status == "complete" else 202


def correction_target(session, route, match_id, expected, reason):
    from models import Match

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


def eligible(member, changes, start):
    """A dated change starts inclusively. Unscheduled slots require an explicit all-date choice."""
    active = member.roster_active is not False
    if start and changes:
        start = datetime.fromisoformat(start).astimezone(timezone.utc).isoformat()
    for change in changes:
        if not start and (change["start"] or change["end"]):
            raise ValueError("Set the match date to check roster eligibility.")
        if not change["start"] or change["start"] <= start:
            if not change["end"] or start < change["end"]:
                active = change["active"]
    return active


def windows(session, event):
    from models import TournamentDefinition

    return session.get(TournamentDefinition, (event.tournament_id, event.revision)).settings.get(
        "eligibility", {}
    )


def adjust_member(session, event, form):
    from models import Match, MatchPlayer, MatchTeam, TournamentDefinition
    from tournament_setup import snapshot

    def instant(value):
        if value is None or value == "":
            return None
        if not isinstance(value, str):
            raise ValueError("Choose a dated timestamp with a time zone offset.")
        stamp = datetime.fromisoformat(value)
        if not stamp.tzinfo:
            raise ValueError("Include the time zone offset.")
        return stamp.astimezone(timezone.utc).isoformat()

    previous = session.get(TournamentDefinition, (event.tournament_id, event.revision))
    if (
        not event.published_revision
        or (
            event.revision != event.published_revision
            and previous.settings.get("operation") != "confirm"
        )
        or event.revision != form["revision"]
    ):
        raise ValueError("Reload the published registration list.")
    if (
        type(form["entry_id"]) is not int
        or type(form["active"]) is not bool
        or not str(form.get("reason", "")).strip()
    ):
        raise ValueError("Record the eligibility decision and reason.")
    if not isinstance(form.get("reason"), str) or len(form["reason"]) > 1200:
        raise ValueError("Keep the reason under 1200 characters.")
    start = instant(form.get("start"))
    end = instant(form.get("end"))
    if start and end and start >= end:
        raise ValueError("End must follow start.")
    entry = session.get(TeamSeasonEntry, form["entry_id"])
    player = session.scalar(
        select(PlayerFriendCode).where(PlayerFriendCode.friend_code == form["code"])
    )
    if not entry or entry.tournament_id != event.tournament_id or not player:
        raise ValueError("Choose an event entry and known friend code.")
    member = session.scalar(
        select(PlayerSeasonEntry).where(
            PlayerSeasonEntry.player_id == player.player_id,
            PlayerSeasonEntry.tournament_id == event.tournament_id,
        )
    )
    if member and member.team_season_entry_id != entry.team_season_entry_id:
        raise ValueError("Resolve the other registration before adding this player.")
    if not member and form.get("apply") is not True:
        build(session, event.host, event.slug)
        return dict(conflicts=[], revision=event.revision, applied=False)
    if not member:
        member = PlayerSeasonEntry(
            tournament_id=event.tournament_id,
            player_id=player.player_id,
            team_season_entry_id=entry.team_season_entry_id,
            roster_active=False,
        )
        session.add(member)
        session.flush()
    changes = windows(session, event).copy()
    key = str(member.player_season_entry_id)
    changes[key] = [
        *changes.get(key, []),
        dict(start=start, end=end, active=form["active"], reason=form["reason"]),
    ]
    draw = build(session, event.host, event.slug)
    conflicts = []
    for match in session.scalars(
        select(Match)
        .join(MatchTeam)
        .join(MatchPlayer)
        .where(MatchPlayer.player_season_entry_id == member.player_season_entry_id)
    ).unique():
        slot = json.loads(match.raw_json)["tournament"]
        if not eligible(member, changes[key], fixture_time(draw, slot)):
            conflicts.append(match.match_id)
    if conflicts or form.get("apply") is not True:
        return dict(conflicts=conflicts, revision=event.revision, applied=False)
    event.revision += 1
    settings = previous.settings | dict(
        eligibility=changes, operation="registration", draft=snapshot(session, event)
    )
    session.add(
        TournamentDefinition(
            tournament_id=event.tournament_id, revision=event.revision, settings=settings
        )
    )
    session.flush()
    event.published_revision = event.revision
    return dict(conflicts=[], revision=event.revision, applied=True)


def withdraw_last(session, actor, route, match_id, expected, reason):
    """Remove only an accepted leaf. The immutable source stays in the archive."""
    from admin_auth import record_audit
    from match_management import _delete_match_rows, _detach_match_references
    from models import TournamentDefinition
    from tournament_setup import snapshot

    match, source = correction_target(session, route, match_id, expected, reason)
    event = resolve(session, *route, lock=True)
    if event.revision != event.published_revision and not build(session, *route).get(
        "approved_registration"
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
