"""Trusted recovery bundles. Load only into a fresh staging schema."""

import base64
import hashlib
import json
import uuid
from pathlib import Path

from archive_storage import accepted_object_key
from match_upload import UploadDocument
from models import (
    AdminAuditLog,
    Match,
    Player,
    PlayerFriendCode,
    PlayerSeasonEntry,
    PlayoffSeries,
    SourceFile,
    Team,
    TeamSeasonEntry,
    Tournament,
    TournamentDefinition,
    TournamentPairing,
    Track,
    TrackAlias,
)
from sqlalchemy import select, text
from tournament_construction import build
from tournament_entry import checked, store_result
from tournament_format import GROUP
from tournament_setup import resolve

REGISTRY = (Team, Player, PlayerFriendCode, Track, TrackAlias)
EVENT = (
    Tournament,
    TournamentDefinition,
    TeamSeasonEntry,
    PlayerSeasonEntry,
    TournamentPairing,
    PlayoffSeries,
)


def rows(session, model, where):
    table = model.__table__
    values = session.execute(select(table).where(where)).mappings()
    return [
        {
            key: value
            for key, value in row.items()
            if key not in ("first_seen_match_id", "last_seen_match_id")
        }
        for row in values
    ]


def export_event(session, host, slug, storage, media):
    event = resolve(session, host, slug, lock=True)
    build(session, host, slug)
    owner = event.tournament_id
    tables = {
        m.__tablename__: rows(session, m, m.__table__.c.tournament_id == owner) for m in EVENT
    }
    registered = [e["player_id"] for e in tables["player_season_entries"]]
    teams = [e["team_id"] for e in tables["team_season_entries"]]
    for model, where in (
        (Team, Team.team_id.in_(teams)),
        (Player, Player.player_id.in_(registered)),
        (PlayerFriendCode, PlayerFriendCode.player_id.in_(registered)),
        (Track, Track.league_code == host),
        (
            TrackAlias,
            TrackAlias.track_id.in_(select(Track.track_id).where(Track.league_code == host)),
        ),
    ):
        tables[model.__tablename__] = rows(session, model, where)
    logos = {}
    for row in tables["tournaments"] + tables["team_season_entries"]:
        ref = row["logo_ref"]
        if ref and ref.startswith("/api/"):
            key = f"tournament-logos/{host}/{ref.split('/')[-1]}.webp"
            logos[key] = base64.b64encode(media.read(key).content).decode()
    documents = []
    for source, match in session.execute(
        select(SourceFile, Match)
        .join(Match, Match.source_file_id == SourceFile.source_file_id)
        .where(SourceFile.tournament_id == owner)
        .order_by(Match.match_id)
    ):
        if source.archive_status != "complete" or not source.storage_object_key:
            raise ValueError("Repair the event archive before exporting.")
        body = storage.read(source.storage_object_key)
        if hashlib.sha256(body).hexdigest() != source.file_sha256:
            raise ValueError("Accepted archive fingerprint mismatch.")
        documents.append(
            dict(
                key=source.storage_object_key,
                sha256=source.file_sha256,
                body=base64.b64encode(body).decode(),
                match_id=match.match_id,
            )
        )
    originals = []
    for source in session.scalars(
        select(SourceFile).where(
            SourceFile.tournament_id == owner,
            ~SourceFile.source_file_id.in_(select(Match.source_file_id)),
        )
    ):
        if source.archive_status != "complete" or not source.storage_object_key:
            raise ValueError("Resolve superseded archive metadata before export.")
        content = storage.read(source.storage_object_key)
        if hashlib.sha256(content).hexdigest() != source.file_sha256:
            raise ValueError("Superseded archive digest mismatch.")
        originals.append(
            dict(
                key=source.storage_object_key,
                sha256=source.file_sha256,
                body=base64.b64encode(content).decode(),
            )
        )
    from models import ReviewSubmission

    reviews = rows(session, ReviewSubmission, ReviewSubmission.tournament_id == owner)
    receipts = [row["submission_id"] for row in reviews]
    decisions = rows(
        session,
        AdminAuditLog,
        ((AdminAuditLog.target_type == "review_submission") & AdminAuditLog.target_id.in_(receipts))
        | (
            (AdminAuditLog.action.like("tournament.%"))
            & (
                (
                    (AdminAuditLog.target_type == "tournament")
                    & (AdminAuditLog.target_id == str(owner))
                )
                | (
                    (AdminAuditLog.target_type == "match")
                    & AdminAuditLog.target_id.in_([str(row["match_id"]) for row in documents])
                )
            )
        ),
    )
    for row in reviews:
        if row["status"] in ("accepted", "rejected", "expired"):
            decisions.append(
                dict(
                    action="tournament.review." + row["status"],
                    target_type="review_submission",
                    target_id=row["submission_id"],
                    request_id="event-export:" + row["submission_id"],
                    admin_user_id=row["reviewed_by_admin_user_id"],
                    created_at=row["updated_at"],
                    admin_audit_log_id=None,
                    details_json=json.dumps(
                        dict(
                            pairing_id=row["pairing_id"],
                            fingerprint=row["fingerprint"],
                            accepted_match_id=row["accepted_match_id"],
                            note=row["decision_note"],
                        )
                    ),
                )
            )
    return json.dumps(
        dict(
            version=1,
            host=host,
            event=slug,
            originals=originals,
            tables=tables,
            logos=logos,
            documents=documents,
            decisions=decisions,
        ),
        default=str,
        ensure_ascii=False,
    )


