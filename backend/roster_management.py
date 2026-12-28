"""Admin registration against an exact league team entry. Appearance history is match-owned."""

import re

from alias_management import add_player_friend_code
from competition_scope import require_league_scope
from match_editor_catalog import roster_players
from models import Division, Player, PlayerSeasonEntry, Season, TeamSeasonEntry
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from stats_queries import friend_code_owners

MAX_CODES = 100


def _code(value):
    if not isinstance(value, str):
        return None
    normalized = re.sub(r"[‐‑‒–—−－]", "-", value.strip())
    if re.fullmatch("[0-9]{12}|[0-9]{4}-[0-9]{4}-[0-9]{4}", normalized):
        digits = normalized.replace("-", "")
        return f"{digits[:4]}-{digits[4:8]}-{digits[8:]}"
    return None


def roster_target(session, entry_id, scope, *, lock=False):
    if not isinstance(scope, dict):
        raise ValueError("Choose a team in a division.")
    require_league_scope(scope)
    statement = (
        select(TeamSeasonEntry)
        .join(Season, Season.season_id == TeamSeasonEntry.season_id)
        .join(Division, Division.division_id == TeamSeasonEntry.division_id)
        .where(
            TeamSeasonEntry.team_season_entry_id == entry_id,
            Season.league_code == str(scope.get("league") or "").strip().lower(),
            Season.season_code == str(scope.get("season") or "").strip().lower(),
            Division.season_id == Season.season_id,
            Division.division_code == str(scope.get("division") or "").strip().lower(),
        )
    )
    if lock:
        statement = statement.with_for_update(of=TeamSeasonEntry)
    team = session.scalar(statement)
    if team is None:
        raise LookupError("Team entry not found in the selected competition.")
    return team


def _memberships(session, team, player_ids):
    memberships = {}
    rows = session.execute(
        select(PlayerSeasonEntry, TeamSeasonEntry)
        .join(
            TeamSeasonEntry,
            PlayerSeasonEntry.team_season_entry_id == TeamSeasonEntry.team_season_entry_id,
        )
        .where(
            PlayerSeasonEntry.division_id == team.division_id,
            PlayerSeasonEntry.season_id == team.season_id,
            PlayerSeasonEntry.player_id.in_(player_ids),
        )
        .order_by(TeamSeasonEntry.team_season_entry_id)
    )
    for member, entry in rows:
        memberships.setdefault(member.player_id, []).append((member, entry))
    return memberships


def _classify(team, memberships):
    current = None
    conflicts = []
    for member, entry in memberships:
        if member.team_season_entry_id == team.team_season_entry_id:
            current = member
        elif member.roster_active is not False:
            conflicts.append(f"{entry.clan_tag} · {entry.display_name}")
    if current and current.roster_active is not False:
        return "registered", current
    if conflicts:
        return "Registered with " + ", ".join(conflicts), current
    return ("reinstate" if current else "add"), current


def preview_roster(session, team, text):
    if not isinstance(text, str) or len(text) > 5000:
        raise ValueError("Paste up to 100 friend codes.")
    tokens = re.findall(r"[^,;\s]+", text)
    if not 1 <= len(tokens) <= MAX_CODES:
        raise ValueError("Paste between 1 and 100 friend codes.")
    codes = [_code(token) for token in tokens]
    owners = friend_code_owners(session, {code for code in codes if code})
    names = dict(
        session.execute(
            select(Player.player_id, Player.canonical_name).where(
                Player.player_id.in_(set(owners.values()))
            )
        ).all()
    )
    memberships = _memberships(session, team, names)
    seen = set()
    preview = []
    for token, code in zip(tokens, codes, strict=True):
        player_id = owners.get(code)
        if not code:
            status = "invalid"
        elif not player_id:
            status = "unknown"
        elif player_id in seen:
            status = "duplicate"
        else:
            status, _ = _classify(team, memberships.get(player_id, []))
            seen.add(player_id)
        preview.append(
            {
                "input": token,
                "friend_code": code,
                "player_id": player_id,
                "name": names.get(player_id),
                "status": status,
            }
        )
    return preview


def change_roster(session, team, payload):
    """Lock players in stable order so sibling registrations serialize across teams."""
    members = payload.get("members")
    action = payload.get("action")
    if (
        action not in ("add", "remove")
        or not isinstance(members, list)
        or not 1 <= len(members) <= MAX_CODES
    ):
        raise ValueError("Choose between 1 and 100 players to add or remove.")
    choices = {}
    for member in members:
        if not isinstance(member, dict) or type(member.get("player_id")) is not int:
            raise ValueError("Select a valid player.")
        player_id = member["player_id"]
        code = _code(member.get("friend_code")) if "friend_code" in member else None
        if "friend_code" in member and not code:
            raise ValueError("Invalid friend code. Preview the roster again.")
        if player_id in choices:
            raise ValueError("Select each player only once.")
        choices[player_id] = code
    players = set(
        session.scalars(
            select(Player.player_id)
            .where(Player.player_id.in_(choices))
            .order_by(Player.player_id)
            .with_for_update()
        )
    )
    codes = [code for code in choices.values() if code]
    owners = friend_code_owners(session, codes)
    memberships = _memberships(session, team, players)
    changed, unchanged, rejected = [], [], []
    for player_id, code in choices.items():
        if player_id not in players or (code and owners.get(code) != player_id):
            rejected.append({"player_id": player_id, "reason": "Identity changed. Preview again."})
            continue
        status, current = _classify(team, memberships.get(player_id, []))
        if action == "remove":
            if not current or current.roster_active is False:
                unchanged.append(player_id)
                continue
            if current.first_seen_match_id is None and current.last_seen_match_id is None:
                session.delete(current)
            else:
                current.roster_active = False
        elif status == "registered":
            unchanged.append(player_id)
            continue
        elif status == "reinstate":
            current.roster_active = True
        elif status == "add":
            session.add(
                PlayerSeasonEntry(
                    player_id=player_id,
                    season_id=team.season_id,
                    division_id=team.division_id,
                    team_season_entry_id=team.team_season_entry_id,
                    roster_active=True,
                )
            )
        else:
            rejected.append({"player_id": player_id, "reason": status})
            continue
        changed.append(player_id)
    try:
        session.flush()
    except IntegrityError as error:
        raise ValueError("The roster changed. Reload the team and retry.") from error
    return {
        "changed": changed,
        "unchanged": unchanged,
        "rejected": rejected,
        "players": roster_players(session, team.team_season_entry_id, include_inactive=True),
    }


def register_player(session, payload):
    """Create a global identity only on an explicit administrator action."""
    if not isinstance(payload, dict):
        raise ValueError("A player is required.")
    require_league_scope(payload)
    name = payload.get("canonical_name")
    code = _code(payload.get("friend_code"))
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 100 or not code:
        raise ValueError(
            "Enter a canonical name (1–100 characters) and a twelve-digit friend code."
        )
    if session.scalar(select(Player.primary_friend_code).where(Player.primary_friend_code == code)):
        raise ValueError("This friend code is already assigned to a player.")
    player = Player(canonical_name=name.strip())
    session.add(player)
    session.flush()
    add_player_friend_code(session, player.player_id, {"friend_code": code})
    return {"id": player.player_id, "name": player.canonical_name, "friend_code": code}
