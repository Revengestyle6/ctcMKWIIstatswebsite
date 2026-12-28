import { useSearchParams } from "react-router-dom";
import { useLeague } from "../context/LeagueContext";
import { scopes } from "../features/tournament/model";

export function AnalyticsRound() {
  const { tournament } = useLeague();
  const [params, setParams] = useSearchParams();
  if (!tournament) return null;
  const options = {
    ...scopes(tournament),
    ...(tournament.series.length ? { playoffs: "Playoffs" } : {}),
  };
  return (
    <label className="flex min-w-40 flex-col gap-1 text-sm font-semibold text-gray-300">
      Round
      <select
        className="min-h-10 rounded-md border border-white/20 bg-zinc-950 px-3 py-2 text-white"
        value={params.get("round") ?? "total"}
        onChange={(event) => {
          const next = new URLSearchParams(params);
          next.set("round", event.target.value);
          setParams(next, { replace: true });
        }}
      >
        <option value="total">Total</option>
        {Object.entries(options)
          .filter(([key]) => key !== "total")
          .map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
      </select>
    </label>
  );
}