def restore_event(session, route, bundle, storage, media):
    """Preserve IDs and immutable keys. Reject collisions instead of merging identities."""
    if bundle["version"] != 1 or route != (bundle["host"], bundle["event"]):
        raise ValueError("Choose the exact exported event.")
    if len(bundle["tables"]["tournaments"]) != 1:
        raise ValueError("Recover one event at a time.")
    owner = bundle["tables"]["tournaments"][0]["tournament_id"]
    for model in REGISTRY + EVENT:
        table = model.__table__
        if session.scalar(select(table).limit(1)) is not None:
            raise ValueError("Restore to an empty migrated staging schema.")
        for row in bundle["tables"][table.name]:
            if model in EVENT and row["tournament_id"] != owner:
                raise ValueError("Mixed event bundle.")
            if model is Tournament:
                from sqlalchemy import null

                row = row | {"published_revision": None, "status": "draft"}
                if row.get("confirmed_seeds") is None:
                    row = row | {"confirmed_seeds": null()}
            session.execute(table.insert().values(**row))
        if model is TournamentDefinition:
            session.execute(
                Tournament.__table__.update()
                .where(Tournament.tournament_id == owner)
                .values(
                    status=bundle["tables"]["tournaments"][0]["status"],
                    published_revision=bundle["tables"]["tournaments"][0]["published_revision"],
                )
            )
        if len(table.primary_key.columns) == 1:
            column = list(table.primary_key.columns)[0].name
            session.execute(
                text(f"""SELECT setval(pg_get_serial_sequence('{table.name}','{column}'),
                coalesce(max({column}),1),count(*)>0) FROM {table.name}""")
            )
    event = resolve(session, *route, lock=True)
    for key, encoded in bundle["logos"].items():
        content = base64.b64decode(encoded, validate=True)
        if key != f"tournament-logos/{route[0]}/{hashlib.sha256(content).hexdigest()}.webp":
            raise ValueError("Unexpected event logo digest.")
        media.put(key, content, "image/webp")
    for decision in bundle["decisions"]:
        original_actor = decision["admin_user_id"]
        decision = dict(decision, admin_user_id=None)
        if original_actor is not None:
            fields = json.loads(decision["details_json"])
            decision["details_json"] = json.dumps(fields | {"exported_actor_id": original_actor})
        decision.pop("admin_audit_log_id")
        session.add(AdminAuditLog(**decision))
    view = build(session, *route)
    order = {game["key"]: n for n, game in enumerate(view["series"], 1)}

    def sequence(record):
        slot = json.loads(base64.b64decode(record["body"]))["tournament"]
        return (0 if slot["round"] == GROUP else order[slot["key"]], slot["number"])

    for archived in bundle["originals"] + bundle["documents"]:
        raw = base64.b64decode(archived["body"], validate=True)
        digest = hashlib.sha256(raw).hexdigest()
        identity = json.loads(raw)["tournament"]
        if (identity["host"], identity["event"], identity["id"]) != (
            *route,
            event.tournament_id,
        ) or archived["sha256"] != digest:
            raise ValueError("Archive owner or digest mismatch.")
        name = f"{identity['pairing_id']}-M{identity['number']}-{digest}.json"
        path = Path("tournaments") / str(event.tournament_id) / name
        upload = UploadDocument(raw, digest, path, path.as_posix(), name)
        if accepted_object_key(upload) != archived["key"]:
            raise ValueError("Unexpected recovery path.")
        temporary = f"queue/recovery/{uuid.uuid4()}.json"
        storage.put_temporary(temporary, raw)
        storage.promote(temporary, archived["key"], digest)
        if "match_id" not in archived:
            session.add(
                SourceFile(
                    tournament_id=event.tournament_id,
                    source_path=upload.source_path,
                    source_filename=name,
                    file_sha256=digest,
                    json_shape="single_match",
                    storage_provider=storage.provider,
                    storage_object_key=archived["key"],
                    archive_status="complete",
                )
            )
    session.flush()
    for row in sorted(bundle["documents"], key=sequence):
        content = base64.b64decode(row["body"], validate=True)
        data = json.loads(content)
        if (
            hashlib.sha256(content).hexdigest() != row["sha256"]
            or storage.read(row["key"]) != content
        ):
            raise ValueError("Restore accepted objects before replay.")
        original = data["tournament"]["revision"]
        if original > event.revision or not session.get(
            TournamentDefinition, (event.tournament_id, original)
        ):
            raise ValueError("Unknown publication revision.")
        current = data | {"tournament": data["tournament"] | {"revision": event.revision}}
        document, entries, players = checked(session, route, current)
        document = type(document)(
            content, row["sha256"], document.final_path, document.source_path, document.filename
        )
        store_result(
            session,
            route,
            data,
            document,
            entries,
            players,
            dict(
                storage_provider=storage.provider,
                storage_object_key=row["key"],
                archive_status="complete",
            ),
            match_id=row["match_id"],
        )
    session.execute(
        text(
            "SELECT setval(pg_get_serial_sequence('matches','match_id'),coalesce(max(match_id),1),count(*)>0) FROM matches"
        )
    )
    return build(session, *route)
