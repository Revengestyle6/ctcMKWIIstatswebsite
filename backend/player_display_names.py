from models import Match, PlayerAlias, Season
from sqlalchemy import func, select


def league_alias_filter(league_code, *, session=None):
    """Keep unscoped catalog names, and rank observed aliases only in their league."""
    observations = select(Match.match_id)
    if session is not None and "analytics_matches" in session.info:
        observations = observations.where(Match.match_id.in_(session.info["analytics_matches"]))
    else:
        observations = observations.join(Season).where(Season.league_code == league_code)
    return PlayerAlias.last_seen_match_id.is_(None) | PlayerAlias.last_seen_match_id.in_(
        observations
    )


def _ranked_alias_values(session, player_ids, alias_type, rank_by, league_code):
    if not player_ids:
        return {}

    rows = session.execute(
        select(
            PlayerAlias.player_id,
            PlayerAlias.alias_value,
            func.count(PlayerAlias.player_alias_id).label("uses"),
            func.max(PlayerAlias.last_seen_match_id).label("last_seen"),
            func.max(PlayerAlias.player_alias_id).label("alias_id"),
        )
        .where(
            league_alias_filter(league_code, session=session),
            PlayerAlias.player_id.in_(player_ids),
            PlayerAlias.alias_type == alias_type,
            PlayerAlias.alias_value.is_not(None),
            func.trim(PlayerAlias.alias_value) != "",
        )
        .group_by(PlayerAlias.player_id, PlayerAlias.alias_value)
    ).all()

    ranked = {}
    for row in rows:
        last_seen = row.last_seen or 0
        uses = row.uses or 0
        alias_id = row.alias_id or 0
        key = (last_seen, uses, alias_id) if rank_by == "recent" else (uses, last_seen, alias_id)
        current = ranked.get(row.player_id)
        if current is None or key > current[0]:
            ranked[row.player_id] = (key, row.alias_value)

    return {player_id: value for player_id, (_, value) in ranked.items()}


def _display_names_for_players(session, player_ids, canonical_names, *, league_code):
    player_ids = list(dict.fromkeys(player_ids))
    if not player_ids:
        return {}
    player_ids_without_names = [pid for pid in player_ids if not canonical_names.get(pid)]
    recent_lounge_names = _ranked_alias_values(
        session, player_ids_without_names, "lounge_name", "recent", league_code
    )
    common_table_names = _ranked_alias_values(
        session, player_ids_without_names, "table_name", "common", league_code
    )
    common_mii_names = _ranked_alias_values(
        session, player_ids_without_names, "mii_name", "common", league_code
    )

    return {
        player_id: (
            canonical_names.get(player_id)
            or recent_lounge_names.get(player_id)
            or common_table_names.get(player_id)
            or common_mii_names.get(player_id)
            or ""
        )
        for player_id in player_ids
    }
