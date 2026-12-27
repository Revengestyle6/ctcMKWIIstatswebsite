import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { fetchJson, postJson } from "../../api";
import SeasonDivisionSelector from "../../components/SeasonDivisionSelector";
import { useLeague } from "../../context/LeagueContext";
import { useSeasonDivision } from "../../hooks/useSeasonDivision";
import AddHistoricalFixture from "./AddHistoricalFixture";
import ScheduleWeekTable from "./ScheduleWeekTable";
import {
  type AdminSchedule,
  type Fixture,
  type ScheduleDetails,
  type ScheduleDocument,
  schedulePath,
} from "./scheduleTypes";

const buttonClass =
  "rounded border border-white/20 bg-white/5 px-2.5 py-1.5 text-sm font-semibold hover:bg-white/10 disabled:opacity-40";
const smallControlClass =
  "max-w-full rounded border border-white/20 bg-zinc-900 px-1.5 py-1 text-xs text-white disabled:opacity-40";

type Action = "generate" | "reconstruct" | "save" | "publish";

function isPreview(action: Action): action is "generate" | "reconstruct" {
  return action === "generate" || action === "reconstruct";
}

function weekLabel(document: ScheduleDocument, index: number) {
  return document.format === "single_round_robin" ? `M${index + 1}` : `Week ${index + 1}`;
}

