import { useEffect, useState } from "react";
import { type DivisionOption, fetchDivisions, fetchSeasons, type SeasonOption } from "../api";
import { useLeague } from "../context/LeagueContext";

export function useSeasonDivision(
  options: {
    leagueOnly?: boolean;
    initialSeason?: string;
    initialDivision?: string;
    allowAllSeasons?: boolean;
    allowAllDivisions?: boolean;
  } = {}
) {
  const context = useLeague();
  const league = context.league;
  const tournament = options.leagueOnly ? null : context.tournament;
  const {
    initialSeason = "",
    initialDivision = "",
    allowAllSeasons = false,
    allowAllDivisions = false,
  } = options;
  const [seasons, setSeasons] = useState<SeasonOption[]>([]);
  const [divisions, setDivisions] = useState<DivisionOption[]>([]);
  const [season, setSeason] = useState("");
  const [division, setDivision] = useState("");
  const [loadingScope, setLoadingScope] = useState(true);
  const [scopeError, setScopeError] = useState("");

  useEffect(() => {
    if (tournament) return;
    let cancelled = false;

    async function loadSeasons() {
      setLoadingScope(true);
      setScopeError("");
      try {
        const seasonData = await fetchSeasons(league);
        if (cancelled) return;
        setSeasons(seasonData);
        setSeason(
          allowAllSeasons && initialSeason === "all"
            ? ""
            : seasonData.some((entry) => entry.season === initialSeason)
              ? initialSeason
              : (seasonData[0]?.season ?? "")
        );
      } catch (error) {
        if (cancelled) return;
        setScopeError(error instanceof Error ? error.message : "Failed to load seasons.");
        setSeasons([]);
        setSeason("");
      } finally {
        if (!cancelled) setLoadingScope(false);
      }
    }

    loadSeasons();
    return () => {
      cancelled = true;
    };
  }, [tournament, allowAllSeasons, initialSeason, league]);

  useEffect(() => {
    if (tournament) return;
    let cancelled = false;

    async function loadDivisions() {
      if (!season) {
        setDivisions([]);
        setDivision("");
        return;
      }

      setLoadingScope(true);
      setScopeError("");
      try {
        const divisionData = await fetchDivisions(league, season);
        if (cancelled) return;
        setDivisions(divisionData);
        setDivision(
          allowAllDivisions && initialDivision === "all"
            ? ""
            : divisionData.some((entry) => entry.division === initialDivision)
              ? initialDivision
              : (divisionData[0]?.division ?? "")
        );
      } catch (error) {
        if (cancelled) return;
        setScopeError(error instanceof Error ? error.message : "Failed to load divisions.");
        setDivisions([]);
        setDivision("");
      } finally {
        if (!cancelled) setLoadingScope(false);
      }
    }

    loadDivisions();
    return () => {
      cancelled = true;
    };
  }, [tournament, allowAllDivisions, league, season, initialDivision]);

  return {
    seasons,
    divisions,
    season: tournament ? "event" : season,
    division: tournament ? "event" : division,
    loadingScope: !tournament && loadingScope,
    scopeError,
    setSeason,
    setDivision,
  };
}
