import { useId } from "react";
import type { TrackOption } from "../../api";
import EditorStatusTooltip from "./EditorStatusTooltip";
import { type ScrimmageTrackPool, scrimmageTrackPools } from "./matchJsonEditorModel";
import { editorInputBaseClass, editorInputClass } from "./matchJsonEditorStyles";
import {
  isTrackIdentifier,
  normalized,
  scrimmageTrackStatus,
  trackInScrimmagePool,
  trackOptionMatches,
} from "./matchJsonEditorValidation";

export type RaceTrackCatalog = {
  league: string;
  scrimmageTrackPool?: ScrimmageTrackPool;
  options: readonly TrackOption[];
  loaded: boolean;
  isApproved: (name: string) => boolean;
};

export function TrackSuggestions({
  id,
  catalog: { league, scrimmageTrackPool, options },
}: {
  id: string;
  catalog: RaceTrackCatalog;
}) {
  return (
    <datalist id={id}>
      {options
        .filter((track) =>
          scrimmageTrackPool
            ? trackInScrimmagePool(track, scrimmageTrackPool)
            : normalized(track.league) === league
        )
        .map((track) => (
          <option key={track.track_id} value={track.name} />
        ))}
    </datalist>
  );
}

const statusTextClasses = {
  confirmed: "text-emerald-300",
  invalid: "text-red-300",
  approved: "text-amber-300",
  unknown: "text-amber-300",
  checking: "text-gray-400",
};

const statusIcons = {
  confirmed: "✓",
  invalid: "×",
  approved: "+",
  unknown: "?",
  checking: "…",
};

function trackStatus(
  name: string,
  { league, scrimmageTrackPool, options, loaded, isApproved }: RaceTrackCatalog
): [keyof typeof statusTextClasses, string] | null {
  if (isTrackIdentifier(name)) {
    return ["invalid", "Unresolved track identifier; replace it with the proper track name"];
  }
  if (scrimmageTrackPool) {
    if (!name.trim()) return ["invalid", "Enter a track name"];
    const status = scrimmageTrackStatus(options, name, scrimmageTrackPool);
    if (status === "allowed") return ["confirmed", "Found in the selected track pool"];
    if (status === "outside") {
      return [
        "invalid",
        `Outside the selected track pool (${scrimmageTrackPools[scrimmageTrackPool].label}).`,
      ];
    }
    return loaded ? ["unknown", "Track not found in the catalog. Check the name."] : null;
  }

  const matchingTrack = options.find((track) => trackOptionMatches(track, name));
  if (matchingTrack) {
    return normalized(matchingTrack.league) === league
      ? ["confirmed", `Confirmed as a ${league.toUpperCase()} track`]
      : [
          "invalid",
          `Registered for ${matchingTrack.league.toUpperCase()}; not allowed in ${league.toUpperCase()}`,
        ];
  }
  if (isApproved(name)) return ["approved", "Approved as a new track"];
  return loaded ? ["invalid", "No matching database track"] : ["checking", "Checking database..."];
}

export default function RaceTrackField({
  raceNumber,
  value,
  catalog,
  listId,
  compact = false,
  disabled = false,
  onChange,
}: {
  raceNumber: number;
  value: string;
  catalog: RaceTrackCatalog;
  listId: string;
  compact?: boolean;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const track = trackStatus(value, catalog);
  const [status, message] = track ?? ["checking", ""];
  const statusId = `${id}-status`;

  return (
    <div
      className={
        compact
          ? "grid min-w-0 grid-cols-[minmax(0,1fr)_1.25rem] items-center gap-x-1 gap-y-0.5 [@container(min-width:18.5rem)]:grid-cols-[3.5rem_minmax(0,1fr)_1.25rem]"
          : "text-xs font-semibold uppercase text-gray-400"
      }
    >
      <label
        htmlFor={id}
        className={
          compact
            ? "col-span-full whitespace-nowrap text-sm font-semibold [@container(min-width:18.5rem)]:col-span-1"
            : undefined
        }
      >
        Race {raceNumber}
        <span className={compact ? "sr-only" : undefined}> track</span>
      </label>
      <input
        id={id}
        list={listId}
        value={value}
        placeholder={compact ? "Track name" : undefined}
        disabled={disabled}
        aria-describedby={track ? statusId : undefined}
        onChange={(event) => onChange(event.target.value)}
        className={
          compact
            ? `${editorInputBaseClass} min-w-0 py-1 text-xs leading-5 disabled:opacity-60 md:py-px md:leading-4`
            : editorInputClass
        }
      />
      {track &&
        (compact ? (
          <EditorStatusTooltip
            id={statusId}
            label="Track status"
            message={message}
            className="self-center justify-self-end"
            buttonClassName={`w-[1.375rem] text-base font-semibold leading-none ${statusTextClasses[status]}`}
          >
            <span
              aria-hidden="true"
              className={status === "invalid" ? "text-xl leading-none" : undefined}
            >
              {statusIcons[status]}
            </span>
          </EditorStatusTooltip>
        ) : (
          <span
            id={statusId}
            className={`mt-1 block text-xs normal-case ${statusTextClasses[status]}`}
          >
            {message}
          </span>
        ))}
    </div>
  );
}
