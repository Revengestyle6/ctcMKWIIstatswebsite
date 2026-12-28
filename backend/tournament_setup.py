"""Private event setup. Each transaction resolves one host and draft before reading entries."""

import re
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from competition_scope import SUPPORTED_LEAGUES
from models import (
    Player,
    PlayerSeasonEntry,
    Team,
    TeamSeasonEntry,
    Tournament,
    TournamentDefinition,
)
from sqlalchemy import select


def resolve(session, host, slug, *, lock=False):
    if host not in SUPPORTED_LEAGUES:
        raise ValueError("Choose a host league.")
    query = select(Tournament).where(Tournament.host == host, Tournament.slug == slug)
    event = session.scalar(query.with_for_update() if lock else query)
    if not event:
        raise LookupError("Draft unavailable for this host.")
    session.info["verified_tournament_id"] = event.tournament_id
    return event


def registrations(session, event):
    return session.scalars(
        select(TeamSeasonEntry)
        .where(TeamSeasonEntry.tournament_id == event.tournament_id)
        .order_by(TeamSeasonEntry.starting_order)
    ).all()


def snapshot(session, event):
    members = {}
    for row in session.scalars(
        select(PlayerSeasonEntry)
        .where(PlayerSeasonEntry.tournament_id == event.tournament_id)
        .order_by(PlayerSeasonEntry.player_id)
    ):
        members.setdefault(row.team_season_entry_id, []).append(row.player_id)
    return {
        **{
            key: getattr(event, key)
            for key in (
                "host",
                "slug",
                "name",
                "short_name",
                "logo_ref",
                "accent",
                "time_zone",
                "field_size",
                "revision",
                "status",
            )
        },
        "entries": [
            dict(
                entry_id=row.team_season_entry_id,
                team_id=row.team_id,
                tag=row.clan_tag,
                name=row.display_name,
                logo_ref=row.logo_ref,
                color=row.hex_color,
                players=members.get(row.team_season_entry_id, []),
            )
            for row in registrations(session, event)
        ],
    }


def label(value, limit=120):
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > limit:
        raise ValueError(f"Enter a name or tag of 1–{limit} characters.")
    return value.strip()


def logo(value, host):
    if not value:
        return None
    ref = label(value, 512)
    if not re.fullmatch(
        f"/api/admin/tournaments/{host}/assets/[a-f0-9]{{64}}", ref
    ) and not ref.startswith("https://"):
        raise ValueError("Upload a logo for this host or enter an HTTPS URL.")
    return ref


def color(value):
    if not isinstance(value, str) or not re.fullmatch("#[A-Fa-f0-9]{6}", value):
        raise ValueError("Choose a six-digit hex color.")
    return value


