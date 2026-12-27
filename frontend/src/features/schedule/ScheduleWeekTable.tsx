import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useLeague } from "../../context/LeagueContext";
import { matchHistoryPath } from "../match-history/matchHistoryLinks";
import {
  type Fixture,
  type FixtureResult,
  type ScheduleTeam,
  type ScheduleTeamLabels,
  type ScheduleWeek,
  scheduleTeamLabel,
} from "./scheduleTypes";

function TeamName({
  team,
  id,
  labels,
}: {
  team?: ScheduleTeam;
  id: number;
  labels: ScheduleTeamLabels;
}) {
  return (
    <span>
      {(team && scheduleTeamLabel(team, labels)) || `Entry #${id}`}
      {team?.status === "dropped" ? (
        <span className="ml-1 text-xs text-amber-200">Dropped</span>
      ) : null}
    </span>
  );
}

export default function ScheduleWeekTable({
  week,
  teams,
  results,
  season,
  division,
  fixtureAction,
  teamLabels = "names",
}: {
  week: ScheduleWeek;
  teams: Map<number, ScheduleTeam>;
  results: Record<string, FixtureResult>;
  season: string;
  division: string;
  fixtureAction?: (fixture: Fixture) => ReactNode;
  teamLabels?: ScheduleTeamLabels;
}) {
  const { leaguePath } = useLeague();
  return (
    <>
      {week.fixtures.length ? (
        <table className="w-full table-fixed border-collapse text-left text-xs sm:text-sm">
          <thead className="text-gray-400">
            <tr>
              <th scope="col" className="w-11 px-2 py-1 font-medium sm:w-14">
                Match
              </th>
              <th scope="col" className="px-2 py-1 font-medium">
                Home
              </th>
              <th scope="col" className="px-2 py-1 font-medium">
                Away
              </th>
              <th scope="col" className="w-28 px-2 py-1 text-right font-medium sm:w-32">
                Result
              </th>
              {fixtureAction ? (
                <th scope="col" className="w-24 px-2 py-1">
                  Edit
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {week.fixtures.map((fixture) => {
              const [first, second] = fixture.teams;
              const result = results[fixture.id];
              return (
                <tr key={fixture.id} className="border-t border-white/10 align-top">
                  <th scope="row" className="px-2 py-1.5 font-semibold tabular-nums">
                    {fixture.series && <small className="block">{fixture.series}</small>}
                    {fixture.links ? "" : `M${fixture.number}`}
                    {fixture.time && <div className="text-xs text-gray-400">{fixture.time}</div>}
                  </th>
                  {fixture.sides_known ? (
                    <>
                      <td className="break-words px-2 py-1.5">
                        <TeamName team={teams.get(first)} id={first} labels={teamLabels} />
                      </td>
                      <td className="break-words px-2 py-1.5">
                        <TeamName team={teams.get(second)} id={second} labels={teamLabels} />
                      </td>
                    </>
                  ) : (
                    <td colSpan={2} className="break-words px-2 py-1.5">
                      <TeamName team={teams.get(first)} id={first} labels={teamLabels} />
                      <span className="mx-1.5 text-gray-400">vs</span>
                      <TeamName team={teams.get(second)} id={second} labels={teamLabels} />
                      <span className="ml-2 inline-block text-[0.7rem] text-gray-400">
                        {result ? "Host unrecorded" : "Host TBD"}
                      </span>
                    </td>
                  )}
                  <td className="px-2 py-1.5 text-right tabular-nums">
                    {fixture.links?.length ? (
                      fixture.links.map((game) => (
                        <Link
                          key={game.id}
                          to={leaguePath(
                            matchHistoryPath({
                              season,
                              division,
                              matchId: game.id,
                              matchSet: "playoffs",
                            })
                          )}
                        >
                          {game.label}
                        </Link>
                      ))
                    ) : result ? (
                      <span className="inline-flex items-baseline gap-1 whitespace-nowrap">
                        {result.adjusted || result.type !== "played" ? (
                          <span className="text-[0.7rem] leading-none text-gray-400">
                            {result.adjusted
                              ? "Adjusted"
                              : result.type === "free_win"
                                ? "Free win"
                                : "Mutual tie"}
                          </span>
                        ) : null}
                        <Link
                          to={leaguePath(
                            matchHistoryPath({ season, division, matchId: result.id })
                          )}
                          className="font-semibold league-accent-text hover:underline"
                        >
                          {result.scores[first]}–{result.scores[second]}
                        </Link>
                      </span>
                    ) : (
                      <span className="text-gray-400">—</span>
                    )}
                  </td>
                  {fixtureAction ? (
                    <td className="px-2 py-1.5 text-right">{fixtureAction(fixture)}</td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : week.byes.length === 0 ? (
        <p className="px-2 py-2 text-sm text-gray-400">No matches are listed for this round.</p>
      ) : null}
      {week.byes.map((bye) => (
        <p key={bye.entry} className="border-t border-white/10 px-2 py-1.5 text-xs text-gray-300">
          Bye · <TeamName team={teams.get(bye.entry)} id={bye.entry} labels={teamLabels} />
        </p>
      ))}
    </>
  );
}
