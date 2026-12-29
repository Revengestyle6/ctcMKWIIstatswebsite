import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { fetchJson } from "../api";
import { TablePaginationControls } from "../components/analytics/TablePagination";
import { BackToHomeLink } from "../components/BackToHomeLink";
import { LeagueHeaderControls } from "../components/LeagueHeaderControls";
import SeasonDivisionSelector from "../components/SeasonDivisionSelector";
import { useLeague } from "../context/LeagueContext";
import ScheduleWeekTable from "../features/schedule/ScheduleWeekTable";
import {
  type FixtureResult,
  type PublicSchedule,
  playoffSides,
  type ScheduleTeamLabels,
  type ScheduleWeek,
  schedulePath,
  scheduleRoundTitle,
  scheduleTeamLabel,
} from "../features/schedule/scheduleTypes";
import { appendPlayoffs } from "../features/standings/playoffProjection";
import { date, type EventView, nameOf } from "../features/tournament/model";
import { useSeasonDivision } from "../hooks/useSeasonDivision";
import type { StandingsResponse } from "./StandingsPage";

const weekDate = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
const entriesPerCard = 10;
const teamLabelOptions = ["names", "tags"] as const;

function roundTitle(week: ScheduleWeek, index: number, single: boolean) {
  if (week.title) return scheduleRoundTitle(week.title);
  return single ? `M${index + 1}` : `Week ${index + 1}`;
}

function DivisionSchedule({
  season,
  division,
  response,
  error,
  filter,
  round,
  teamLabels,
  paginate,
}: {
  season: string;
  division: string;
  response?: PublicSchedule;
  error?: string;
  filter: number | null;
  round: number | null;
  teamLabels: ScheduleTeamLabels;
  paginate: boolean;
}) {
  const [pages, setPages] = useState<Record<number, number>>({});
  if (error)
    return (
      <p role="alert" className="rounded bg-black/75 p-3 text-red-200">
        {error}
      </p>
    );
  if (!response)
    return (
      <p role="status" className="rounded bg-black/75 p-3 text-gray-200">
        Loading schedule…
      </p>
    );
  if (!response.schedule) {
    return (
      <p className="rounded bg-black/75 p-3 text-gray-200">
        A schedule hasn’t been published for this division.
      </p>
    );
  }
  const teams = new Map(response.teams.map((team) => [team.id, team]));
  const weeks = response.schedule.weeks;
  const single = response.schedule.format === "single_round_robin";
  return (
    <div className="space-y-3">
      {!response.complete ? (
        <p className="rounded bg-black/75 px-3 py-2 text-xs text-amber-200">
          Some matches are missing from the schedule.
        </p>
      ) : null}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,41rem),1fr))] items-start gap-3">
        {weeks.map((week, index) => {
          if (round !== null && round !== index) return null;
          const filtered =
            filter === null
              ? week
              : {
                  ...week,
                  fixtures: week.fixtures.filter((fixture) => fixture.teams.includes(filter)),
                  byes: week.byes.filter((bye) => bye.entry === filter),
                };
          if (filter !== null && !filtered.fixtures.length && !filtered.byes.length) return null;
          const label = roundTitle(week, index, single);
          const count = Math.max(
            1,
            Math.ceil((filtered.fixtures.length + filtered.byes.length) / entriesPerCard)
          );
          const currentPage = Math.min(pages[index] ?? 1, count);
          return Array.from({ length: paginate ? 1 : count }, (_, part) => {
            const page = paginate ? currentPage : part + 1;
            const start = (page - 1) * entriesPerCard;
            const end = start + entriesPerCard;
            const title = !paginate && count > 1 ? `${label} (${page}/${count})` : label;
            return (
              <section
                key={`${index}-${part}`}
                aria-label={title}
                className="min-w-0 rounded-lg border border-white/15 bg-black/75 [overflow-wrap:anywhere]"
              >
                <header className="flex flex-wrap items-baseline justify-between gap-x-3 border-b border-white/15 bg-white/5 px-3 py-1.5">
                  <h2 className="font-bold">{title}</h2>
                  {week.start_date ? (
                    <time dateTime={week.start_date} className="text-xs text-gray-300">
                      {weekDate.format(new Date(week.start_date))}
                    </time>
                  ) : null}
                </header>
                <ScheduleWeekTable
                  week={{
                    ...filtered,
                    fixtures: filtered.fixtures.slice(start, end),
                    byes: filtered.byes.slice(
                      Math.max(0, start - filtered.fixtures.length),
                      Math.max(0, end - filtered.fixtures.length)
                    ),
                  }}
                  teams={teams}
                  results={response.results}
                  season={season}
                  division={division}
                  teamLabels={teamLabels}
                />
                {paginate && count > 1 && (
                  <TablePaginationControls
                    compact
                    label={label}
                    total={filtered.fixtures.length + filtered.byes.length}
                    page={page}
                    pageCount={count}
                    firstIndex={start}
                    onPageChange={(next) =>
                      setPages((previous) => ({ ...previous, [index]: next }))
                    }
                  />
                )}
              </section>
            );
          });
        })}
        {filter !== null &&
        !weeks.some(
          (week, index) =>
            (round === null || index === round) &&
            (week.fixtures.some((fixture) => fixture.teams.includes(filter)) ||
              week.byes.some((bye) => bye.entry === filter))
        ) ? (
          <p className="rounded bg-black/75 p-3 text-sm text-gray-200">
            No matches are listed for this team.
          </p>
        ) : null}
      </div>
    </div>
  );
}

