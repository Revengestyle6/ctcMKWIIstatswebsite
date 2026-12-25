import {
  box,
  button,
  type Config,
  type Edit,
  heading,
  label,
  panel,
  pointNames,
  type Run,
  type View,
} from "./types";
export default function Settings({
  view,
  config,
  edit,
  run,
}: {
  view: View;
  config: Config;
  edit: Edit;
  run: Run;
}) {
  const groups = config.mode !== "playoffs";
  const knockout = config.mode !== "groups";
  function regenerate() {
    if (
      (config.fixtures.length || Object.keys(config.times).length) &&
      !window.confirm("Replace the pairing order, round settings and dates in this preview?")
    )
      return;
    void run("preview", {
      mode: config.mode,
      qualifiers: config.qualifiers,
      meetings: config.meetings,
      points: config.points,
      criteria: config.criteria,
      placement: knockout && config.placement,
    });
  }
  return (
    <div className="grid min-w-0 items-start gap-3 lg:grid-cols-2">
      <section className={panel}>
        <h4 className={heading}>Stages</h4>
        <label className={label}>
          Stage sequence
          <select
            className={box}
            value={config.mode}
            onChange={(e) => edit({ mode: e.target.value as Config["mode"] })}
          >
            <option value="both">Round robin → Elimination</option>
            <option value="groups">Round robin only</option>
            <option value="playoffs">Elimination only</option>
          </select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          {groups && (
            <label className={label}>
              Meetings per pair
              <select
                className={box}
                value={config.meetings}
                onChange={(e) => edit({ meetings: Number(e.target.value) })}
              >
                <option value={1}>Once</option>
                <option value={2}>Twice</option>
              </select>
            </label>
          )}
          {groups && knockout && (
            <label className={label}>
              Qualifiers
              <input
                className={box}
                type="number"
                min={2}
                max={view.teams.length}
                value={config.qualifiers}
                onChange={(e) => edit({ qualifiers: Number(e.target.value) })}
              />
            </label>
          )}
        </div>
        {knockout && (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={config.placement}
              onChange={(e) => edit({ placement: e.target.checked })}
            />
            Third-place series
          </label>
        )}
        {!groups && (
          <p className="text-sm text-gray-300">
            Seeded in registration order. Adjust the starting order in the field editor.
          </p>
        )}
        <button type="button" className={button} onClick={regenerate}>
          Generate draw
        </button>
        <p className="text-xs text-gray-400">
          Generate to apply stage or field changes. This replaces the calendar and slot overrides in
          the preview.
        </p>
      </section>
      {config.mode !== "playoffs" && (
        <section className={panel}>
          <h4 className={heading}>Standings points</h4>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {Object.entries(config.points).map(([key, value]) => (
              <label className={label} key={key}>
                {pointNames[key]}
                <input
                  className={box}
                  type="number"
                  min={0}
                  value={value}
                  onChange={(e) =>
                    edit({ points: { ...config.points, [key]: Number(e.target.value) } })
                  }
                />
              </label>
            ))}
          </div>
          <h4 className={heading}>After standings points</h4>
          {config.criteria.map((key, i) => (
            <div key={key} className="flex items-center justify-between gap-2 text-sm">
              <span>
                {i + 1}. {pointNames[key]}
              </span>
              <button
                type="button"
                disabled={!i}
                className={button}
                aria-label={`Move up ${pointNames[key]}`}
                onClick={() => {
                  const order = [...config.criteria];
                  [order[i - 1], order[i]] = [order[i], order[i - 1]];
                  edit({ criteria: order });
                }}
              >
                Move up
              </button>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
