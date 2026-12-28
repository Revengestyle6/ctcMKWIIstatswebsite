import { useState } from "react";
import {
  box,
  button,
  heading,
  label,
  panel,
  primary,
  type Run,
  type Simulation,
  type Standing,
  team,
  type View,
} from "./types";
export default function Table({
  view,
  scenario,
  setScenario,
  run,
}: {
  view: View;
  scenario: Simulation;
  setScenario: (data: Simulation) => void;
  run: Run;
}) {
  const [key, setKey] = useState(view.config.fixtures[0]?.key ?? view.series[0]?.key);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const order = scenario.order ?? view.table.map((r) => r.team_season_entry_id);
  const rows = order
    .map((id) => view.table.find((row) => row.team_season_entry_id === id))
    .filter((row): row is Standing => !!row);
  const confirmed = view.confirmed;
  const trial = view.simulation;
  const fixtures = [
    ...view.config.fixtures.map((g) => ({
      key: g.key,
      label: `${team(view, g.home)} vs ${team(view, g.away)} · M${g.meeting}`,
    })),
    ...view.series.map((s) => ({
      key: s.key,
      label: `${s.key} · ${s.teams.map((id) => team(view, id)).join(" vs ")}`,
    })),
  ];
  function rehearse() {
    const scores = { ...scenario.scores };
    if (text.trim()) {
      const raw = text.trim().split(/[,;]+/);
      if (raw.some((game) => !/^\s*-?\d+\s*:\s*-?\d+\s*$/.test(game))) {
        setError("Enter scores like 300:280, 285:246.");
        return;
      }
      scores[key] = raw.map((game) => game.split(":").map(Number));
    }
    setError("");
    setScenario({ ...scenario, scores });
  }
  return (
    <div className="grid min-w-0 gap-3">
      <section className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className={heading}>
            {trial
              ? "Rehearsal standings"
              : view.group_complete
                ? "Final standings"
                : "Provisional standings"}
          </h4>
          <span className="text-sm text-gray-300">
            {confirmed
              ? `Confirmed seeds · standings revision ${view.standings_revision}`
              : "Seeds pending review"}
          </span>
        </div>
        {view.table.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap text-right text-sm tabular-nums">
              <thead>
                <tr className="text-xs uppercase text-gray-300">
                  {[
                    "Rank",
                    "Entry",
                    "P",
                    "W",
                    "D",
                    "L",
                    "Bonus",
                    "H2H",
                    "Diff",
                    "Pts",
                    "Seed order",
                  ].map((t) => (
                    <th key={t} className="px-2 py-2 text-right">
                      {t}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => (
                  <tr key={row.team_season_entry_id} className="border-t border-white/10">
                    <td className="px-2 py-2">
                      {row.rank}
                      {row.shared ? " =" : ""}
                    </td>
                    <td className="px-2 text-left">{row.name}</td>
                    <td>{row.played}</td>
                    <td>{row.wins}</td>
                    <td>{row.ties}</td>
                    <td>{row.losses}</td>
                    <td>{row.bonus_points}</td>
                    <td>{row.tiebreak?.points ?? "–"}</td>
                    <td>{row.point_differential}</td>
                    <td className="font-bold text-emerald-200">{row.standings_points}</td>
                    <td>
                      {row.shared && rows[i - 1]?.rank === row.rank && !confirmed ? (
                        <button
                          type="button"
                          className={button}
                          onClick={() => {
                            const next = [...order];
                            [next[i - 1], next[i]] = [next[i], next[i - 1]];
                            setScenario({ ...scenario, order: next });
                          }}
                        >
                          Move up
                        </button>
                      ) : (confirmed?.entries.indexOf(row.team_season_entry_id) ?? -1) >= 0 ? (
                        (confirmed?.entries.indexOf(row.team_season_entry_id) ?? -1) + 1
                      ) : (
                        "–"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {view.group_complete && view.config.mode === "both" && !confirmed && (
          <>
            <label className={label}>
              Seeding notes (required to break a tie)
              <textarea
                className={`${box} h-16 py-2`}
                value={scenario.reason}
                onChange={(e) => setScenario({ ...scenario, reason: e.target.value })}
              />
            </label>
            <button
              type="button"
              className={primary}
              disabled={trial || !view.published_revision}
              onClick={() => void run("confirm")}
            >
              Confirm seeds in reviewed order
            </button>
          </>
        )}
        {confirmed && (
          <p className="text-sm">
            Seeds · {confirmed.entries.map((id) => team(view, id)).join(" · ")} {confirmed.reason}
          </p>
        )}
      </section>
      <section className={panel}>
        <h4 className="text-xs font-bold uppercase tracking-wider text-amber-200">
          Score rehearsal
        </h4>
        <p className="text-sm text-gray-300">
          Try a result or correction. Scores stay in this session and never create matches.
        </p>
        {view.config.mode === "both" && (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={scenario.trial_seeds}
              onChange={(e) => setScenario({ ...scenario, trial_seeds: e.target.checked })}
            />
            Try the bracket using registration order as seeds
          </label>
        )}
        <div className="grid min-w-0 items-end gap-2 md:grid-cols-3">
          <label className={label}>
            Pairing
            <select
              className={box}
              value={key}
              onChange={(e) => {
                setKey(e.target.value);
                setText("");
              }}
            >
              {fixtures.map((x) => (
                <option key={x.key} value={x.key}>
                  {x.label}
                </option>
              ))}
            </select>
          </label>
          <label className={label}>
            Scores in slot order
            <input
              className={box}
              placeholder="300:275, 310:280"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          <button
            type="button"
            className={button}
            disabled={!key || !text.trim()}
            onClick={() => {
              rehearse();
            }}
          >
            Stage scores
          </button>
        </div>
        {error && <p className="text-red-200">{error}</p>}
        <div className="flex flex-wrap gap-2">
          {Object.entries(scenario.scores).map(([id, values]) => (
            <button
              type="button"
              key={id}
              className={button}
              onClick={() => {
                const scores = { ...scenario.scores };
                delete scores[id];
                setScenario({ ...scenario, scores });
              }}
            >
              {id} · {values.map((v) => v.join(":")).join(", ")} ×
            </button>
          ))}
        </div>
        <button type="button" className={button} onClick={() => void run("simulate")}>
          Project standings and bracket
        </button>
        {trial && (
          <p className="text-amber-200">
            Changed slots · {view.affected?.join(", ") || "None"}
            {view.blocked?.length
              ? ` · Review recorded results first: ${view.blocked.join(", ")}`
              : ""}
          </p>
        )}
      </section>
    </div>
  );
}
