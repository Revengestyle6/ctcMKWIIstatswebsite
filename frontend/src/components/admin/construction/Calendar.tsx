import { useState } from "react";
import {
  box,
  button,
  type Config,
  type Edit,
  type Game,
  heading,
  label,
  matchLabels,
  panel,
  type Slot,
  sourceLabel,
  team,
  type View,
} from "./types";

const pageSize = 10;

function FixtureTimes({
  view,
  pair,
  slot,
  best,
  update,
}: {
  view: View;
  pair: string;
  slot: Slot;
  best: number;
  update: (s: Slot) => void;
}) {
  const stamp = view.calendar[pair]?.start;
  const local = stamp ? new Date(stamp) : null;
  return (
    <div className="grid min-w-0 content-start gap-1">
      <div className="flex flex-wrap gap-1">
        <input
          aria-label={`${pair} start`}
          className={`${box} [color-scheme:dark] flex-1 basis-44`}
          type="datetime-local"
          value={slot.start ?? ""}
          onChange={(e) => update({ ...slot, start: e.target.value })}
        />
        <details className="min-w-0 open:w-full">
          <summary className="cursor-pointer px-2 py-2 text-sm text-blue-200">
            Window{best > 1 ? " / games" : ""}
          </summary>
          <div className="grid gap-2 py-1">
            <label className={label}>
              End
              <input
                type="datetime-local"
                className={`${box} [color-scheme:dark]`}
                value={slot.end ?? ""}
                onChange={(e) => update({ ...slot, end: e.target.value })}
              />
            </label>
            {best > 1 &&
              Array.from({ length: best }, (_, i) => String(i + 1)).map((n) => (
                <label key={n} className={label}>
                  M{n} start
                  <input
                    className={`${box} [color-scheme:dark]`}
                    type="datetime-local"
                    value={slot.games?.[n] ?? ""}
                    onChange={(e) =>
                      update({ ...slot, games: { ...slot.games, [n]: e.target.value } })
                    }
                  />
                </label>
              ))}
          </div>
        </details>
      </div>
      {local && (
        <time className="text-xs text-gray-300" dateTime={stamp}>
          Your time ·{" "}
          {local.toLocaleString(undefined, {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          })}
        </time>
      )}
    </div>
  );
}

