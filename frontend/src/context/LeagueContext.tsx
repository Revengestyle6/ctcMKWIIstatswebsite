import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { fetchJson } from "../api";
import { isLeagueCode, LEAGUES, type LeagueCode, type LeagueConfig } from "../config/leagues";
import type { EventView } from "../features/tournament/model";

const STORAGE_KEY = "mkw-stats:league:v1";
const LEAGUE_SCOPED_PARAMS = [
  "event",
  "correct_result",
  "pairing",
  "round",
  "review_submission",
  "season",
  "division",
  "match",
  "team",
  "team_id",
  "opponent_team_id",
  "track",
  "track_id",
  "edit_match",
];

interface LeagueContextValue {
  league: LeagueCode;
  config: LeagueConfig;
  tournament: EventView | null;
  activeSlug: string | null;
  exitPath: string;
  setLeague: (league: LeagueCode, options?: { replace: boolean }) => void;
  leaguePath: (path: string) => string;
}

const LeagueContext = createContext<LeagueContextValue | null>(null);

function storedLeague(): LeagueCode {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return isLeagueCode(value) ? value : "gsc";
  } catch {
    return "gsc";
  }
}

function setLeagueFavicon(league: LeagueCode, faviconUrl: string): void {
  const current = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
  if (current?.dataset.league === league && current.getAttribute("href") === faviconUrl) return;

  const favicon = document.createElement("link");
  favicon.id = "league-favicon";
  favicon.rel = "icon";
  favicon.type = faviconUrl.endsWith(".png") ? "image/png" : "image/webp";
  favicon.href = faviconUrl;
  favicon.dataset.league = league;

  if (current) {
    current.replaceWith(favicon);
  } else {
    document.head.append(favicon);
  }
}

function usesEventParam(pathname: string) {
  return pathname === "/json-editor" || pathname === "/admin/review-queue";
}

