"""Preview or save drafts reconstructed from accepted regular-season results."""

import argparse

from admin_auth import record_audit
from database import get_session_factory
from division_schedule import preview_schedule, save_schedule
from models import Division, DivisionSchedule, Match, Season
from sqlalchemy import select


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--league", choices=("ctc", "gsc"))
    parser.add_argument(
        "--save", action="store_true", help="Save missing drafts for administrator review."
    )
    args = parser.parse_args()
    sessions = get_session_factory()
    divisions = (
        select(Season.league_code, Season.season_code, Division.division_code)
        .join(Division)
        .outerjoin(DivisionSchedule, DivisionSchedule.division_id == Division.division_id)
        .where(
            DivisionSchedule.division_id.is_(None),
            select(Match.match_id)
            .where(Match.division_id == Division.division_id, Match.match_type == "regular")
            .exists(),
        )
        .order_by(Season.league_code, Season.season_number, Division.division_code)
    )
    if args.league:
        divisions = divisions.where(Season.league_code == args.league)
    with sessions() as session:
        scopes = session.execute(divisions).all()

    failures = 0
    for league, season, division in scopes:
        scope = {"league": league, "season": season, "division": division}
        label = f"{league.upper()} {season.upper()} {division.upper()}"
        try:
            with sessions.begin() as session:
                preview = preview_schedule(session, scope, "reconstruct")
                draft = preview["schedule"]
                count = sum(len(week["fixtures"]) for week in draft["weeks"])
                if args.save:
                    _, division_id, audit = save_schedule(session, scope, draft, 0, publish=False)
                    record_audit(
                        session,
                        None,
                        "schedule.backfilled",
                        target_type="division",
                        target_id=division_id,
                        details=audit,
                    )
            status = "Draft saved" if args.save else "Draft available"
            print(
                f"{label}: {status}, {count} fixtures ({'complete' if preview['complete'] else 'partial'})"
            )
        except ValueError as error:
            failures += 1
            print(f"{label}: {error}")
    print(f"{len(scopes) - failures} eligible divisions, {failures} require review.")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