function ScheduleDraft({
  season,
  division,
  onDirtyChange,
}: {
  season: string;
  division: string;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const { league } = useLeague();
  const [state, setState] = useState<AdminSchedule | null>(null);
  const [draft, setDraft] = useState<ScheduleDocument | null>(null);
  const [pending, setPending] = useState<Action | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const dirty = state !== null && draft !== state.schedule;

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    let active = true;
    fetchJson<AdminSchedule>("/api/admin/schedule", { league, season, division, _refresh: refresh })
      .then((data) => {
        if (active) {
          setState(data);
          setDraft(data.schedule);
        }
      })
      .catch((caught) => {
        if (active)
          setError(caught instanceof Error ? caught.message : "Could not load the schedule.");
      });
    return () => {
      active = false;
    };
  }, [league, season, division, refresh]);

  function reload() {
    setError("");
    setNotice("");
    setState(null);
    setDraft(null);
    setRefresh((value) => value + 1);
  }

  if (!state) {
    return error ? (
      <div className="flex items-center gap-3 text-sm">
        <p role="alert" className="text-red-200">
          {error}
        </p>
        <button type="button" className={buttonClass} onClick={reload}>
          Retry
        </button>
      </div>
    ) : (
      <p role="status" className="text-sm text-gray-300">
        Loading schedule…
      </p>
    );
  }

  const data = state;
  const teamMap = new Map(data.teams.map((team) => [team.id, team]));
  const lockedWeeks = new Set(
    draft?.weeks.flatMap((week, index) =>
      week.fixtures.some((fixture) => data.results[fixture.id]) ? [index] : []
    )
  );

  async function submit(action: Action) {
    if (pending) return;
    setPending(action);
    setError("");
    setNotice("");
    try {
      const body = { league, season, division, revision: data.revision, draft, action };
      if (isPreview(action)) {
        const response = await postJson<ScheduleDetails>("/api/admin/schedule", body);
        setDraft(response.schedule);
        setState(
          (current) =>
            current && {
              ...current,
              complete: response.complete,
              results: response.results,
              teams: response.teams,
            }
        );
        setNotice(
          action === "generate" ? "Draft drawn." : "Draft reconstructed from accepted results."
        );
      } else {
        const response = await postJson<AdminSchedule>("/api/admin/schedule", body);
        setState(response);
        setDraft(response.schedule);
        setNotice(action === "publish" ? "Schedule published." : "Draft saved.");
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update the schedule.");
    } finally {
      setPending(null);
    }
  }

  function replaceWeek(
    index: number,
    update: (week: ScheduleDocument["weeks"][number]) => ScheduleDocument["weeks"][number]
  ) {
    setDraft(
      (current) =>
        current && {
          ...current,
          weeks: current.weeks.map((week, position) => (position === index ? update(week) : week)),
        }
    );
    setNotice("");
  }

  function reverseSides(index: number, fixture: Fixture) {
    replaceWeek(index, (week) => ({
      ...week,
      fixtures: week.fixtures.map((item) => {
        if (!item.teams.every((team) => fixture.teams.includes(team))) return item;
        const [first, second] = fixture.teams;
        const order: [number, number] = fixture.sides_known ? [second, first] : [first, second];
        return {
          ...item,
          sides_known: true,
          teams: item.id === fixture.id ? order : [order[1], order[0]],
        };
      }),
    }));
  }

  function swapWeeks(left: number, right: number) {
    setDraft(
      (current) =>
        current && {
          ...current,
          weeks: current.weeks.map((week, index) => {
            if (index !== left && index !== right) return week;
            const source = index === left ? right : left;
            const change = (index - source) * 2;
            const moving = current.weeks[source];
            return {
              ...moving,
              start_date: week.start_date,
              fixtures: moving.fixtures.map((item) => ({ ...item, number: item.number + change })),
              byes: moving.byes.map((bye) => ({
                ...bye,
                numbers: bye.numbers.map((number) => number + change),
              })),
            };
          }),
        }
    );
    setNotice("");
  }

  function swapLegs(weekIndex: number, fixture: Fixture) {
    replaceWeek(weekIndex, (week) => ({
      ...week,
      fixtures: week.fixtures
        .map((item) =>
          item.teams.every((team) => fixture.teams.includes(team))
            ? { ...item, number: item.number % 2 ? item.number + 1 : item.number - 1 }
            : item
        )
        .sort((a, b) => a.number - b.number),
    }));
  }

  return (
    <div className="space-y-3" aria-busy={Boolean(pending)}>
      <div className="flex flex-wrap items-center gap-2">
        {data.has_results ? (
          !draft ? (
            <button
              type="button"
              className={buttonClass}
              disabled={Boolean(pending)}
              onClick={() => void submit("reconstruct")}
            >
              Reconstruct from results
            </button>
          ) : null
        ) : (
          <button
            type="button"
            className={buttonClass}
            disabled={Boolean(pending)}
            onClick={() => void submit("generate")}
          >
            {draft ? "Reroll draw" : "Generate schedule"}
          </button>
        )}
        <button
          type="button"
          className={buttonClass}
          disabled={!dirty || Boolean(pending)}
          onClick={() => void submit("save")}
        >
          Save draft
        </button>
        <button
          type="button"
          className={`${buttonClass} league-accent-text`}
          disabled={
            !draft || (!dirty && data.published && !data.unpublished_changes) || Boolean(pending)
          }
          onClick={() => void submit("publish")}
        >
          {data.published ? "Publish changes" : "Publish"}
        </button>
        {data.published ? (
          <Link
            className="px-1 text-sm league-accent-text hover:underline"
            to={`${schedulePath(season, division)}&league=${encodeURIComponent(league)}`}
          >
            View public schedule
          </Link>
        ) : null}
        <span role="status" className="text-xs text-gray-300">
          {pending
            ? "Updating schedule…"
            : notice ||
              (dirty
                ? "Unsaved changes"
                : data.published
                  ? data.unpublished_changes
                    ? "Unpublished draft changes"
                    : "Published"
                  : draft
                    ? "Draft"
                    : "")}
        </span>
      </div>
      {error ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <p className="text-red-200" role="alert">
            {error}
          </p>
          {!dirty || error.includes("Reload") ? (
            <button
              type="button"
              className={buttonClass}
              onClick={() => {
                if (!dirty || window.confirm("Discard unsaved changes and reload the schedule?"))
                  reload();
              }}
            >
              Reload schedule
            </button>
          ) : null}
        </div>
      ) : null}
      {!draft ? (
        <p className="text-sm text-gray-300">{data.teams.length} registered teams</p>
      ) : (
        <>
          {!data.complete && draft.origin === "historical" ? (
            <p className="text-sm text-amber-200">
              The schedule is incomplete for some past matches.
            </p>
          ) : null}
          <div className="grid items-start gap-2 xl:grid-cols-2">
            {draft.weeks.map((week, index) => {
              const label = weekLabel(draft, index);
              const swapTargets =
                draft.format === "single_round_robin" || lockedWeeks.has(index)
                  ? []
                  : draft.weeks.flatMap((_, target) => {
                      if (target === index || lockedWeeks.has(target)) return [];
                      if (draft.format === "conferences" && target % 2 !== index % 2) return [];
                      return [target];
                    });
              return (
                <section key={label} aria-label={label} className="rounded border border-white/15">
                  <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-white/15 bg-white/5 px-2 py-1.5">
                    <h3 className="text-sm font-bold">{label}</h3>
                    {draft.format !== "single_round_robin" ? (
                      <label className="flex flex-wrap items-center gap-1 text-xs text-gray-300">
                        Suggested week starting
                        <input
                          type="date"
                          aria-label={`${label} suggested start`}
                          className={`${smallControlClass} [color-scheme:dark]`}
                          value={week.start_date ?? ""}
                          disabled={Boolean(pending)}
                          onChange={(event) => {
                            const date = event.target.value || null;
                            replaceWeek(index, (current) => ({ ...current, start_date: date }));
                          }}
                        />
                      </label>
                    ) : null}
                    {swapTargets.length ? (
                      <select
                        aria-label={`Swap ${label.toLowerCase()} matches`}
                        className={smallControlClass}
                        disabled={Boolean(pending)}
                        value=""
                        onChange={(event) => swapWeeks(index, Number(event.target.value))}
                      >
                        <option value="" disabled>
                          Swap week…
                        </option>
                        {swapTargets.map((target) => (
                          <option key={target} value={target}>
                            {weekLabel(draft, target)}
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </header>
                  <ScheduleWeekTable
                    week={week}
                    teams={teamMap}
                    results={data.results}
                    season={season}
                    division={division}
                    fixtureAction={(fixture) => {
                      const legs = week.fixtures.filter((item) =>
                        item.teams.every((team) => fixture.teams.includes(team))
                      );
                      const canSwap =
                        legs.length === 2 && legs.every((item) => !data.results[item.id]);
                      const matchup = fixture.teams
                        .map((id) => teamMap.get(id)?.name ?? id)
                        .join(" vs ");
                      return (
                        <select
                          aria-label={`Edit M${fixture.number} ${matchup}`}
                          className={smallControlClass}
                          value=""
                          disabled={Boolean(pending)}
                          onChange={(event) => {
                            if (event.target.value === "home") reverseSides(index, fixture);
                            else if (event.target.value === "legs") swapLegs(index, fixture);
                          }}
                        >
                          <option value="" disabled>
                            Actions…
                          </option>
                          <option value="home">
                            {fixture.sides_known ? "Swap home/away" : "Set first team home"}
                          </option>
                          {canSwap ? <option value="legs">Swap match numbers</option> : null}
                        </select>
                      );
                    }}
                  />
                  {draft.origin === "historical" && !data.complete && !pending ? (
                    <AddHistoricalFixture
                      draft={draft}
                      index={index}
                      teams={data.teams}
                      onAdd={(fixtures) =>
                        replaceWeek(index, (current) => ({
                          ...current,
                          fixtures: [...current.fixtures, ...fixtures].sort(
                            (a, b) => a.number - b.number
                          ),
                        }))
                      }
                    />
                  ) : null}
                </section>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

export default function ScheduleManager() {
  const { league, tournament } = useLeague();
  const scope = useSeasonDivision({ leagueOnly: true });
  const [dirty, setDirty] = useState(false);

  function canChangeScope() {
    return !dirty || window.confirm("Discard unsaved changes to this schedule?");
  }

  return (
    <div className="space-y-3">
      <div className="max-w-md">
        {tournament && (
          <p className="mb-3 text-sm">
            Editing {league.toUpperCase()} league schedules. Edit tournament schedules in Tournament
            Setup.
          </p>
        )}
        <SeasonDivisionSelector
          leagueOnly
          compact
          season={scope.season}
          division={scope.division}
          seasons={scope.seasons}
          divisions={scope.divisions}
          disabled={scope.loadingScope}
          onSeasonChange={(season) => {
            if (!canChangeScope()) return;
            scope.setSeason(season);
            scope.setDivision("");
          }}
          onDivisionChange={(division) => {
            if (canChangeScope()) scope.setDivision(division);
          }}
        />
      </div>
      {scope.scopeError ? (
        <p role="alert" className="text-sm text-red-200">
          {scope.scopeError}
        </p>
      ) : null}
      {scope.season && scope.division ? (
        <ScheduleDraft
          key={`${league}:${scope.season}:${scope.division}`}
          season={scope.season}
          division={scope.division}
          onDirtyChange={setDirty}
        />
      ) : null}
    </div>
  );
}
