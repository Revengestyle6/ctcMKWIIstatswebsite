"""Versioned admin construction. Rehearsal scores are request-local and never written."""

import json
from collections import defaultdict
from datetime import datetime
from hashlib import sha256

from models import (
    Match,
    MatchTeam,
    PlayoffSeries,
    ReviewSubmission,
    TournamentDefinition,
    TournamentPairing,
)
from sqlalchemy import null, select
from tournament_format import GROUP, fields, plan, seed_order
from tournament_setup import registrations, resolve, snapshot


def digest(data):
    return sha256(json.dumps(data, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def pairing_key(row):
    return row.home_source["key"]


class RecordedScores(dict):
    """Keep the result kind with the two entry-keyed scores during projection."""

    kind = "played"


def accepted(session, event, pairings):
    """One result read for the complete draw, in recorded participant order."""
    rows = session.execute(
        select(
            Match.pairing_id,
            Match.match_id,
            Match.series_match_number,
            MatchTeam.team_season_entry_id,
            MatchTeam.final_score,
            Match.import_status,
            Match.result_type,
        )
        .join(MatchTeam, MatchTeam.match_id == Match.match_id)
        .where(Match.tournament_id == event.tournament_id)
        .order_by(Match.match_id, MatchTeam.match_team_id)
    )
    by_id = {row.pairing_id: pairing_key(row) for row in pairings}
    grouped = defaultdict(lambda: defaultdict(RecordedScores))
    for pair_id, match_id, sequence, team, score, status, kind in rows:
        if status != "imported" or score is None or pair_id not in by_id:
            raise ValueError(f"Review match {match_id} before constructing the next round.")
        key = by_id[pair_id]
        sides = grouped[key][sequence or 1]
        if team in sides:
            raise ValueError(f"Duplicate participant for {key}.")
        sides.kind = kind
        sides[team] = score
    return grouped


def pairing_specs(view):
    for index, game in enumerate(view["config"]["fixtures"], 1):
        yield (
            game["key"],
            GROUP,
            game["meeting"],
            index,
            dict(entry_id=game["home"]),
            dict(entry_id=game["away"]),
        )
    for game in view["series"]:
        key = game["round"]
        rule = view["config"]["rounds"][key]

        def source(slot):
            if rule["reseed"]:
                return dict(kind="reseed", pool=game["pool"], offset=slot)
            if slot.startswith("S"):
                return dict(kind="seed", seed=int(slot[1:]))
            return dict(kind="winner" if slot.startswith("W") else "loser", source=slot[2:])

        a, b = game["sources"]
        left, right = (source(a), source(b))
        if rule["reseed"]:
            left["offset"] = game["position"]
            right["offset"] = -game["position"]
        yield (
            game["key"],
            "placement" if key == "P" else "elimination",
            1 if key == "P" else int(key[1:]),
            game["position"],
            left,
            right,
        )


def materialize(session, event, view, pairings, series_rows):
    """Reuse existing IDs even when two group rows exchange calendar positions."""
    existing = {pairing_key(row): row for row in pairings}
    series_by_id = {s.pairing_id: s for s in series_rows}
    specs = list(pairing_specs(view))
    needed = {spec[0] for spec in specs}
    for key, row in existing.items():
        if key not in needed and row.pairing_id in series_by_id:
            session.delete(series_by_id[row.pairing_id])
    # Free the unique series positions before permuting the registered draw.
    for item in series_rows:
        if item not in session.deleted:
            item.series_number += len(specs) + len(existing)
    session.flush()
    for key, row in existing.items():
        if key not in needed:
            session.delete(row)
        elif row.stage == GROUP:
            row.position += len(specs) + len(existing)
    session.flush()
    lookup = {}
    for key, stage, round_no, position, home, away in specs:
        row = existing.get(key)
        if not row:
            row = TournamentPairing(tournament_id=event.tournament_id)
            session.add(row)
        slot = view["calendar"][key]
        row.stage = stage
        row.round_number = round_no
        row.position = position
        row.home_source = home | {"key": key}
        row.away_source = away
        row.starts_at = datetime.fromisoformat(slot["start"]) if slot["start"] else None
        row.ends_at = datetime.fromisoformat(slot["end"]) if slot["end"] else None
        lookup[key] = row
    session.flush()
    for i, game in enumerate(view["series"], 1):
        row = lookup[game["key"]]
        series = series_by_id.get(row.pairing_id)
        if not series:
            series = PlayoffSeries(tournament_id=event.tournament_id, pairing_id=row.pairing_id)
            session.add(series)
        rule = view["config"]["rounds"][game["round"]]
        series.series_number = i
        series.best_of = rule["best_of"]
        series.stage = row.stage
        series.display_label = rule["name"] + " " + str(row.position)
    session.flush()
    return {key: row.pairing_id for key, row in lookup.items()}


def affected(old, new):
    prior = {g["key"]: g for g in old["series"]}
    return [
        g["key"]
        for g in new["series"]
        if g["key"] not in prior or g["teams"] != prior[g["key"]]["teams"]
    ]


def differences(previous, config):
    if not previous:
        return ["First construction"]
    changes = [name for name in config if name != "times" and config[name] != previous[name]]
    before = previous["times"]
    after = config["times"]
    return changes + [
        key for key in sorted(before.keys() | after.keys()) if before.get(key) != after.get(key)
    ]


def build(session, host, slug, data=None, *, before_slot=None):
    event = resolve(session, host, slug, lock=True)
    entries = registrations(session, event)
    if event.field_size != len(entries):
        raise ValueError(
            f"Fill all {event.field_size} entries and save before constructing the draw."
        )
    current = session.get(TournamentDefinition, (event.tournament_id, event.revision))
    settings = current.settings
    previous = settings.get("construction")
    if data is None:
        data = {"revision": event.revision, "action": "preview"}
    fields(
        data, ("revision", "action", "config", "scores", "order", "reason", "trial_seeds", "review")
    )
    action = data.get("action")
    if type(data.get("revision")) is not int or data["revision"] != event.revision:
        raise ValueError("Revision changed. Reload the draft and review the draw again.")
    if action not in ("reopen", "preview", "save", "publish", "confirm", "simulate", "reset"):
        raise ValueError("Unknown construction action.")
    simulate = action == "simulate"
    write = action in ("save", "publish", "confirm")
    if not simulate and (data.get("scores") or data.get("trial_seeds")):
        raise ValueError("Rehearsal scores are preview-only.")
    params = data.get("config", previous if previous is not None else {})
    if not isinstance(params, dict):
        raise ValueError("Supply construction settings.")
    if type(data.get("trial_seeds", False)) is not bool:
        raise ValueError("Choose whether to use trial seeds.")
    pairs = session.scalars(
        select(TournamentPairing).where(TournamentPairing.tournament_id == event.tournament_id)
    ).all()
    ids = {pairing_key(p): p.pairing_id for p in pairs}
    played = accepted(session, event, pairs)
    if before_slot:
        key, number = before_slot
        prior = {n: result for n, result in played[key].items() if n < number}
        if prior:
            played[key] = prior
        else:
            del played[key]
        # The full dependency graph is rechecked after writing the replacement.
        current = next(row for row in pairs if pairing_key(row) == key)
        for row in pairs:
            if row.stage == GROUP or pairing_key(row) == key:
                continue
            if (
                current.stage == GROUP
                or row.round_number > current.round_number
                or (row.stage == "placement" and current.stage != "placement")
            ):
                played.pop(pairing_key(row), None)
    if action == "reopen":
        if set(data) - {"revision", "action", "reason"} or len(str(data.get("reason", ""))) > 1000:
            raise ValueError("Send the current revision and a concise reason.")
        if (
            not event.confirmed_seeds
            or not isinstance(data.get("reason"), str)
            or not data["reason"].strip()
            or not previous
            or not previous["fixtures"]
        ):
            raise ValueError("Supply a reason to reopen confirmed group standings.")
        if any(row.stage != GROUP and pairing_key(row) in played for row in pairs):
            raise ValueError("Resolve recorded playoff results in reverse dependency order first.")
        if not event.published_revision or settings.get("operation") == "save":
            raise ValueError("Publish calendar edits first.")
        event.confirmed_seeds = null()
        event.standings_revision = None
        event.revision += 1
        session.add(
            TournamentDefinition(
                tournament_id=event.tournament_id,
                revision=event.revision,
                settings=settings
                | dict(
                    operation="reopen",
                    decision=data["reason"].strip(),
                    draft=snapshot(session, event),
                ),
            )
        )
        session.flush()
        event.published_revision = event.revision
        session.flush()
        return build(session, host, slug)
    if action == "reset":
        if not previous:
            raise ValueError("Save a construction before resetting it.")
        if event.published_revision or played:
            raise ValueError("Cannot reset a published or occupied draw.")
        session.query(PlayoffSeries).filter_by(tournament_id=event.tournament_id).delete()
        session.query(TournamentPairing).filter_by(tournament_id=event.tournament_id).delete()
        event.revision += 1
        session.add(
            TournamentDefinition(
                tournament_id=event.tournament_id,
                revision=event.revision,
                settings={"version": 2, "draft": snapshot(session, event), "operation": "reset"},
            )
        )
        return {"revision": event.revision, "reset": True}
    if played and not previous:
        raise ValueError("Existing results require the published draw.")
    seed_info = event.confirmed_seeds or {}
    reason = data.get("reason", "")
    order = data.get("order")
    if not isinstance(reason, str) or len(reason) > 1000:
        raise ValueError("Keep the decision within 1000 characters.")

    def project(config, scores, *, test=False):
        return plan(
            entries,
            config,
            event.time_zone,
            scores,
            confirmed=seed_info.get("entries"),
            simulate=test,
            recorded=played,
            order=order if test or action == "confirm" else seed_info.get("order"),
            reason=reason if test or action == "confirm" else seed_info.get("reason", ""),
            trial_seeds=test and data.get("trial_seeds") is True,
        )

    published = event.published_revision
    if published and not previous:
        raise ValueError("Restore the published definition before editing.")
    # Registration seeds belong only to a playoff-only draw. Group qualification
    # must never inherit them when the administrator changes stages.
    if previous and previous["mode"] == "playoffs" and params.get("mode") != "playoffs":
        seed_info = {}
    view = project(params, {})
    official = view["results"]
    review = digest([event.tournament_id, event.revision, view["config"], official])
    prior = (
        session.get(TournamentDefinition, (event.tournament_id, published)).settings.get(
            "construction"
        )
        if published
        else None
    )
    changes = differences(prior, view["config"])
    structure = {
        key
        for key, value in view["config"].items()
        if previous and key != "times" and value != previous[key]
    }
    playoff_started = any(row.stage != GROUP and pairing_key(row) in played for row in pairs)
    if published and structure:
        if action == "save":
            raise ValueError(
                "Preview and publish draw changes together. Calendar edits can be saved separately."
            )
        if settings.get("operation") == "save":
            raise ValueError("Publish saved calendar changes before changing the draw.")
        if playoff_started or (played and structure - {"rounds", "slots"}):
            raise ValueError(
                "Recorded results protect this draw. Only unstarted playoffs can be changed."
            )
        submissions = session.scalars(
            select(ReviewSubmission).where(ReviewSubmission.tournament_id == event.tournament_id)
        ).all()
        if any(row.status in ("pending", "in_review") for row in submissions):
            raise ValueError(
                "Finish reviewing pending tournament submissions before changing the draw."
            )
        removed = {ids[key] for key in ids.keys() - view["calendar"].keys()}
        if any(row.pairing_id in removed for row in submissions):
            raise ValueError("A reviewed submission references a pairing this change would remove.")
    previous_times = (prior or {}).get("times", {})
    date_changes = [
        {"key": key, "before": previous_times.get(key), "after": view["config"]["times"].get(key)}
        for key in changes
        if key in previous_times or key in view["config"]["times"]
    ]
    if simulate:
        overrides = fields(data.get("scores", {}), view["calendar"])
        trial = project(params, dict(overrides), test=True)
        changed = affected(view, trial)
        trial.update(affected=changed, blocked=[k for k in changed if k in played], simulation=True)
        view = trial
    if write:
        if played:
            for code in played:
                if view["calendar"][code] != settings["calendar"][code]:
                    raise ValueError(
                        f"Match {code} already has a result and cannot be rescheduled."
                    )
        if action in ("publish", "confirm") and data.get("review") != review:
            raise ValueError("Preview this revision and the latest results before proceeding.")
        if action in ("publish", "confirm") and view["missing"]:
            raise ValueError("Complete all required group meetings first.")
        if action == "confirm":
            if (
                not published
                or settings.get("operation") == "save"
                or view["config"] != previous
                or event.confirmed_seeds
                or params["mode"] != "both"
                or not view["group_complete"]
            ):
                raise ValueError("Publish the draw and finish the group before confirming seeds.")
            seeds = seed_order(view["table"], params["qualifiers"], order, reason)
            event.confirmed_seeds = dict(entries=seeds, order=order, reason=reason.strip())
            event.standings_revision = event.revision
            seed_info = event.confirmed_seeds
            view = project(params, {})
        elif published and structure and not reason.strip():
            raise ValueError("Enter a reason to publish format, pairing or bracket changes.")
        if action == "save" and published and view["config"] == previous:
            raise ValueError("There are no calendar changes to save.")
        if action == "publish" and published and not changes:
            raise ValueError("There are no reviewed changes to publish.")
        event.revision += 1

        if action != "confirm":
            series_rows = session.scalars(
                select(PlayoffSeries).where(PlayoffSeries.tournament_id == event.tournament_id)
            ).all()
            ids = materialize(session, event, view, pairs, series_rows)
        if action == "publish" and previous and previous["mode"] == "playoffs" and view["table"]:
            event.confirmed_seeds = null()
            event.standings_revision = None
        if not view["table"] and not event.confirmed_seeds and action == "publish":
            event.confirmed_seeds = {"entries": view["seeds"], "reason": "Registration order"}
            event.standings_revision = event.revision
        session.flush()
        session.add(
            TournamentDefinition(
                tournament_id=event.tournament_id,
                revision=event.revision,
                settings={
                    "version": 2,
                    "draft": snapshot(session, event),
                    "construction": view["config"],
                    "calendar": view["calendar"],
                    "decision": reason,
                    "pairings": ids,
                    "operation": action,
                },
            )
        )
        session.flush()
        if action == "publish":
            if not published:
                event.status = "upcoming"
            event.published_revision = event.revision
            session.flush()
            changes = []
            date_changes = []
    if write:
        # A saved revision is itself reviewable without an extra round trip.
        review = digest([event.tournament_id, event.revision, view["config"], official])
    view.update(
        revision=event.revision,
        status=event.status,
        published_revision=event.published_revision,
        confirmed_revision=settings.get("operation") == "confirm"
        and event.published_revision == event.revision - 1,
        confirmed=event.confirmed_seeds,
        standings_revision=event.standings_revision,
        changes=changes,
        date_changes=date_changes,
        ids=ids,
        review=review,
        occupied=list(played),
        playoff_started=playoff_started,
        draw_changed=bool(published and structure and action != "publish"),
        calendar_draft=settings.get("operation") == "save" if not write else action == "save",
        time_zone=event.time_zone,
        teams=[
            {
                "id": e.team_season_entry_id,
                "team_id": e.team_id,
                "name": e.display_name,
                "tag": e.clan_tag,
            }
            for e in entries
        ],
    )
    return view
