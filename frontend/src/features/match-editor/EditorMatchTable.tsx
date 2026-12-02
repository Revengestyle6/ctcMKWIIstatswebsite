import { useMemo, useState } from "react";
import {
  type ChartMode,
  type ScorecardMatch,
  type TableMode,
  TrackList,
  TraditionalTable,
  VerticalScorecard,
} from "../match-history/matchHistoryViews";
import { draftMatchScorecard } from "./draftMatchScorecard";
import { LorenziTableButton } from "./LorenziTableDialog";
import type { MatchJson } from "./matchJsonEditorModel";

type TableSettings = {
  tableMode: TableMode;
  chartMode: ChartMode;
  groupByGp: boolean;
};

export const defaultTableSettings: TableSettings = {
  tableMode: "traditional",
  chartMode: "cumulative",
  groupByGp: true,
};

const tableModes = [
  { value: "traditional", label: "Traditional" },
  { value: "vertical", label: "Vertical" },
] as const;
const chartModes = [
  { value: "cumulative", label: "Cumulative" },
  { value: "perRace", label: "Per race" },
] as const;
const toggleGroupClass =
  "inline-flex overflow-hidden rounded-md border border-white/20 bg-black/40";

function toggleButtonClass(selected: boolean): string {
  return `px-3 py-2 text-sm font-semibold ${selected ? "bg-blue-500" : "hover:bg-white/10"}`;
}

export function MatchTableControls({
  settings,
  setSettings,
}: {
  settings: TableSettings;
  setSettings: (settings: TableSettings) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <div className={toggleGroupClass}>
        {tableModes.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            aria-pressed={settings.tableMode === value}
            onClick={() => setSettings({ ...settings, tableMode: value })}
            className={toggleButtonClass(settings.tableMode === value)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className={toggleGroupClass}>
        {chartModes.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            aria-pressed={settings.chartMode === value}
            onClick={() => setSettings({ ...settings, chartMode: value })}
            className={toggleButtonClass(settings.chartMode === value)}
          >
            {label}
          </button>
        ))}
      </div>
      {settings.tableMode === "traditional" && (
        <label className="flex items-center gap-2 rounded-md border border-white/20 bg-black/40 px-3 py-2 text-sm font-semibold">
          <input
            type="checkbox"
            checked={settings.groupByGp}
            onChange={(event) => setSettings({ ...settings, groupByGp: event.target.checked })}
          />
          Group by GP
        </label>
      )}
    </div>
  );
}

export function EditorMatchTable({
  match,
  settings,
}: {
  match: ScorecardMatch;
  settings: TableSettings;
}) {
  return (
    <div className="space-y-5">
      {settings.tableMode === "traditional" ? (
        <TraditionalTable
          match={match}
          groupByGp={settings.groupByGp}
          teamColors={{}}
          chartMode={settings.chartMode}
        />
      ) : (
        <VerticalScorecard match={match} teamColors={{}} chartMode={settings.chartMode} />
      )}
      {match.score_source !== "unaccounted" ? <TrackList tracks={match.tracks} /> : null}
    </div>
  );
}

function DraftMatchTable({
  compiled,
  settings,
  setSettings,
}: {
  compiled: MatchJson;
  settings: TableSettings;
  setSettings: (settings: TableSettings) => void;
}) {
  const match = useMemo(() => draftMatchScorecard(compiled), [compiled]);
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {match.score_source !== "unaccounted" ? (
          <MatchTableControls settings={settings} setSettings={setSettings} />
        ) : null}
        <LorenziTableButton
          source={{ match, title: compiled.match_label, resultType: compiled.result_type }}
        />
      </div>
      {match.tracks.length > 0 || match.score_source === "unaccounted" ? (
        <EditorMatchTable match={match} settings={settings} />
      ) : (
        <p className="text-sm text-gray-300">Enter a race to see it here.</p>
      )}
    </>
  );
}

export function LiveMatchTable({ compiled }: { compiled: MatchJson }) {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState(defaultTableSettings);
  return (
    <details
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="mb-5 rounded-lg border border-white/10 bg-zinc-950/85 p-4 shadow-2xl"
    >
      <summary className="cursor-pointer text-xl font-bold">Live Match Table</summary>
      {open && (
        <div className="mt-4 space-y-4">
          <p className="text-sm text-gray-300">
            This table shows match JSON data only, without database enrichment.
          </p>
          <DraftMatchTable compiled={compiled} settings={settings} setSettings={setSettings} />
        </div>
      )}
    </details>
  );
}
