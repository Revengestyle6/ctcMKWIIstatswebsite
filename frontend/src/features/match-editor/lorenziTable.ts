import { resolveAssetUrl } from "../../api";
import type { MatchDetail, ScorecardMatch } from "../match-history/matchHistoryViews";

export type LorenziSource = {
  match: ScorecardMatch;
  title?: string;
  resultType?: MatchDetail["result_type"];
};

export type LorenziSettings = {
  renderer: "legacy" | "v2";
  grouping: "gp" | "race";
  title: string;
  date: string;
  theme: string;
  graph: string;
  teamColors: boolean;
  colors: string[];
  flags: boolean;
  resolutionScale: 1 | 2;
  showDate: boolean;
  showRankings: boolean;
  rankingIcons: boolean;
  polkaDots: boolean;
  font: string;
  textColor: string;
  backgroundColor: string;
  backgroundOpacity: number;
  background: File | null;
};

export function defaultLorenziSettings({ match, title }: LorenziSource): LorenziSettings {
  return {
    renderer: "legacy",
    grouping: "gp",
    title: title ?? "",
    date: "",
    theme: "",
    graph: "",
    teamColors: true,
    colors: match.teams.map((team) =>
      /^#[0-9a-f]{6}$/i.test(team.hex_color) ? team.hex_color : "#829be8"
    ),
    flags: true,
    resolutionScale: 1,
    showDate: true,
    showRankings: true,
    rankingIcons: true,
    polkaDots: true,
    font: "",
    textColor: "",
    backgroundColor: "",
    backgroundOpacity: 1,
    background: null,
  };
}