def save(session, host, slug, data):
    if (
        host not in SUPPORTED_LEAGUES
        or not re.fullmatch("[a-z0-9]+(-[a-z0-9]+)*", slug)
        or len(slug) > 80
    ):
        raise ValueError("Use a host and lowercase hyphenated slug.")
    allowed = {
        "revision",
        "name",
        "short_name",
        "accent",
        "time_zone",
        "field_size",
        "entries",
        "logo_ref",
    }
    if not isinstance(data, dict) or data.keys() - allowed:
        raise ValueError("Unexpected draft fields.")
    size = data.get("field_size")
    if type(size) is not int or size < 2 or size > 2147483647:
        raise ValueError("Set a field of at least two teams.")
    zone = label(data.get("time_zone"))
    try:
        ZoneInfo(zone)
    except (ZoneInfoNotFoundError, ValueError):
        raise ValueError("Choose a valid time zone.") from None
    revision = data.get("revision")
    if type(revision) is not int or revision < 0:
        raise ValueError("Supply the expected revision.")
    if revision == 0:
        event = Tournament(host=host, slug=slug, revision=1)
        session.add(event)
    else:
        event = resolve(session, host, slug, lock=True)
        if event.published_revision:
            raise ValueError("Published entries are locked. Use the calendar to reschedule.")
        if event.revision != revision:
            raise ValueError("Draft changed. Reload before saving.")
        event.revision += 1
    previous = (
        session.get(TournamentDefinition, (event.tournament_id, revision)) if revision else None
    )
    format_settings = previous.settings.get("construction") if previous else None
    event.name = label(data.get("name"))
    event.short_name = label(data["short_name"], 32) if data.get("short_name") else None
    event.logo_ref = logo(data.get("logo_ref"), host)
    event.accent = color(data.get("accent"))
    event.field_size = size
    event.time_zone = zone
    session.flush()
    session.info["verified_tournament_id"] = event.tournament_id
    entries = data.get("entries")
    if not isinstance(entries, list) or len(entries) > size:
        raise ValueError("Supply entries within the field size.")
    if format_settings:
        prior = previous.settings["draft"]
        if event.time_zone != prior["time_zone"]:
            raise ValueError("Reset the construction before changing its scheduling time zone.")
        if [item.get("entry_id") if isinstance(item, dict) else None for item in entries] != [
            item["entry_id"] for item in prior["entries"]
        ] or size != prior["field_size"]:
            raise ValueError("Reset the construction before changing the field or starting order.")
    existing = {row.team_id: row for row in registrations(session, event)}
    team_ids = set()
    player_ids = set()
    for entry in entries:
        if not isinstance(entry, dict) or entry.keys() - {
            "entry_id",
            "team_id",
            "tag",
            "name",
            "color",
            "logo_ref",
            "players",
        }:
            raise ValueError("Invalid entry fields.")
        team_id = entry.get("team_id")
        if type(team_id) is not int or team_id in team_ids or not session.get(Team, team_id):
            raise ValueError("Choose distinct existing teams.")
        team_ids.add(team_id)
        current = existing.get(team_id)
        if entry.get("entry_id") != (current.team_season_entry_id if current else None):
            raise ValueError("Entry does not belong to this team and draft.")
        players = entry.get("players")
        if (
            not isinstance(players, list)
            or any(type(pid) is not int or pid in player_ids for pid in players)
            or len(set(players)) != len(players)
        ):
            raise ValueError("Register each player once in this field.")
        player_ids.update(players)
    if player_ids != set(
        session.scalars(select(Player.player_id).where(Player.player_id.in_(player_ids)))
    ):
        raise ValueError("Choose existing players.")
    # Release unique tags and positions before swapping slots. Drafts have no results.
    for row in existing.values():
        row.starting_order = None
        # Keep temporary tags outside the 24-character input limit.
        row.clan_tag = f"__temporary_tournament_tag_{row.team_season_entry_id}"
    session.flush()
    members = {
        (row.team_season_entry_id, row.player_id): row
        for row in session.scalars(
            select(PlayerSeasonEntry).where(PlayerSeasonEntry.tournament_id == event.tournament_id)
        )
    }
    for position, entry in enumerate(entries, 1):
        row = existing.pop(entry["team_id"], None)
        if not row:
            row = TeamSeasonEntry(tournament_id=event.tournament_id, team_id=entry["team_id"])
            session.add(row)
        row.display_name = label(entry.get("name"))
        row.clan_tag = label(entry.get("tag"), 24)
        row.hex_color = color(entry["color"]) if entry.get("color") else None
        row.logo_ref = logo(entry.get("logo_ref"), host)
        row.starting_order = position
        session.flush()
        for pid in entry["players"]:
            if not members.pop((row.team_season_entry_id, pid), None):
                session.add(
                    PlayerSeasonEntry(
                        tournament_id=event.tournament_id,
                        player_id=pid,
                        team_season_entry_id=row.team_season_entry_id,
                        roster_active=True,
                    )
                )
    for member in members.values():
        session.delete(member)
    session.flush()
    for removed in existing.values():
        session.delete(removed)
    session.flush()
    result = snapshot(session, event)
    session.add(
        TournamentDefinition(
            tournament_id=event.tournament_id,
            revision=event.revision,
            settings={**(previous.settings if previous else {}), "version": 2, "draft": result},
        )
    )
    return event, result
