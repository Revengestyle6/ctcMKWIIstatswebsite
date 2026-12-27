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
  scheduleRoundLabel,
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
  const publicCard = !fixtureAction;
  return (
    <>
      {week.fixtures.length ? (
        <div className="overflow-x-auto">
          <table
            className={`w-full table-fixed border-collapse text-left text-xs sm:text-sm ${publicCard ? "min-w-[40rem]" : "min-w-[30rem]"}`}
          >
            <thead className="text-gray-400">
              <tr>
                <th
                  scope="col"
                  className={`px-2 py-1 font-medium ${publicCard ? "w-[max(30%,13.5rem)]" : "w-36 sm:w-40"}`}
                >
                  Match
                </th>
                <th
                  scope="col"
                  className={`px-2 py-1 font-medium ${publicCard ? "text-center pr-5" : ""}`}
                >
                  Home
                </th>
                <th
                  scope="col"
                  className={`px-2 py-1 font-medium ${publicCard ? "text-center pl-5" : ""}`}
                >
                  Away
                </th>
                <th
                  scope="col"
                  className={`px-2 py-1 text-right font-medium ${publicCard ? "w-[max(30%,13.5rem)]" : "w-28 sm:w-32"}`}
                >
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
                    <th
                      scope="row"
                      className={`px-2 py-1.5 font-semibold tabular-nums whitespace-nowrap ${publicCard ? "" : "pr-5"}`}
                    >
                      {fixture.series && (
                        <span className="mr-2">{scheduleRoundLabel(fixture.series)}</span>
                      )}
                      {`M${fixture.number}`}
                      {fixture.ifNecessary && <span title="If necessary">*</span>}
                      {fixture.time && (
                        <span className="ml-2 text-xs text-gray-400">{fixture.time}</span>
                      )}
                    </th>
                    {fixture.sides_known ? (
                      <>
                        <td
                          className={`[overflow-wrap:anywhere] px-2 py-1.5 ${publicCard ? "text-center pr-5" : ""}`}
                        >
                          <TeamName team={teams.get(first)} id={first} labels={teamLabels} />
                        </td>
                        <td
                          className={`[overflow-wrap:anywhere] px-2 py-1.5 ${publicCard ? "text-center pl-5" : ""}`}
                        >
                          <TeamName team={teams.get(second)} id={second} labels={teamLabels} />
                        </td>
                      </>
                    ) : (
                      <td
                        colSpan={2}
                        className={`[overflow-wrap:anywhere] px-2 py-1.5 ${publicCard ? "text-center" : ""}`}
                      >
                        <TeamName team={teams.get(first)} id={first} labels={teamLabels} />
                        <span className="mx-1.5 text-gray-400">vs</span>
                        <TeamName team={teams.get(second)} id={second} labels={teamLabels} />
                        <span className="ml-2 inline-block text-[0.7rem] text-gray-400">
                          {result ? "Host unrecorded" : "Host TBD"}
                        </span>
                      </td>
                    )}
                    <td className="[overflow-wrap:anywhere] px-2 py-1.5 text-right tabular-nums">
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
                        <span className="inline-flex max-w-full flex-wrap items-baseline justify-end gap-1">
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
        </div>
      ) : week.byes.length === 0 ? (
        <p className="px-2 py-2 text-sm text-gray-400">No matches are listed for this round.</p>
      ) : null}
      {week.byes.map((bye) => (
        <p
          key={bye.entry}
          className="border-t border-white/10 px-2 py-1.5 text-xs text-gray-300 [overflow-wrap:anywhere]"
        >
          Bye · <TeamName team={teams.get(bye.entry)} id={bye.entry} labels={teamLabels} />
        </p>
      ))}
    </>
  );
}
