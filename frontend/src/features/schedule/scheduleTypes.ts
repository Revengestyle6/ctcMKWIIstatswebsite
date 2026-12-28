import type { CompetitionStatus } from "../../api";

export type Fixture = {
  links?: { id: number; label: string }[];
  time?: string;
  series?: string;
  ifNecessary?: boolean;
  id: string;
  number: number;
  teams: [number, number];
  sides_known: boolean;
  evidence: "generated" | "observed" | "inferred" | "verified";
};

export type ScheduleWeek = {
  title?: string;
  start_date: string | null;
  fixtures: Fixture[];
  byes: Array<{ entry: number; numbers: number[] }>;
};

export type ScheduleDocument = {
  format: "paired" | "conferences" | "single_round_robin";
  origin: "generated" | "historical";
  seed: number | null;
  weeks: ScheduleWeek[];
};

export type ScheduleTeam = {
  id: number;
  name: string;
  tag: string;
  status: CompetitionStatus;
  conference_id: number | null;
};

export type ScheduleTeamLabels = "names" | "tags";

export function scheduleTeamLabel(team: ScheduleTeam, labels: ScheduleTeamLabels): string {
  return labels === "tags" ? team.tag || team.name : team.name || team.tag;
}

export function playoffSides(
  teams: [number, number],
  seeds: Map<number, number>,
  bestOf: number,
  number: number
): Pick<Fixture, "teams" | "sides_known"> {
  const [first, second] = teams;
  const a = seeds.get(first);
  const b = seeds.get(second);
  if (bestOf !== 3 || a === undefined || b === undefined || a === b)
    return { teams, sides_known: false };

  const firstHosts = number === 2 ? a > b : a < b;
  return { teams: firstHosts ? teams : [second, first], sides_known: true };
}

export type FixtureResult = {
  id: number;
  type: "played" | "free_win" | "mutual_tie";
  scores: Record<number, number>;
  adjusted: boolean;
};

export type ScheduleDetails = {
  league: string;
  season: string;
  division: string;
  division_name: string;
  season_name: string;
  schedule: ScheduleDocument;
  complete: boolean;
  teams: ScheduleTeam[];
  results: Record<string, FixtureResult>;
};

export type PublicSchedule = ScheduleDetails | { schedule: null };

export type MatchEditorSchedule = PublicSchedule & {
  recorded_matches: Array<{ id: number; number: number | null; teams: number[] }>;
};

export type AdminSchedule = Omit<ScheduleDetails, "schedule"> & {
  schedule: ScheduleDocument | null;
  revision: number;
  published: boolean;
  unpublished_changes: boolean;
  has_results: boolean;
};

export function schedulePath(season: string, division: string): string {
  return `/standings/schedule?${new URLSearchParams({ season, division })}`;
}

export function scheduleRoundLabel(name: string) {
  return name
    .replace(/^quarter[ -]?finals?\b/i, "QF")
    .replace(/^semi[ -]?finals?\b/i, "SF")
    .replace(/^(?:grand[ -]?)?finals?\b/i, "GF");
}

export function scheduleRoundTitle(name: string) {
  switch (scheduleRoundLabel(name).toUpperCase()) {
    case "QF":
      return "Quarterfinals";
    case "SF":
      return "Semifinals";
    case "GF":
      return "Grand Finals";
    default:
      return name;
  }
}