export default function DivisionSchedulePage() {
  const { league, tournament, leaguePath } = useLeague();
  const [params, setParams] = useSearchParams();
  const scope = useSeasonDivision({
    initialSeason: params.get("season") ?? "",
    initialDivision: params.get("division") ?? "",
  });
  const { season, division } = scope;
  const scopeKey = `${league}:${season}:${division}`;
  const [schedule, setSchedule] = useState<{
    key: string;
    data?: PublicSchedule;
    error?: string;
  }>();
  const [filter, setFilter] = useState<number | null>(null);
  const [round, setRound] = useState<number | null>(null);
  const [paginate, setPaginate] = useState(true);
  const [teamLabels, setTeamLabels] = useState<ScheduleTeamLabels>("tags");
  const current = schedule?.key === scopeKey ? schedule : undefined;
  const calendar = current?.data?.schedule;
  const hasConditionalMatches = calendar?.weeks.some((week) =>
    week.fixtures.some((match) => match.ifNecessary)
  );
  const teams = current?.data?.schedule ? current.data.teams.filter((t) => t.id > 0) : [];
  const standingsPath = leaguePath(`/standings?${new URLSearchParams({ season, division })}`);

  useEffect(() => {
    setSchedule(undefined);
    setFilter(null);
    setRound(null);
    if (!season || !division) return;

    let active = true;
    (tournament
      ? Promise.resolve(eventCalendar(tournament))
      : fetchJson<PublicSchedule>("/api/schedule", { league, season, division }).then(
          async (calendar) => {
            if (!calendar.schedule) return calendar;
            const data = await fetchJson<StandingsResponse>("/api/standings", {
              league,
              season,
              division,
            }).catch(() => null);
            if (!data?.playoffs?.series || !data.playoff_qualification) return calendar;
            return appendPlayoffs(calendar, data);
          }
        )
    )
      .then((data) => {
        if (active) setSchedule({ key: scopeKey, data });
      })
      .catch((caught) => {
        if (active) {
          setSchedule({
            key: scopeKey,
            error: caught instanceof Error ? caught.message : "Could not load the schedule.",
          });
        }
      });
    return () => {
      active = false;
    };
  }, [league, season, division, scopeKey, tournament]);

  function setScope(season: string, division: string) {
    const search = new URL(schedulePath(season, division), window.location.origin).searchParams;
    search.set("league", league);
    setParams(search);
  }

  return (
    <main className="relative min-h-screen px-4 py-6 text-white sm:px-6">
      <div className="mx-auto max-w-[86rem] space-y-3">
        <header className="rounded-xl border border-white/10 bg-black/75 p-4 backdrop-blur-sm sm:p-5">
          <div className="flex items-center justify-between gap-4">
            <BackToHomeLink backTo={standingsPath} className="-ml-2" />
            <LeagueHeaderControls />
          </div>
          <h1 className="mt-1 text-3xl font-black sm:text-4xl">
            {tournament ? "Tournament Schedule" : "Division Schedule"}
          </h1>
          {(tournament || hasConditionalMatches) && (
            <p className="mt-1 text-sm text-gray-300">
              {tournament && `All times in ${tournament.zone}`}
              {tournament && hasConditionalMatches && " · "}
              {hasConditionalMatches && "* If necessary"}
            </p>
          )}
          <div className="mt-3 flex flex-wrap items-end gap-x-4 gap-y-2.5">
            <SeasonDivisionSelector
              compact
              className="w-full sm:max-w-xs sm:flex-1"
              season={season}
              division={division}
              seasons={scope.seasons}
              divisions={scope.divisions}
              disabled={scope.loadingScope}
              onSeasonChange={(nextSeason) => {
                scope.setSeason(nextSeason);
                scope.setDivision("");
                setScope(nextSeason, "");
              }}
              onDivisionChange={(nextDivision) => {
                scope.setDivision(nextDivision);
                setScope(season, nextDivision);
              }}
            />
            <div className="grid w-full max-w-[19rem] grid-cols-2 gap-2 sm:w-[19rem]">
              <div className="min-w-0">
                <label
                  htmlFor="schedule-team-selector"
                  className="mb-1 block text-xs font-semibold"
                >
                  Team
                </label>
                <select
                  id="schedule-team-selector"
                  className="w-full min-w-0 rounded-md border border-gray-400 bg-white px-2 py-1.5 text-sm text-black focus:outline-none focus:ring-2 focus:ring-blue-500"
                  value={current ? (filter ?? "") : ""}
                  disabled={teams.length === 0 || scope.loadingScope}
                  onChange={(event) =>
                    setFilter(event.target.value ? Number(event.target.value) : null)
                  }
                >
                  <option value="">All teams</option>
                  {teams.map((team) => (
                    <option key={team.id} value={team.id}>
                      {scheduleTeamLabel(team, teamLabels)}
                    </option>
                  ))}
                </select>
              </div>
              <label className="min-w-0">
                <span className="mb-1 block text-xs font-semibold">Round</span>
                <select
                  className="w-full min-w-0 rounded-md border border-gray-400 bg-white px-2 py-1.5 text-sm text-black focus:outline-none focus:ring-2 focus:ring-blue-500"
                  value={round ?? ""}
                  disabled={!calendar?.weeks.length || scope.loadingScope}
                  onChange={(event) =>
                    setRound(event.target.value ? Number(event.target.value) : null)
                  }
                >
                  <option value="">All rounds</option>
                  {calendar?.weeks.map((week, index) => (
                    <option key={index} value={index}>
                      {roundTitle(week, index, calendar.format === "single_round_robin")}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <fieldset>
              <legend className="mb-1 text-xs font-semibold">Team labels</legend>
              <div className="inline-flex rounded-md border border-white/20 bg-black/40 p-0.5">
                {teamLabelOptions.map((option) => (
                  <label key={option} className="cursor-pointer">
                    <input
                      type="radio"
                      name="schedule-team-labels"
                      value={option}
                      checked={teamLabels === option}
                      onChange={() => setTeamLabels(option)}
                      className="peer sr-only"
                    />
                    <span className="block rounded px-3 py-1 text-sm font-semibold capitalize text-gray-300 hover:ring-1 hover:ring-white/25 peer-checked:bg-[var(--league-accent)] peer-checked:text-black peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--league-focus)]">
                      {option}
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            {current?.data?.schedule?.weeks.some(
              (week) => week.fixtures.length + week.byes.length > entriesPerCard
            ) && (
              <label className="inline-flex items-center gap-2 min-h-9 cursor-pointer text-sm font-semibold">
                <input
                  type="checkbox"
                  checked={paginate}
                  onChange={(event) => setPaginate(event.target.checked)}
                />
                Paginate long cards
              </label>
            )}
          </div>
        </header>
        {scope.scopeError ? (
          <p role="alert" className="rounded bg-black/75 p-3 text-red-200">
            {scope.scopeError}
          </p>
        ) : null}
        {season && division ? (
          <DivisionSchedule
            key={`${season}:${division}:${filter}:${round}`}
            season={season}
            division={division}
            response={current?.data}
            error={current?.error}
            filter={current ? filter : null}
            round={round}
            teamLabels={teamLabels}
            paginate={paginate}
          />
        ) : null}
      </div>
    </main>
  );
}

function eventCalendar(event: EventView): PublicSchedule {
  const results: Record<string, FixtureResult> = {};
  const entries = event.teams.map((t) => ({
    id: t.id,
    name: t.name,
    tag: t.tag,
    status: "active" as const,
    conference_id: null,
  }));
  const games = (key: string) => event.matches.filter((m) => m.key === key);
  function fixture(key: string, n: number, teams: [number, number], number = n) {
    const id = `${key}:${n}`;
    const g = games(key).find((m) => m.number === n);
    if (g)
      results[id] = {
        id: g.id,
        type: g.result_type ?? "played",
        scores: g.scores,
        adjusted: false,
      };
    return {
      id,
      number,
      teams,
      sides_known: true,
      evidence: "generated" as const,
      time: date(event, key, n),
    };
  }
  const weeks: ScheduleWeek[] = [];
  if (event.fixtures.length)
    weeks.push({
      title: "Group stage",
      start_date: null,
      byes: [],
      fixtures: event.fixtures
        .map((f) => fixture(f.key, 1, [f.home, f.away], f.meeting))
        .sort(
          (a, b) =>
            Date.parse(event.calendar[a.id.split(":")[0]]?.start ?? "") -
            Date.parse(event.calendar[b.id.split(":")[0]]?.start ?? "")
        ),
    });
  const seeds = new Map(event.seeds.map((entry, index) => [entry, index + 1]));
  for (const [id, round] of Object.entries(event.rounds)) {
    const fixtures = event.series
      .filter((s) => s.round === id)
      .flatMap((s) => {
        const ids = s.teams.map((team) => {
          if (team) return team;
          const placeholder = -entries.length - 1;
          entries.push({
            id: placeholder,
            name: "TBD",
            tag: "TBD",
            status: "active",
            conference_id: null,
          });
          return placeholder;
        }) as [number, number];
        const played = s.wins[0] + s.wins[1];
        const winsNeeded = Math.floor(round.best_of / 2) + 1;
        const guaranteed = played + winsNeeded - Math.max(...s.wins);
        return Array.from({ length: played + s.remaining }, (_, n) => ({
          ...fixture(s.key, n + 1, ids),
          ...playoffSides(ids, seeds, round.best_of, n + 1),
          series: nameOf(event, s.key),
          ifNecessary: n + 1 > guaranteed,
        }));
      });
    weeks.push({ title: round.name, start_date: null, fixtures, byes: [] });
  }
  return {
    league: event.host,
    division: "event",
    season: "event",
    division_name: event.name,
    season_name: event.name,
    schedule: { format: "paired", origin: "generated", seed: null, weeks },
    complete: true,
    teams: entries,
    results,
  };
}
