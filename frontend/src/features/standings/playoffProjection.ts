import type { PlayoffSeries, StandingsResponse } from "../../pages/StandingsPage";
import { playoffSides, type ScheduleDetails, type ScheduleWeek } from "../schedule/scheduleTypes";
export function appendPlayoffs(calendar: ScheduleDetails, data: StandingsResponse) {
  return projectPlayoffs(calendar, data, "matches");
}

function projectPlayoffs(
  calendar: ScheduleDetails,
  data: StandingsResponse,
  display: "matches" | "series"
): ScheduleDetails {
  const count = data.playoff_qualification?.team_count;
  const bracket = data.playoffs.series;
  if (!count && !bracket.length) return calendar;
  const done =
    calendar.complete &&
    calendar.schedule.weeks.some((w) => w.fixtures.length > 0) &&
    calendar.schedule.weeks.every((w) => w.fixtures.every((g) => calendar.results[g.id]));
  const teams = calendar.teams.slice();
  const results = calendar.results;
  const weeks: ScheduleWeek[] = [];
  const seeds = new Map(
    data.playoff_qualification.seeds.map((team) => [team.team_season_entry_id, team.seed])
  );
  const slots =
    data.playoff_qualification.semifinals ??
    (count === 4
      ? [
          [1, 4],
          [2, 3],
        ]
      : count === 3
        ? [[2, 3]]
        : []);
  const stages = [
    ...(slots.length || bracket.some((b) => b.stage === "semifinals") ? ["semifinals"] : []),
    "finals",
  ];
  for (const stage of stages) {
    const series = bracket
      .filter((s) => s.stage === stage)
      .sort((a, b) => a.playoff_series_id - b.playoff_series_id);
    const fixtures = Array.from(
      { length: Math.max(series.length, stage === "finals" ? 1 : slots.length) },
      (_, i) => {
        const game = series[i];
        const entries = [0, 1].map((side) => {
          const participant = game?.participants[side];
          if (participant && (done || game.matches.length > 0))
            return participant.team_season_entry_id;
          const seed =
            stage === "semifinals" ? slots[i]?.[side] : count === 3 && side === 0 ? 1 : undefined;
          const seeded =
            seed && done
              ? data.playoff_qualification.seeds.find((s) => s.seed === seed)
              : undefined;
          if (seeded) return seeded.team_season_entry_id;
          const winner =
            done && stage === "finals"
              ? bracket.filter((b) => b.stage === "semifinals")[count === 3 ? 0 : side]
                  ?.winner_team_season_entry_id
              : null;
          if (winner) return winner;
          const id = -teams.length - 1;
          teams.push({ id, name: "TBD", tag: "TBD", conference_id: null, status: "active" });
          return id;
        }) as [number, number];
        const id = `series-${stage}${i}`;
        const seriesLabel = game?.label ?? (stage === "finals" ? "Final" : `SF ${i + 1}`);
        const base = {
          teams: entries,
          sides_known: false,
          evidence: "generated" as const,
          series: seriesLabel,
        };
        if (display === "series") return [{ ...base, id, number: i + 1 }];

        // League series acquire their best-of setting with the first match submission.
        const bestOf = game?.best_of || 3;
        const matches = game?.matches ?? [];
        const played = matches.length;
        const winsNeeded = Math.floor(bestOf / 2) + 1;
        const guaranteed =
          played + winsNeeded - Math.max(0, ...(game?.participants.map((t) => t.wins) ?? []));
        const length = game?.status === "complete" ? played : bestOf;
        return Array.from({ length }, (_, index) => {
          const number = index + 1;
          const match = matches.find((m) => m.series_match_number === number);
          const sides = playoffSides(entries, seeds, bestOf, number);
          const scores = sides.teams.map(
            (entry) => match?.teams.find((t) => t.team_season_entry_id === entry)?.score
          );
          return {
            ...base,
            ...sides,
            id: `${id}:${number}`,
            number,
            ifNecessary: number > guaranteed,
            links: match
              ? [
                  {
                    id: match.match_id,
                    label: scores.every((score) => score != null) ? scores.join("–") : match.label,
                  },
                ]
              : undefined,
          };
        });
      }
    ).flat();
    weeks.push({
      title: stage === "finals" ? "Finals" : "Semifinals",
      fixtures,
      start_date: null,
      byes: [],
    });
  }
  return {
    ...calendar,
    teams,
    results,
    schedule: { ...calendar.schedule, weeks: [...calendar.schedule.weeks, ...weeks] },
  };
}

export function leagueDraw(data: StandingsResponse, calendar?: ScheduleDetails) {
  if (!data.playoff_qualification?.team_count) return data.playoffs.series;
  const source = calendar ?? {
    teams: data.standings.map((row) => ({
      id: row.team_season_entry_id,
      tag: row.tag,
      name: row.name,
      conference_id: null,
      status: row.status,
    })),
    complete: false,
    results: {},
    schedule: { weeks: [], format: "paired" as const, origin: "generated" as const, seed: null },
    league: data.league,
    season: data.season,
    division: data.division,
    division_name: data.division,
    season_name: data.season,
  };
  const draw = projectPlayoffs(source, data, "series");
  const byId = new Map(draw.teams.map((t) => [t.id, t]));
  const slots = draw.schedule.weeks.slice(source.schedule.weeks.length);
  return slots.flatMap((w) =>
    w.fixtures.map((fixture, i): PlayoffSeries => {
      const stage = w.title === "Finals" ? "finals" : "semifinals";
      const recorded = data.playoffs.series
        .filter((s) => s.stage === stage)
        .sort((a, b) => a.playoff_series_id - b.playoff_series_id)[i];
      if (recorded) return recorded;
      return {
        playoff_series_id: -1 - i - (stage === "finals" ? 100 : 0),
        stage,
        label: fixture.series ?? stage,
        best_of: 0,
        status: "in_progress",
        winner_team_id: null,
        winner_team_season_entry_id: null,
        participants: fixture.teams.map((id) => {
          const entry = byId.get(id);
          return {
            team_season_entry_id: id,
            team_id: data.standings.find((t) => t.team_season_entry_id === id)?.team_id ?? id,
            name: entry?.name ?? "TBD",
            tag: entry?.tag ?? "",
            wins: 0,
          };
        }),
        matches: [],
      };
    })
  );
}