export default function Calendar({
  view,
  config,
  edit,
  locked,
}: {
  view: View;
  config: Config;
  edit: Edit;
  locked: boolean;
}) {
  const labels = matchLabels(view.series, config.rounds);
  const [wave, setWave] = useState("all");
  const [stamp, setStamp] = useState("");
  const [end, setEnd] = useState("");
  const [home, setHome] = useState(view.teams[0].id);
  const [away, setAway] = useState(view.teams[1].id);
  const [meeting, setMeeting] = useState(1);
  const [filter, setFilter] = useState("");
  const [selected, select] = useState<string[]>([]);
  const [index, setIndex] = useState(1);
  const [until, setUntil] = useState("");
  const games = config.fixtures;
  const rows = [
    ...games.map((g) => ({ key: g.key, group: `G${g.wave}`, game: g, series: null })),
    ...view.series.map((g) => ({ key: g.key, group: g.round, game: null, series: g })),
  ];
  const [query, setQuery] = useState("");
  const [teamId, setTeamId] = useState("");
  const [timing, setTiming] = useState("all");
  const [page, setPage] = useState(0);
  const teams = new Map(view.teams.map((t) => [t.id, t]));
  const search = query.trim().toLowerCase();
  const filtered = rows.filter(({ key, group, game, series }) => {
    if (wave !== "all" && group !== wave) return false;
    const date = config.times[key]?.start?.slice(0, 10);
    if (timing === "scheduled" && !date) return false;
    if (timing === "tbd" && date) return false;
    if ((filter || until) && (!date || (filter && date < filter) || (until && date > until)))
      return false;
    const participants = game ? [game.home, game.away] : series.teams;
    if (teamId && !participants.some((id) => id === Number(teamId))) return false;
    if (!search) return true;
    if (/^#\d+$/.test(search)) return view.ids[key] === Number(search.replace("#", ""));
    const names = participants.map((id, i) => {
      const entry = id ? teams.get(id) : undefined;
      if (entry) return `${entry.tag} ${entry.name}`;
      return series && !config.rounds[group].reseed
        ? sourceLabel(series.sources[i], labels)
        : "Pending reseed";
    });
    const match = game ? `M${game.meeting}` : labels.get(key);
    const text = [key, match, ...names].join(" ").toLowerCase();
    return search.split(/\s+/).every((word) => text.includes(word));
  });
  const lastPage = Math.max(0, Math.ceil(filtered.length / pageSize) - 1);
  const current = Math.min(page, lastPage);
  const start = current * pageSize;
  const visible = filtered.slice(start, start + pageSize);
  const hiddenSelected = selected.filter((key) => !visible.some((row) => row.key === key)).length;
  function clearFilters() {
    setQuery("");
    setTeamId("");
    setTiming("all");
    setWave("all");
    setFilter("");
    setUntil("");
    setPage(0);
  }
  function bulk(keys: string[]) {
    const times = { ...config.times };
    for (const k of keys)
      if (!view.occupied.includes(k)) times[k] = { ...times[k], start: stamp, end };
    edit({ times });
  }
  function move(game: Game, position: number) {
    const fixtures = games.filter((f) => f.key !== game.key);
    fixtures.splice(position - 1, 0, game);
    edit({ fixtures });
  }
  function remove(g: Game) {
    const times = { ...config.times };
    delete times[g.key];
    select(selected.filter((k) => k !== g.key));
    edit({ fixtures: games.filter((f) => f.key !== g.key), times });
  }
  const windowGames = games.filter((g) => {
    const date = config.times[g.key]?.start?.slice(0, 10);
    return date && (!filter || date >= filter) && (!until || date <= until);
  });
  return (
    <div className="grid min-w-0 gap-3">
      <section className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className={heading}>Calendar · {view.time_zone}</h4>
          <span className="text-sm text-gray-300">Local dates and times · blank for TBD</span>
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <label className={label}>
            Start
            <input
              className={`${box} [color-scheme:dark]`}
              type="datetime-local"
              value={stamp}
              onChange={(e) => setStamp(e.target.value)}
            />
          </label>
          <label className={label}>
            End (optional)
            <input
              className={`${box} [color-scheme:dark]`}
              type="datetime-local"
              value={end}
              onChange={(e) => setEnd(e.target.value)}
            />
          </label>
          <div className="flex items-end gap-2">
            <button
              type="button"
              className={button}
              disabled={!selected.length && (wave === "all" || !filtered.length)}
              onClick={() => {
                bulk(selected.length ? selected : filtered.map((g) => g.key));
                select([]);
              }}
            >
              Apply to{" "}
              {selected.length
                ? `${selected.length} selected`
                : wave === "all"
                  ? "round"
                  : `${filtered.length} matching`}
            </button>
            <button type="button" className={button} onClick={() => select([])}>
              Clear selection
            </button>
          </div>
        </div>
      </section>
      {config.mode !== "playoffs" && (
        <section className={panel}>
          <div className="flex flex-wrap items-end gap-2">
            <label className={label}>
              From date
              <input
                className={`${box} [color-scheme:dark]`}
                type="date"
                value={filter}
                onChange={(e) => {
                  if (e.target.value && timing === "tbd") setTiming("all");
                  setFilter(e.target.value);
                  setPage(0);
                }}
              />
            </label>
            <label className={label}>
              Through date
              <input
                className={`${box} [color-scheme:dark]`}
                type="date"
                value={until}
                onChange={(e) => {
                  if (e.target.value && timing === "tbd") setTiming("all");
                  setUntil(e.target.value);
                  setPage(0);
                }}
              />
            </label>
            <button
              type="button"
              className={button}
              onClick={() => {
                setFilter("");
                setUntil("");
              }}
            >
              All dates
            </button>
            <span className="py-2 text-sm">{windowGames.length} matches with dates</span>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            {view.teams.map((t) => (
              <span key={t.id} className="rounded bg-white/5 px-2 py-1">
                {t.tag} · {windowGames.filter((g) => [g.home, g.away].includes(t.id)).length}
              </span>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            {view.days.map((day) => (
              <button
                type="button"
                key={day.date}
                className={button}
                onClick={() => {
                  setFilter(day.date);
                  setUntil(day.date);
                }}
              >
                {day.date} · {day.count}
              </button>
            ))}
          </div>
          {!locked && (
            <details open={Boolean(view.missing.length)}>
              <summary className="cursor-pointer font-bold text-blue-200">
                Manual pairings · {view.missing.length} missing
              </summary>
              <div className="mt-3 flex flex-wrap items-end gap-2">
                {(
                  [
                    ["Host", home, setHome],
                    ["Away", away, setAway],
                  ] as const
                ).map(([name, id, set]) => (
                  <label key={name} className={label}>
                    {name}
                    <select
                      className={box}
                      value={id}
                      onChange={(e) => set(Number(e.target.value))}
                    >
                      {view.teams.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.tag}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
                <label className={label}>
                  Meeting
                  <select
                    className={box}
                    value={meeting}
                    onChange={(e) => setMeeting(Number(e.target.value))}
                  >
                    <option value={1}>M1</option>
                    {config.meetings === 2 && <option value={2}>M2</option>}
                  </select>
                </label>
                <label className={label}>
                  Insert at
                  <input
                    className={`${box} max-w-24`}
                    type="number"
                    min={1}
                    max={games.length + 1}
                    value={index}
                    onChange={(e) => setIndex(Number(e.target.value))}
                  />
                </label>
                <button
                  type="button"
                  className={button}
                  disabled={
                    home === away ||
                    games.some(
                      (g) =>
                        g.meeting === meeting &&
                        [g.home, g.away].includes(home) &&
                        [g.home, g.away].includes(away)
                    )
                  }
                  onClick={() => {
                    const fixtures = [...games];
                    const missing = view.missing.find(
                      (x) =>
                        x.meeting === meeting &&
                        [x.home, x.away].includes(home) &&
                        [x.home, x.away].includes(away)
                    );
                    fixtures.splice(index - 1, 0, {
                      home,
                      away,
                      meeting,
                      key: `G${Math.min(home, away)}-${Math.max(home, away)}-${meeting}`,
                      wave: missing?.wave ?? 1,
                    });
                    edit({ fixtures });
                    setIndex(index + 1);
                  }}
                >
                  Insert meeting
                </button>
                <button
                  type="button"
                  className={button}
                  onClick={() => {
                    if (window.confirm("Clear group pairings and their dates in this preview?")) {
                      edit({
                        fixtures: [],
                        times: Object.fromEntries(
                          Object.entries(config.times).filter(([k]) => !k.startsWith("G"))
                        ),
                      });
                      select([]);
                      setIndex(1);
                    }
                  }}
                >
                  Start empty
                </button>
              </div>
              <div className="mt-2 flex flex-wrap gap-2 text-sm">
                {view.missing.map((g) => (
                  <button
                    type="button"
                    key={`${g.home}-${g.away}-${g.meeting}`}
                    className={button}
                    onClick={() => {
                      setHome(g.home);
                      setAway(g.away);
                      setMeeting(g.meeting);
                    }}
                  >
                    {team(view, g.home)} vs {team(view, g.away)} M{g.meeting}
                  </button>
                ))}
              </div>
            </details>
          )}
        </section>
      )}
      <section className={panel}>
        <div className="sticky top-0 z-10 grid gap-2 rounded-md border border-white/15 bg-zinc-950 p-3">
          <div className="grid items-end gap-2 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_1fr_auto]">
            <label className={label}>
              Find a match
              <input
                type="search"
                className={box}
                placeholder="Team names, tags, round or #ID"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(0);
                }}
              />
            </label>
            <label className={label}>
              Team
              <select
                className={box}
                value={teamId}
                onChange={(e) => {
                  setTeamId(e.target.value);
                  setPage(0);
                }}
              >
                <option value="">All teams</option>
                {view.teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.tag} · {t.name}
                  </option>
                ))}
              </select>
            </label>
            <label className={label}>
              Round
              <select
                className={box}
                value={wave}
                onChange={(e) => {
                  setWave(e.target.value);
                  setPage(0);
                }}
              >
                <option value="all">All rounds</option>
                {Array.from(new Set(rows.map((r) => r.group))).map((k) => (
                  <option key={k} value={k}>
                    {config.rounds[k]?.name ?? `Group pass ${k.slice(1)}`}
                  </option>
                ))}
              </select>
            </label>
            <label className={label}>
              Start time
              <select
                className={box}
                value={timing}
                onChange={(e) => {
                  setTiming(e.target.value);
                  if (e.target.value === "tbd") {
                    setFilter("");
                    setUntil("");
                  }
                  setPage(0);
                }}
              >
                <option value="all">Any time</option>
                <option value="tbd">Unscheduled</option>
                <option value="scheduled">Scheduled</option>
              </select>
            </label>
            <button type="button" className={button} onClick={clearFilters}>
              Reset filters
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span role="status" className="mr-auto text-gray-200">
              {filtered.length ? `${start + 1}–${start + visible.length}` : "0"} of{" "}
              {filtered.length} matches
              {filtered.length !== rows.length && ` (${rows.length} total)`}
              {hiddenSelected > 0 && ` · ${hiddenSelected} selected out of view`}
            </span>
            {lastPage > 0 && (
              <>
                <button
                  type="button"
                  className={button}
                  disabled={!current}
                  onClick={() => setPage(current - 1)}
                >
                  Previous
                </button>
                <span>
                  Page {current + 1} of {lastPage + 1}
                </span>
                <button
                  type="button"
                  className={button}
                  disabled={current === lastPage}
                  onClick={() => setPage(current + 1)}
                >
                  Next
                </button>
              </>
            )}
          </div>
        </div>
        {visible.map(({ key, game, series }) => {
          const position = game ? games.indexOf(game) + 1 : 0;
          const rule = series ? config.rounds[series.round] : null;
          return (
            <div
              key={key}
              className="grid min-w-0 items-center gap-2 border-b border-white/10 pb-2 last:border-0 lg:grid-cols-2"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  aria-label={`Select ${key}`}
                  checked={selected.includes(key)}
                  onChange={(e) =>
                    select(
                      e.target.checked ? [...selected, key] : selected.filter((k) => k !== key)
                    )
                  }
                />
                {game && (
                  <>
                    {!locked && (
                      <select
                        aria-label={`Position ${key}`}
                        className={`${box} !w-16`}
                        value={position}
                        onChange={(e) => move(game, Number(e.target.value))}
                      >
                        {games.map((g, i) => (
                          <option key={g.key} value={i + 1}>
                            {i + 1}
                          </option>
                        ))}
                      </select>
                    )}
                    <div className="flex flex-1 items-center justify-center gap-2">
                      <b>{team(view, game.home)}</b>
                      <button
                        type="button"
                        className="rounded border border-white/15 px-2 py-1"
                        disabled={locked}
                        aria-label={`Swap host ${key}`}
                        onClick={() =>
                          edit({
                            fixtures: games.map((f) =>
                              f === game ? { ...f, home: f.away, away: f.home } : f
                            ),
                          })
                        }
                      >
                        ⇄
                      </button>
                      <b>{team(view, game.away)}</b>
                      <span className="text-gray-300">M{game.meeting}</span>
                    </div>
                    {!locked && (
                      <button
                        type="button"
                        className="text-red-300"
                        onClick={() => remove(game)}
                      >
                        Remove
                      </button>
                    )}
                  </>
                )}
                {series && (
                  <b>
                    {labels.get(key)} ·{" "}
                    {series.teams
                      .map((id, i) =>
                        id
                          ? team(view, id)
                          : rule?.reseed
                            ? "Pending reseed"
                            : sourceLabel(series.sources[i], labels)
                      )
                      .join(" vs ")}
                  </b>
                )}
                {view.ids[key] && <span className="text-xs text-gray-400">#{view.ids[key]}</span>}
              </div>
              <FixtureTimes
                key={key}
                view={view}
                pair={key}
                slot={config.times[key] ?? {}}
                best={rule?.best_of ?? 1}
                update={(row) => edit({ times: { ...config.times, [key]: row } })}
              />
            </div>
          );
        })}
        {!filtered.length && <p className="text-sm text-gray-400">No matches in this selection.</p>}
      </section>
    </div>
  );
}
