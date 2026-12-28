import type {
  Game,
  Rule,
  Series,
  Slot,
  Standing,
  Team,
} from "../../components/admin/construction/types";
import type { Card } from "./Cards";
export type TeamInfo = Team & { team_id?: number; logo: string | null };
export type Match = {
  id: number;
  key: string;
  number: number;
  scores: Record<number, number>;
  penalties: Record<number, number>;
  standings: Record<number, number>;
  count: number;
};
export interface EventView extends Card {
  points: { win: number; draw: number; bonus: number; threshold: number };
  teams: TeamInfo[];
  fixtures: Game[];
  series: Series[];
  matches: Match[];
  rounds: Record<string, Rule>;
  calendar: Record<string, Slot>;
  zone: string;
  champion: number | null;
  seeds: number[];

  byes: number[];
  qualifiers: number;
  table: (Standing & { points_for: number; points_against: number })[];
}
export interface Rider {
  id: number;
  team: number;
  name: string;
  points: number;
  role: string;
}
export interface Stats {
  players: (Rider & { races: number; teamRaces: number; eligible: boolean; average: number })[];
  races: {
    match: number;
    track: string;
    trackId: number;
    number: number;
    players: (Rider & { position: number })[];
  }[];
}
export type CloseLink = (path: string, filters?: Record<string, string>) => string;
export const group = "round_robin";
export function scopes(event: EventView) {
  return {
    ...(event.fixtures.length ? { [group]: "Group stage" } : {}),
    ...Object.fromEntries(Object.entries(event.rounds).map(([k, r]) => [k, r.name])),
    total: "Total",
  };
}
export function leaderboardRounds(event: EventView | null, stages: string[]) {
  if (event) return scopes(event);
  return {
    regular: "Regular season",
    ...Object.fromEntries(
      stages.map((s) => [s, s.charAt(0).toUpperCase() + s.slice(1).replaceAll("_", " ")])
    ),
    playoffs: "Playoffs",
    total: "Total",
  };
}
export function initialRound(event: EventView | null) {
  return event ? (event.fixtures.length ? group : "total") : "regular";
}
export function nameOf(event: EventView, key: string) {
  const series = event.series.find((s) => s.key === key);
  if (!series) return "Group stage";
  const name = event.rounds[series.round].name;
  // Draw positions include byes. Only played or scheduled series get a letter.
  const round = event.series.filter((s) => s.round === series.round);
  if (round.length === 1) return name;
  return `${name} ${String.fromCharCode(65 + round.indexOf(series))}`;
}
export function date(event: EventView, key: string, n = 1) {
  const slot = event.calendar[key];
  const start = slot?.games?.[n] ?? (n === 1 ? slot?.start : null);
  return start
    ? new Date(start).toLocaleString("en-US", {
        timeZone: event.zone,
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "TBD";
}
