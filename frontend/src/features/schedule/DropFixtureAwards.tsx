import { useState } from "react";
import { fetchJson, postJson } from "../../api";

type AwardCandidate = {
  fixture: string;
  number: number;
  date: string | null;
  pending: boolean;
  fingerprint: string;
  teams: [string, string];
  scores: [number, number];
};
type AwardPreview = { revision: number | null; fixtures: AwardCandidate[] };
type AwardResponse = { awards: Array<{ match_id: number; archive_status: string }> };

const buttonClass =
  "rounded border border-amber-300/30 px-2.5 py-1.5 font-semibold text-amber-100 hover:bg-amber-300/10 disabled:opacity-50";

export default function DropFixtureAwards({
  entryId,
  onAwarded,
}: {
  entryId: number;
  onAwarded: () => void;
}) {
  const [preview, setPreview] = useState<AwardPreview | null>(null);
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const endpoint = `/api/admin/team-season-entries/${entryId}/schedule-awards`;
  const count = Object.keys(selected).length;

  async function review() {
    setBusy(true);
    setSelected({});
    setPreview(null);
    setMessage("");
    try {
      setPreview(await fetchJson<AwardPreview>(endpoint));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not preview fixture awards.");
    } finally {
      setBusy(false);
    }
  }

  async function accept() {
    if (!preview || !count) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await postJson<AwardResponse>(endpoint, {
        revision: preview.revision,
        approved: selected,
      });
      setSelected({});
      setPreview(null);
      onAwarded();
      const repair = response.awards.filter((award) => award.archive_status !== "complete").length;
      const saved = `Recorded ${response.awards.length} fixture ${response.awards.length === 1 ? "award" : "awards"}.`;
      setMessage(repair ? `${saved} ${repair} require archive reconciliation.` : saved);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not record the selected awards.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3 space-y-2 border-t border-white/10 pt-3 text-sm">
      <button type="button" disabled={busy} className={buttonClass} onClick={() => void review()}>
        Review remaining fixtures
      </button>
      {preview && !preview.fixtures.length ? (
        <p className="text-gray-300">
          {preview.revision === null
            ? "This division has no published schedule."
            : "This team has no open fixtures in the published schedule."}
        </p>
      ) : null}
      {preview?.fixtures.map((item) => (
        <label
          key={item.fixture}
          className="flex flex-wrap items-center gap-x-2 gap-y-1 text-gray-200"
        >
          <input
            type="checkbox"
            disabled={item.pending || busy}
            checked={Boolean(selected[item.fixture])}
            onChange={(event) => {
              const checked = event.target.checked;
              setSelected((current) => {
                const next = { ...current };
                if (checked) next[item.fixture] = item.fingerprint;
                else delete next[item.fixture];
                return next;
              });
            }}
          />
          <span className="font-semibold">M{item.number}</span>
          {item.date ? (
            <time dateTime={item.date} className="text-xs text-gray-400">
              {item.date}
            </time>
          ) : null}
          <span>{item.teams.join(" vs ")}</span>
          <span className="text-amber-100">
            {item.pending ? "Result awaiting review" : item.scores.join("–")}
          </span>
        </label>
      ))}
      {count > 0 ? (
        <button type="button" disabled={busy} className={buttonClass} onClick={() => void accept()}>
          Record {count} {count === 1 ? "award" : "awards"}
        </button>
      ) : null}
      {message || busy ? (
        <p role="status" className="text-amber-100">
          {busy ? "Working…" : message}
        </p>
      ) : null}
    </div>
  );
}
