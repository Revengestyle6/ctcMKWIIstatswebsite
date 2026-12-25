"""Capture complete public league responses on a PostgreSQL restore for later comparison."""

import argparse
import json
import sys
from pathlib import Path
from time import perf_counter

from sqlalchemy import event
from sqlalchemy.engine import Engine

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import app
from competition_setup import SUPPORTED_LEAGUES


def capture(league, season, division, output):
    output.mkdir(mode=0o700, parents=True, exist_ok=False)
    metrics = {}
    plans = {}

    @event.listens_for(Engine, "begin")
    def read_only(connection):
        connection.exec_driver_sql("SET TRANSACTION READ ONLY")

    @event.listens_for(Engine, "before_cursor_execute")
    def explain(_connection, cursor, sql, parameters, _context, _many):
        if sql.lstrip().upper().startswith("SELECT"):
            with cursor.connection.cursor() as planner:
                planner.execute("EXPLAIN (FORMAT JSON) " + sql, parameters)
                plans.setdefault(key, []).append(planner.fetchone()[0][0]["Plan"])

    client = app.test_client()

    def record(path, filters, *, label=None):
        nonlocal key
        key = path.replace("/", "-") + "-" + (label or ("division" if filters else "default"))
        start = perf_counter()
        response = client.get("/api/" + path, query_string={"league": league, **filters})
        elapsed = (perf_counter() - start) * 1000
        if response.status_code != 200:
            raise RuntimeError(f"{key} returned {response.status_code}: {response.get_json()}")
        data = response.get_json()
        (output / f"{key}.json").write_text(json.dumps(data, sort_keys=True))
        metrics[key] = {"ms_with_explain": round(elapsed, 2), "queries": len(plans.get(key, []))}
        if isinstance(data, list):
            metrics[key]["count"] = len(data)
        return data

    key = ""
    selected = {"season": season, "division": division}
    record("seasons", {})
    record("player-directory", {"all_scopes": "1"}, label="all")
    for filters in ({}, selected):
        for path in ("divisions", "players", "teams", "tracks", "standings", "playoff-series"):
            record(path, filters)
        matches = record("matches", filters)
        if not matches:
            raise RuntimeError("Select a populated division with regular matches.")
        detail = record(f"matches/{matches[0]['match_id']}", filters)
        for kind, identifier, views in (
            ("teams", detail["teams"][0]["team_id"], ("overview", "roster", "tracks")),
            (
                "players",
                detail["teams"][0]["players"][0]["player_id"],
                ("overview", "performance", "tracks"),
            ),
        ):
            for view in views:
                record(f"{kind}/{identifier}/{view}", filters)
        record("track-analytics", filters)
    record("schedule", selected)
    (output / "scope.json").write_text(json.dumps({"league": league, **selected}, sort_keys=True))
    (output / "metrics.json").write_text(json.dumps(metrics, indent=2))
    (output / "plans.json").write_text(json.dumps(plans, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("league", choices=sorted(SUPPORTED_LEAGUES))
    parser.add_argument("season")
    parser.add_argument("division")
    parser.add_argument("output", type=Path)
    capture(**vars(parser.parse_args()))
