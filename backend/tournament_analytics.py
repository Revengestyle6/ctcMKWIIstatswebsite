"""Bind the normal analytics readers to one verified, published draw for a request."""

from contextlib import contextmanager, nullcontext
from contextvars import ContextVar

from models import PlayerSeasonEntry, Race, RacePlayerResult
from sqlalchemy import literal, select

_session = ContextVar("tournament_analytics_session", default=None)


def analytics_session(factory):
    session = _session.get()
    return nullcontext(session) if session is not None else factory()


@contextmanager
def tournament_analytics(session, event, stage, games):
    if session.info.get("verified_tournament_id") != event.tournament_id:
        raise ValueError("Select a published tournament.")
    session.info["analytics_event"] = event
    session.info["analytics_round"] = stage
    session.info["analytics_matches"] = tuple(
        game["id"] for game in games if game.get("result_type", "played") == "played"
    )
    token = _session.set(session)
    try:
        yield
    finally:
        _session.reset(token)
        for key in ("analytics_event", "analytics_round", "analytics_matches"):
            session.info.pop(key)


def scope_labels(session):
    """Keep the dashboard row keys while identifying the actual competition and round."""
    from models import Division, Season

    if event := session.info.get("analytics_event"):
        return (
            literal(event.name).label("season_code"),
            literal(session.info["analytics_round"]).label("division_code"),
        )
    return Season.season_code, Division.division_code


def participation(session):
    from competition_scope import league_participation_filter

    if "analytics_matches" not in session.info:
        return league_participation_filter()
    return PlayerSeasonEntry.player_id.in_(
        select(RacePlayerResult.player_id)
        .join(Race, Race.race_id == RacePlayerResult.race_id)
        .where(Race.match_id.in_(session.info["analytics_matches"]))
    )
