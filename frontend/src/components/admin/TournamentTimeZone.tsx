import { useEffect, useId, useState } from "react";

export function deviceZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

const names = Intl.supportedValuesOf?.("timeZone");
const commonZones: Record<string, string> = {
  "America/New_York": "Eastern ET EST EDT",
  "America/Chicago": "Central CT CST CDT",
  "America/Denver": "Mountain MT MST MDT",
  "America/Los_Angeles": "Pacific PT PST PDT",
  "Europe/London": "UK GMT BST",
  "Asia/Tokyo": "Japan JST",
};
function normalize(value: string) {
  return value.toLowerCase().replace(/[_/]/g, " ").trim();
}

export function TournamentTimeZone({
  value,
  onChange,
  className,
}: {
  value: string;
  onChange: (zone: string) => void;
  className: string;
}) {
  const id = useId();
  const [query, setQuery] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const local = deviceZone();
  const search = normalize(query ?? "");
  const matches =
    query === null
      ? []
      : Array.from(new Set([value, local, "UTC", ...(names ?? Object.keys(commonZones))])).filter(
          (zone) => normalize(`${zone} ${commonZones[zone] ?? ""}`).includes(search)
        );
  function close() {
    setQuery(null);
    setIndex(0);
  }
  function select(zone: string) {
    onChange(zone);
    close();
  }
  return (
    <div className="relative min-w-0">
      <input
        id={id}
        className={`${className} pr-7`}
        role="combobox"
        aria-label="Time zone"
        aria-expanded={query !== null}
        aria-controls={`${id}-zones`}
        aria-autocomplete="list"
        aria-activedescendant={matches[index] ? `${id}-zone-${index}` : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder="Search city or region"
        value={query ?? value}
        onFocus={() => setQuery("")}
        onClick={() => {
          if (query === null) setQuery("");
        }}
        onChange={(event) => {
          setQuery(event.target.value);
          setIndex(0);
        }}
        onBlur={() => {
          const exact = matches.find((zone) => normalize(zone) === search);
          if (exact) onChange(exact);
          else if (matches.length === 1) onChange(matches[0]);
          close();
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (query === null) {
              setQuery("");
              return;
            }
            if (!matches.length) return;
            const next =
              (index + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
            setIndex(next);
            document.getElementById(`${id}-zone-${next}`)?.scrollIntoView({ block: "nearest" });
          } else if (query !== null && event.key === "Enter") {
            event.preventDefault();
            if (matches[index]) select(matches[index]);
          } else if (event.key === "Escape" && query !== null) {
            event.preventDefault();
            close();
          }
        }}
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-gray-300"
      >
        ▾
      </span>
      {query !== null && (
        <div className="absolute left-0 top-full z-30 mt-1 w-72 max-w-[70vw] rounded border border-white/25 bg-zinc-950 p-1 text-sm font-normal shadow-xl">
          <div
            id={`${id}-zones`}
            role="listbox"
            aria-label="Tournament time zones"
            className="max-h-56 overflow-y-auto"
          >
            {matches.map((zone, i) => (
              <button
                type="button"
                tabIndex={-1}
                key={zone}
                id={`${id}-zone-${i}`}
                role="option"
                aria-selected={zone === value}
                className={`block w-full cursor-pointer text-left break-words rounded px-2 py-2 hover:bg-white/10 ${i === index ? "bg-blue-900/60 text-blue-100" : "text-gray-100"}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => select(zone)}
              >
                {zone.replaceAll("_", " ")}
                {zone === local && <span className="ml-2 text-xs text-emerald-200">Your zone</span>}
              </button>
            ))}
          </div>
          {!matches.length && <p className="p-2 text-gray-300">No matching time zones</p>}
        </div>
      )}
    </div>
  );
}

function Clock({ instant, zone }: { instant: Date; zone?: string }) {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat(undefined, {
      timeZone: zone,
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    });
  } catch (error) {
    // An older device may lack a recently introduced IANA zone saved by another admin.
    if (!(error instanceof RangeError)) throw error;
    return <span>Zone unavailable on this device</span>;
  }
  return <time dateTime={instant.toISOString()}>{format.format(instant)}</time>;
}

export function TournamentClock({ zone }: { zone: string }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30000);
    return () => window.clearInterval(timer);
  }, []);
  const local = deviceZone();
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-gray-300">
      {zone !== local && (
        <span>
          Event now · <Clock instant={now} zone={zone} />
        </span>
      )}
      <span>
        Your time · <Clock instant={now} />
      </span>
    </div>
  );
}
