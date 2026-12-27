export type Team = { id: number; name: string; tag: string };
export type Meeting = { home: number; away: number; meeting: number; wave: number };
export type Game = Meeting & { key: string };
export type Series = {
  key: string;
  round: string;
  position: number;
  sources: string[];
  pool: string[];
  teams: (number | null)[];
  seeds: (number | null)[];
  winner: number | null;
  can_reseed: boolean;
  locked: boolean;
  wins: number[];
  remaining: number;
};
export type Rule = { name: string; best_of: number; reseed: boolean };
export type Slot = { start?: string; end?: string; games?: Record<string, string> };
export type Config = {
  mode: "groups" | "playoffs" | "both";
  meetings: number;
  qualifiers: number;
  placement: boolean;
  points: Record<string, number>;
  criteria: string[];
  fixtures: Game[];
  rounds: Record<string, Rule>;
  slots: Record<string, string[]>;
  times: Record<string, Slot>;
};
export type Standing = {
  team_season_entry_id: number;
  name: string;
  rank: number;
  shared: boolean;
  played: number;
  wins: number;
  ties: number;
  losses: number;
  point_differential: number;
  standings_points: number;
  bonus_points: number;
  tiebreak?: { points: number; differential: number };
};
export type View = {
  config: Config;
  revision: number;
  published_revision: number | null;
  review: string;
  teams: Team[];
  calendar: Record<string, Slot>;
  confirmed: { entries: number[]; reason: string } | null;
  standings_revision: number | null;
  time_zone: string;
  missing: Meeting[];
  series: Series[];
  byes: number[];
  untimed: number;
  minimum: number;
  maximum: number;
  table: Standing[];
  ids: Record<string, number>;
  changes: string[];
  date_changes?: { key: string; before?: Slot; after?: Slot }[];
  seeds: number[];
  loads: Record<string, number>;
  group_complete: boolean;
  days: { date: string; count: number; loads: Record<string, number> }[];
  champion: number | null;
  third: number | null;
  occupied: string[];
  playoff_started: boolean;
  draw_changed: boolean;
  calendar_draft: boolean;
  results: Record<string, number[][]>;
  simulation?: boolean;
  affected?: string[];
  blocked?: string[];
};
export const box =
  "league-focus-ring min-w-0 max-w-full w-full h-9 rounded border border-white/20 bg-zinc-950 px-2 text-sm font-normal text-white disabled:opacity-60";
export const button =
  "league-focus-ring rounded border border-white/20 bg-white/5 px-3 py-2 text-sm font-bold hover:bg-white/10 disabled:opacity-40";
export const primary =
  "league-focus-ring rounded bg-emerald-300 px-3 py-2 text-sm font-bold text-black hover:bg-emerald-200 disabled:opacity-40";
export const panel =
  "grid min-w-0 content-start gap-3 rounded-lg border border-white/15 bg-black/25 p-3";
export const label = "grid min-w-0 content-start gap-1 text-sm font-bold text-gray-200";
export const heading = "text-xs font-bold uppercase tracking-wider text-blue-200";
export const pointNames: Record<string, string> = {
  win: "Win",
  draw: "Draw",
  bonus: "Close loss",
  threshold: "Loss margin ≤",
  ties: "Draws",
  losses: "Fewer losses",
  wins: "Wins",
  head_to_head: "Head to head",
  point_differential: "Score difference",
};
export const tabs = ["Format", "Calendar", "Bracket", "Standings", "Review"] as const;
export type Tab = (typeof tabs)[number];
export type Edit = (patch: Partial<Config>) => void;
export type Run = (action: string, config?: Partial<Config>) => Promise<void>;
export function team(view: View, id: number | null) {
  return view.teams.find((t) => t.id === id)?.tag ?? "Pending";
}
export function matchLabels(series: Series[], rounds: Config["rounds"]) {
  const labels = new Map<string, string>();
  const singular: Record<string, string> = {
    Quarterfinals: "Quarterfinal",
    Semifinals: "Semifinal",
    Finals: "Final",
  };
  for (const [round, rule] of Object.entries(rounds)) {
    // Byes leave gaps in the source keys. Number only the matches teams play.
    const games = series.filter((game) => game.round === round);
    games.forEach((game, index) => {
      const name = singular[rule.name] ?? rule.name;
      labels.set(game.key, games.length === 1 ? name : `${name} ${index + 1}`);
    });
  }
  return labels;
}

export function sourceLabel(value: string, labels: Map<string, string>) {
  if (value.startsWith("S")) return `Seed ${value.slice(1)}`;
  return (
    (value.startsWith("W:") ? "Winner of " : "Loser of ") +
    (labels.get(value.slice(2)) ?? value.slice(2))
  );
}

export type Simulation = {
  scores: Record<string, number[][]>;
  trial_seeds: boolean;
  reason: string;
  order?: number[];
};
