import {
  box,
  button,
  type Config,
  type Edit,
  heading,
  label,
  matchLabels,
  panel,
  type Rule,
  type Series,
  sourceLabel,
  team,
  type View,
} from "./types";
export default function Draw({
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
  function place(game: Series, index: number, source: string) {
    const previous = game.sources[index];
    const slots = { ...config.slots };
    for (const other of view.series.filter((g) => g.round === game.round)) {
      slots[other.key] = other.sources.map((s) =>
        s === source ? previous : s === previous ? source : s
      );
    }
    edit({ slots });
  }
  return (
    <div className="grid min-w-0 gap-3">
      {view.byes.length > 0 && (
        <p className="text-sm text-emerald-200">Direct advances · Seeds {view.byes.join(", ")}</p>
      )}
      <div className="grid min-w-0 items-start gap-3 xl:grid-cols-2">
        {Object.entries(config.rounds).map(([id, rule]) => {
          const rows = view.series.filter((g) => g.round === id);
          const first = rows[0];
          function setting(patch: Partial<Rule>) {
            edit({ rounds: { ...config.rounds, [id]: { ...rule, ...patch } } });
          }
          return (
            <section key={id} className={panel}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className={heading}>
                  {rule.name} · {rows.length} series
                </h4>
                {first.can_reseed && (
                  <label className="flex items-center gap-2 text-sm font-bold">
                    <input
                      type="checkbox"
                      checked={rule.reseed}
                      onChange={(e) => setting({ reseed: e.target.checked })}
                    />
                    Reseed {rule.name}
                  </label>
                )}
              </div>
              <div className="grid grid-cols-[1fr_6rem] gap-2">
                <label className={label}>
                  Round name
                  <input
                    className={box}
                    value={rule.name}
                    onChange={(e) => setting({ name: e.target.value })}
                  />
                </label>
                <label className={label}>
                  Best of
                  <input
                    className={box}
                    type="number"
                    min={1}
                    max={99}
                    step={2}
                    value={rule.best_of}
                    onChange={(e) => setting({ best_of: Number(e.target.value) })}
                  />
                </label>
              </div>
              {rule.reseed && (
                <p className="text-sm text-blue-100">
                  Reseed after all incoming results · highest vs lowest original seed, then inward.
                </p>
              )}
              {rows.map((game, i) => (
                <div
                  key={game.key}
                  className="grid gap-2 rounded border border-white/10 bg-white/[0.03] p-3"
                >
                  <div className="flex items-center justify-between gap-2 text-xs text-gray-300">
                    <b>
                      {labels.get(game.key)} {view.ids[game.key] ? `· #${view.ids[game.key]}` : ""}
                    </b>
                    <span>
                      First to {Math.floor(rule.best_of / 2) + 1} · {game.wins.join("–")}
                    </span>
                  </div>
                  {game.sources.map((source, index) => (
                    <div
                      key={source}
                      className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-3"
                    >
                      <span className="truncate font-bold" title={team(view, game.teams[index])}>
                        {game.teams[index]
                          ? team(view, game.teams[index])
                          : rule.reseed
                            ? index === 0
                              ? `Seed ${i + 1}`
                              : i === 0
                                ? "Lowest remaining seed"
                                : "Other qualifier"
                            : sourceLabel(source, labels)}
                      </span>
                      {rule.reseed ? (
                        <span className="text-sm text-gray-400">
                          {game.seeds[index] ? `Seed ${game.seeds[index]}` : "Round pool"}
                        </span>
                      ) : (
                        <select
                          className={box}
                          disabled={locked}
                          aria-label={
                            labels.get(game.key) + (index === 0 ? " home source" : " away source")
                          }
                          value={source}
                          onChange={(e) => place(game, index, e.target.value)}
                        >
                          {game.pool.map((slot) => (
                            <option key={slot} value={slot}>
                              {sourceLabel(slot, labels)}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  ))}
                  {game.winner && (
                    <b className="text-sm text-emerald-200">Winner · {team(view, game.winner)}</b>
                  )}
                </div>
              ))}
              {first.locked && (
                <span className="text-sm text-amber-200">Custom paths lock this round.</span>
              )}
            </section>
          );
        })}
      </div>
      {!locked && (
        <div>
          <button type="button" className={button} onClick={() => edit({ slots: {} })}>
            Restore mirrored slots
          </button>
        </div>
      )}
      {view.champion && <b>Champion · {team(view, view.champion)}</b>}
      {view.third && <b>Third place · {team(view, view.third)}</b>}
    </div>
  );
}