export function LeagueProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const query = new URLSearchParams(location.search);
  const queryLeague = query.get("league");
  const slug = query.get("tournament");
  const editorEvent = usesEventParam(location.pathname) ? query.get("event") : null;
  const onSchedule = location.pathname === "/standings/schedule";
  const activeSlug = slug ?? editorEvent;
  const invalidScope =
    (activeSlug !== null &&
      (!queryLeague ||
        query.getAll("tournament").length + query.getAll("event").length !== 1 ||
        !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(activeSlug) ||
        ["season", "division", "edit_match"].some((k) => query.has(k)) ||
        (slug !== null && query.has("pairing")))) ||
    query.getAll("league").length > 1 ||
    (queryLeague !== null && !isLeagueCode(queryLeague)) ||
    ["tournament_id", "tournament_slug"].some((key) => query.has(key));
  const league = isLeagueCode(queryLeague) ? queryLeague : storedLeague();
  const host = LEAGUES[league];
  const [snapshot, setSnapshot] = useState<EventView | null>();
  const tournament =
    activeSlug && snapshot?.slug === activeSlug && snapshot.host === league ? snapshot : null;
  const config = useMemo(
    () =>
      tournament
        ? {
            ...host,
            name: tournament.name,
            shortName: tournament.name,
            faviconUrl: tournament.logo ?? host.faviconUrl,
            description: `Standings, matches, and statistics for ${tournament.name}.`,
            theme: { ...host.theme, accent: tournament.accent },
          }
        : host,
    [host, tournament]
  );
  useEffect(() => {
    if (!activeSlug || invalidScope) {
      setSnapshot(undefined);
      return;
    }
    let current = true;
    let request = 0;
    function refresh() {
      const id = ++request;
      fetchJson<EventView>(`/api/tournaments/${league}/${activeSlug}`)
        .then((data) => {
          if (current && id === request)
            setSnapshot(data?.host === league && data?.slug === activeSlug ? data : null);
        })
        .catch(() => {
          if (current && id === request && id === 1) setSnapshot(null);
        });
    }
    refresh();
    if (onSchedule) window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      current = false;
    };
  }, [league, activeSlug, invalidScope, onSchedule]);
  const prior = new URLSearchParams({ league });
  for (const key of ["season", "division"]) {
    const v = query.get(`prior_${key}`);
    if (v && /^[a-z0-9_-]{1,50}$/i.test(v)) prior.set(key, v);
  }
  const exitPath = `/?${prior}`;

  useEffect(() => {
    if (activeSlug === null) {
      try {
        window.localStorage.setItem(STORAGE_KEY, league);
      } catch {
        // URL state remains authoritative when storage is unavailable.
      }
    }
    const root = document.documentElement;
    root.dataset.league = league;
    root.style.setProperty("--league-accent", config.theme.accent);
    root.style.setProperty("--league-accent-hover", config.theme.accentHover);
    root.style.setProperty("--league-accent-muted", config.theme.accentMuted);
    root.style.setProperty("--league-focus", config.theme.focus);
    root.style.setProperty("--league-page-fallback", config.theme.pageFallback);
    document.title = `${config.name} Statistics`;

    const description = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    if (description) description.content = config.description;

    setLeagueFavicon(league, config.faviconUrl);

    if (!invalidScope && queryLeague === null) {
      const params = new URLSearchParams(location.search);
      params.set("league", league);
      navigate({ pathname: location.pathname, search: params.toString() }, { replace: true });
    }
  }, [
    config,
    league,
    location.pathname,
    location.search,
    navigate,
    queryLeague,
    invalidScope,
    activeSlug,
  ]);

  const setLeague = useCallback(
    (nextLeague: LeagueCode, options?: { replace: boolean }) => {
      if (activeSlug || nextLeague === league) return;
      const params = new URLSearchParams(location.search);
      params.set("league", nextLeague);
      for (const key of LEAGUE_SCOPED_PARAMS) params.delete(key);
      navigate({ pathname: location.pathname, search: params.toString() }, options);
    },
    [activeSlug, league, location.pathname, location.search, navigate]
  );

  const leaguePath = useCallback(
    (path: string) => {
      const url = new URL(path, window.location.origin);
      url.searchParams.set("league", league);
      if (activeSlug) {
        url.searchParams.delete("season");
        url.searchParams.delete("division");
        const editor = usesEventParam(url.pathname);
        url.searchParams.delete(editor ? "tournament" : "event");
        url.searchParams.set(editor ? "event" : "tournament", activeSlug);
        const current = new URLSearchParams(location.search);
        const round = current.get("round");
        if (
          /^\/(players|teams|tracks|stats|best-matchups|top-team-players)(\/|$)/.test(url.pathname)
        ) {
          url.searchParams.delete("match_set");
          if (round && !url.searchParams.has("round")) url.searchParams.set("round", round);
        }
        for (const key of ["prior_season", "prior_division"]) {
          const previous = current.get(key);
          if (previous) url.searchParams.set(key, previous);
        }
      }
      return `${url.pathname}${url.search}${url.hash}`;
    },
    [league, activeSlug, location.search]
  );

  const value = useMemo(
    () => ({ league, config, setLeague, leaguePath, tournament, activeSlug, exitPath }),
    [config, league, leaguePath, setLeague, tournament, activeSlug, exitPath]
  );

  if (invalidScope || (activeSlug && snapshot === null))
    return (
      <main className="relative bg-black/80 p-6 text-white" role="alert">
        Competition unavailable. <a href={exitPath}>Return to {host.name}</a>
      </main>
    );
  if (activeSlug && !tournament) return <p role="status">Loading competition…</p>;
  return (
    <LeagueContext.Provider key={activeSlug ? `${league}:${activeSlug}` : "league"} value={value}>
      {children}
    </LeagueContext.Provider>
  );
}

export function useLeague(): LeagueContextValue {
  const context = useContext(LeagueContext);
  if (!context) throw new Error("useLeague must be used inside LeagueProvider.");
  return context;
}
