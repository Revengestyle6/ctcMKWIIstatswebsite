import { useEffect, useState } from "react";
import { fetchJson, postJson } from "../../../api";
import Draw from "./Bracket";
import Calendar from "./Calendar";
import Settings from "./Format";
import Table from "./Standings";
import {
  box,
  button,
  type Config,
  heading,
  label,
  panel,
  primary,
  type Simulation,
  type Tab,
  tabs,
  team,
  type View,
} from "./types";

function formatWindow(value?: View["config"]["times"][string]) {
  return [
    value?.start || "TBD",
    value?.end,
    ...Object.entries(value?.games ?? {}).map(([n, time]) => time && `M${n} ${time}`),
  ]
    .filter(Boolean)
    .join(" · ");
}

export default function TournamentConstruction({
  path,
  name,
  host,
  back,
}: {
  path: string;
  name: string;
  host: string;
  back: () => Promise<void>;
}) {
  const [snapshot, setSnapshot] = useState<View>();
  const [settings, setSettings] = useState<Config>();
  const [tab, setTab] = useState<Tab>("Format");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [decision, setDecision] = useState("");
  const [scenario, setScenario] = useState<Simulation>({
    scores: {},
    reason: "",
    trial_seeds: false,
  });
  const [unsaved, setUnsaved] = useState(false);
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    let active = true;
    fetchJson<View>(path)
      .then((v) => {
        if (active) {
          setSnapshot(v);
          setSettings(v.config);
        }
      })
      .catch((error) => {
        if (active) setError(error.message);
      });
    return () => {
      active = false;
    };
  }, [path]);
  const unreviewed = snapshot?.config !== settings;
  const stageChanged = (["mode", "qualifiers", "placement", "meetings"] as const).some(
    (k) => snapshot?.config[k] !== settings?.[k]
  );
  const published = Boolean(snapshot?.published_revision);
  const reasonRequired = published && snapshot?.draw_changed && !unreviewed;
  const drawLocked = published && (Boolean(snapshot?.occupied.length) || snapshot?.calendar_draft);
  const bracketLocked = published && (snapshot?.playoff_started || snapshot?.calendar_draft);
  function edit(patch: Partial<Config>) {
    if (!settings) return;
    setSettings({ ...settings, ...patch });
    setUnsaved(true);
    setError("");
    setNotice("");
  }
  async function run(action: string, config?: Partial<Config>) {
    const calendarOnly = action === "publishCalendar";
    if (calendarOnly) action = "publish";
    if (!snapshot || !settings || busy) return;
    if (stageChanged && !config && action !== "reset") {
      setError("Generate a new draw in Format to apply stage edits.");
      return;
    }
    if (
      action === "reset" &&
      !window.confirm("Remove the saved draft draw and dates? Registrations will be retained.")
    )
      return;
    if (
      action === "publish" &&
      !window.confirm(
        calendarOnly
          ? "Publish these dates and times to the public schedule?"
          : "Publish this reviewed draw and update the public schedule?"
      )
    )
      return;
    if (
      action === "confirm" &&
      !window.confirm("Confirm these official seeds and lock advancement?")
    )
      return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const ordering = scenario.order ?? snapshot.table.map((row) => row.team_season_entry_id);
      let reviewed = snapshot;
      if (calendarOnly && unreviewed) {
        reviewed = await postJson<View>(path, {
          revision: snapshot.revision,
          action: "preview",
          config: settings,
        });
      }
      if (calendarOnly && reviewed.draw_changed) {
        setError("Review the draw changes and publish them from Review.");
        return;
      }
      const review = action === "confirm" || action === "publish" ? reviewed.review : undefined;
      const extra =
        action === "simulate"
          ? scenario
          : action === "confirm"
            ? { reason: scenario.reason, order: ordering }
            : { reason: decision };
      const result = await postJson<View>(path, {
        revision: snapshot.revision,
        action,
        review,
        config:
          action === "reopen" ? undefined : calendarOnly ? reviewed.config : (config ?? settings),
        ...extra,
      });
      if (action === "reset") {
        await back();
        return;
      }
      if (action === "preview" || action === "simulate") {
        setUnsaved(unsaved || unreviewed || Boolean(config));
      } else {
        setUnsaved(false);
        setDecision("");
      }
      if (config) {
        setGeneration((n) => n + 1);
        setTab(result.config.mode === "playoffs" ? "Bracket" : "Calendar");
      }
      if (action !== "simulate") {
        setScenario({ scores: {}, reason: "", trial_seeds: false });
      }
      setSnapshot(result);
      setSettings(result.config);
      setNotice(
        (
          {
            preview: "Preview updated",
            save: published
              ? "Draft saved. Publish calendar to update the public schedule"
              : "Saved",
            publish: "Published",
            confirm: "Seeds confirmed",
            reopen: "Group standings reopened",
            simulate: "Rehearsal only",
          } as Record<string, string>
        )[action] +
          " · revision " +
          result.revision
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const view = snapshot;
  const config = settings;
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-bold uppercase tracking-wider text-emerald-200">
            {host.toUpperCase()} ·{" "}
            {published ? `Published revision ${view?.published_revision}` : "Private draft"}
          </div>
          <h2 className="break-words text-xl font-bold">{name}</h2>
        </div>
        <button
          type="button"
          className={button}
          disabled={busy}
          onClick={() => {
            if (!unsaved || window.confirm("Discard the current preview and return to the field?"))
              void back();
          }}
        >
          ← Field &amp; details
        </button>
      </div>
      {error && (
        <div
          role="alert"
          className="rounded border border-red-300/30 bg-red-950/40 p-3 text-red-100"
        >
          {error}
        </div>
      )}
      {view && config ? (
        <fieldset disabled={busy} className="grid min-w-0 gap-3">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-gray-300">
            <b>{view.teams.length} teams</b>
            <span>{view.config.fixtures.length} group matches</span>
            <span>{view.series.length} series</span>
            <span>{view.byes.length} byes</span>
            <span>
              {view.minimum}–{view.maximum} matches
            </span>
            <span>{view.untimed} unscheduled</span>
          </div>
          <div className="flex flex-wrap gap-1 border-b border-white/15 pb-2">
            {tabs.map((t) => (
              <button
                type="button"
                className={tab === t ? primary : button}
                key={t}
                aria-pressed={t === tab}
                onClick={() => setTab(t)}
              >
                {t}
              </button>
            ))}
          </div>
          {stageChanged && (
            <p className="text-sm text-amber-100">
              Stage settings changed. Generate the draw in Format before reviewing or saving.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <button
              type="button"
              disabled={stageChanged}
              className={button}
              onClick={() => void run("preview")}
            >
              {view.simulation ? "Exit rehearsal" : "Update preview"}
            </button>
            {published && tab === "Calendar" && !view.draw_changed && (
              <button
                type="button"
                className={primary}
                disabled={view.simulation || stageChanged || (!unreviewed && !view.changes.length)}
                onClick={() => void run("publishCalendar")}
              >
                Publish calendar
              </button>
            )}
            <button
              type="button"
              className={published ? button : primary}
              disabled={
                view.simulation || stageChanged || (published && (unreviewed || view.draw_changed))
              }
              onClick={() => void run("save")}
            >
              {published ? "Save draft" : "Save construction"}
            </button>
            <span
              role="status"
              className={view.simulation || unreviewed ? "text-amber-200" : "text-emerald-200"}
            >
              {unreviewed
                ? "Update the preview to check edits."
                : notice || `Revision ${view.revision}`}
            </span>
          </div>
          {view.simulation && (
            <p className="rounded border border-amber-300/30 bg-amber-950/30 p-2 text-sm text-amber-200">
              Rehearsal · Example scores and seeds are private to this preview.
            </p>
          )}
          {published && view.confirmed && view.config.mode === "both" && (
            <button
              type="button"
              disabled={busy || unsaved || !decision.trim()}
              className="text-amber-300 underline"
              onClick={() => {
                if (
                  window.confirm("Release confirmed seeds? Advancement will wait for a new review.")
                )
                  void run("reopen");
              }}
            >
              Reopen group standings
            </button>
          )}
          {published && (
            <label className={label}>
              {reasonRequired
                ? "Reason for draw changes (required)"
                : "Reason for tournament changes"}
              <span className="block text-xs font-normal text-gray-300">
                Optional for date and time changes. Required to publish format, pairing or bracket
                changes or to reopen confirmed standings.
              </span>
              <input
                className={box}
                required={reasonRequired}
                value={decision}
                onChange={(e) => setDecision(e.target.value)}
              />
            </label>
          )}
          {published && (
            <p className="text-sm text-gray-300">
              {view.calendar_draft
                ? "Publish saved calendar edits before changing the draw."
                : view.playoff_started
                  ? "Playoff results protect the draw. You can reschedule unplayed matches."
                  : view.occupied.length
                    ? "Group results protect the format. You can still edit the unplayed bracket."
                    : "Preview format changes and publish them from Review. The current draw stays live until publication."}
            </p>
          )}
          <fieldset
            disabled={drawLocked || view.simulation}
            hidden={tab !== "Format"}
            className="min-w-0"
          >
            <Settings key={generation} view={view} config={config} edit={edit} run={run} />
          </fieldset>
          {tab === "Calendar" && (
            <Calendar
              key={generation}
              view={view}
              config={config}
              edit={edit}
              locked={!!drawLocked || !!view.simulation}
            />
          )}
          {tab === "Bracket" && (
            <fieldset className="min-w-0" disabled={bracketLocked || view.simulation}>
              <Draw view={view} config={config} edit={edit} locked={!!bracketLocked} />
            </fieldset>
          )}
          {tab === "Standings" && (
            <Table view={view} scenario={scenario} setScenario={setScenario} run={run} />
          )}
          {tab === "Review" && (
            <section className={panel}>
              <h4 className={heading}>Publication review</h4>
              {view.missing.length > 0 && (
                <p className="text-amber-200">
                  Complete {view.missing.length} missing meetings on the calendar.
                </p>
              )}
              <p className="text-sm">
                Seeds ·{" "}
                {view.seeds.length
                  ? view.seeds.map((id) => team(view, id)).join(" · ")
                  : view.series.length
                    ? "Awaiting confirmed standings"
                    : "No elimination stage"}
              </p>
              <p className="text-sm">
                Changes from publication · {view.changes.join(", ") || "None"}
              </p>
              {view.date_changes?.map(({ key, before, after }) => (
                <div
                  className="grid grid-cols-1 min-w-0 gap-1 border-b border-white/10 pb-2 text-sm sm:grid-cols-[8rem_1fr_1fr]"
                  key={key}
                >
                  <b>
                    {key} {view.ids[key] && `#${view.ids[key]}`}
                  </b>
                  <span className="text-gray-400">Published · {formatWindow(before)}</span>
                  <span className="text-emerald-200">Proposed · {formatWindow(after)}</span>
                </div>
              ))}
              <div className="flex flex-wrap gap-2">
                {view.teams.map((t) => (
                  <span key={t.id} className="rounded bg-white/5 px-2 py-1 text-sm">
                    {t.tag} · {view.loads[t.id] ?? 0} matches
                  </span>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={primary}
                  disabled={
                    unreviewed ||
                    Boolean(view.simulation) ||
                    Boolean(view.missing.length) ||
                    (reasonRequired && !decision.trim()) ||
                    (published && !view.changes.length)
                  }
                  onClick={() => void run("publish")}
                >
                  {published && !view.draw_changed ? "Publish calendar" : "Publish draw"}
                </button>
                {!published && Object.keys(view.ids).length > 0 && (
                  <button type="button" className={button} onClick={() => void run("reset")}>
                    Reset construction
                  </button>
                )}
              </div>
            </section>
          )}
        </fieldset>
      ) : (
        !error && <p>Loading tournament…</p>
      )}
    </div>
  );
}