function displayText(value: string, fallback: string): string {
  const text = value
    .replace(/\s+/g, " ")
    .trim()
    .replace(/(?:\d{4}[- ]?){2}\d{4}/g, "")
    .trim()
    .replace(/^#+\s*/, "")
    .trim();
  return text || fallback;
}

function showPlayer(name: string, index: number): string {
  const label = displayText(name, `Player ${index + 1}`)
    .replaceAll("[", "(")
    .replaceAll("]", ")");
  return label.toLowerCase() === "penalty" ? "Penalty (player)" : label;
}

function sum(values: readonly (number | null)[]): number {
  return values.reduce<number>((total, value) => total + (value ?? 0), 0);
}

function raceColumns(
  scores: Array<number | null>,
  raceCount: number,
  groupByGp: boolean
): number[] {
  const step = groupByGp ? 4 : 1;
  return Array.from({ length: Math.ceil(raceCount / step) }, (_, index) =>
    sum(scores.slice(index * step, Math.min((index + 1) * step, raceCount)))
  );
}

function lastScoredRace(match: ScorecardMatch): number {
  let lastRace = 0;
  for (const team of match.teams) {
    for (const scores of [
      team.missing_player.scores,
      ...team.players.map((player) => player.scores),
    ]) {
      scores.forEach((score, index) => {
        if (score != null) lastRace = Math.max(lastRace, index + 1);
      });
    }
  }
  return lastRace;
}

export function canRenderLorenzi({ match, resultType }: LorenziSource): boolean {
  return (
    match.teams.length > 0 &&
    (resultType === "free_win" ||
      resultType === "mutual_tie" ||
      (match.score_source === "unaccounted" &&
        match.teams.some((team) => team.players.length > 0)) ||
      lastScoredRace(match) > 0)
  );
}

export function lorenziTableText(
  { match, resultType }: LorenziSource,
  options: LorenziSettings
): string {
  const legacy = options.renderer === "legacy";
  const awarded = resultType === "free_win" || resultType === "mutual_tie";
  const aggregate = match.score_source === "unaccounted";
  const periods =
    match.entry_mode === "totals"
      ? [0]
      : Array.from({ length: Math.ceil(match.races_played / 4) }, (_, index) => index + 1);
  const raceCount = lastScoredRace(match);
  const cells = (scores: Array<number | null>) =>
    raceColumns(scores, raceCount, options.grouping === "gp");
  const lines: string[] = [];
  const title = displayText(options.title, "");
  if (title) lines.push(`#title ${title}`);
  if (options.date && (legacy || options.showDate)) lines.push(`#date ${options.date}T12:00:00Z`);
  if (legacy && options.theme) lines.push(`#style ${options.theme}`);
  if (legacy && options.graph) lines.push(`#graph ${options.graph}`);

  for (let index = 0; index < match.teams.length; index++) {
    const team = match.teams[index];
    const tag = displayText(team.tag, `Team ${String.fromCharCode(65 + index)}`).replaceAll(
      "-",
      "–"
    );
    const name = displayText(team.name, "");
    const color = options.teamColors ? options.colors[index] : "";
    let header = name && name !== tag ? `${tag} - ${name}` : tag;
    if (!color && / [0-9+|-]+$/.test(header)) header += " (team)";
    if (color) header += ` ${color}`;
    if (!legacy && team.team_penalties) header += ` (${-team.team_penalties})`;
    lines.push(header);

    if (awarded) {
      lines.push(`Awarded result ${team.final_score}`, "");
      continue;
    }

    for (let playerIndex = 0; playerIndex < team.players.length; playerIndex++) {
      const player = team.players[playerIndex];
      const name = showPlayer(player.name, playerIndex);
      const flag = typeof player.flag === "string" ? player.flag.trim().toLowerCase() : "";
      const flagCode = options.flags && /^[a-z0-9_]{2,24}$/.test(flag) ? ` [${flag}]` : "";
      const scores = aggregate
        ? periods.map((period) =>
            sum(
              (player.aggregate_scores ?? [])
                .filter((row) => row.gp_number === period)
                .map((row) => row.points)
            )
          )
        : cells(player.scores);
      const pointsAdjustment = -player.penalties;
      const adjustment = !pointsAdjustment
        ? ""
        : legacy
          ? `${pointsAdjustment > 0 ? "+" : ""}${pointsAdjustment}`
          : ` (${pointsAdjustment})`;
      lines.push(`${name}${flagCode} ${scores.join("|")}${adjustment}`);
    }
    const missing = aggregate
      ? periods.map((period) =>
          sum(
            (team.aggregate_awards ?? [])
              .filter((row) => row.gp_number === period)
              .map((row) => row.points)
          )
        )
      : cells(team.missing_player.scores);
    if (missing.some(Boolean)) lines.push(`Missing player ${missing.join("|")}`);
    if (!team.players.length && !missing.some(Boolean))
      lines.push(`No player results ${missing.join("|") || "0"}`);
    if (legacy && team.team_penalties > 0) lines.push(`Penalty ${-team.team_penalties}`);
    if (legacy && team.team_penalties < 0) lines.push(`Team adjustment ${-team.team_penalties}`);
    lines.push("");
  }
  return lines.join("\n").trim();
}

export async function renderLorenzi(
  data: string,
  options: LorenziSettings,
  signal: AbortSignal
): Promise<Blob> {
  const form = new FormData();
  const style = {
    showDate: options.showDate,
    showTeamRankings: options.showRankings,
    useRankingIcons: options.rankingIcons,
    showBkgPolkaDots: options.polkaDots,
    invertColors: options.theme === "dark",
    baseTextColor: options.textColor || (options.theme === "dark" ? "#ffffff" : undefined),
    bkgColor: options.backgroundColor || undefined,
    bkgOpacity: options.backgroundOpacity,
    font: options.font || undefined,
  };
  form.set(
    "settings",
    JSON.stringify(
      options.renderer === "legacy"
        ? { renderer: "legacy", data }
        : { renderer: "v2", data, resolutionScale: options.resolutionScale, style }
    )
  );
  if (options.renderer === "v2" && options.background) form.set("background", options.background);
  const response = await fetch(resolveAssetUrl("/api/matches/lorenzi-table"), {
    method: "POST",
    body: form,
    signal,
  });
  if (response.ok && response.headers.get("Content-Type")?.startsWith("image/png")) {
    return response.blob();
  }
  const failure = await response.json().catch(() => ({}));
  throw new Error(failure.error || "Lorenzi could not generate an image. Try again.");
}
