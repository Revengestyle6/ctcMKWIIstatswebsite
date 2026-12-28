import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { useLeague } from "../context/LeagueContext";
import { scopes } from "../features/tournament/model";

export function useAnalyticsScope() {
  const { league, tournament } = useLeague();
  const [params] = useSearchParams();
  const round = tournament ? (params.get("round") ?? "total") : undefined;
  const slug = tournament?.slug;
  return useMemo(
    () => (slug ? { league, analyticsEvent: slug, round: round ?? "total" } : { league }),
    [league, slug, round]
  );
}

export function useAnalyticsLabel() {
  const { tournament } = useLeague();
  const { round } = useAnalyticsScope();
  if (!tournament) return "";
  const options: Record<string, string> = { ...scopes(tournament), playoffs: "Playoffs" };
  const stage = options[round ?? "total"];
  return [tournament.name, stage].filter(Boolean).join(" · ");
}
