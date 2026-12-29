import type { LeagueCode } from "../../config/leagues";
import {
  type AggregateAward,
  type AggregateScore,
  compileUnaccounted,
} from "./unaccountedMatchModel";
export type RaceRole = "runner" | "bagger" | null;

export type MatchPlayerJson = {
  aggregate_scores?: AggregateScore[];
  table_str?: string;
  mii_name?: string;
  lounge_name?: string;
  table_name?: string;
  tag?: string;
  total_score?: number;
  had_penalties?: boolean;
  penalties?: number;
  subbed_out?: boolean;
  race_scores?: Array<number | null>;
  race_positions?: Array<number | null>;
  gp_scores?: Array<Array<number | null>>;
  race_roles?: Array<string | null>;
  flag?: string;
  [key: string]: unknown;
};

export type TeamJson = {
  aggregate_awards?: AggregateAward[];
  table_tag_str?: string;
  table_penalty_str?: string;
  total_score?: number;
  penalties?: number;
  hex_color?: string;
  players?: Record<string, MatchPlayerJson>;
  missing_player_scores?: Array<number | null>;
  missing_player_results?: TeamMissingPlayerResultJson[];
  [key: string]: unknown;
};

export type MissingPlayerReason = "short_roster" | "unreplaced_disconnect" | "unknown";
export type TeamMissingPlayerResultJson = {
  race_number: number;
  score: number;
  reason: MissingPlayerReason;
};

export const scrimmageTrackPools = {
  regular: { label: "Regular tracks", league: "gsc" },
  custom: { label: "Custom tracks", league: "ctc" },
  all: { label: "All tracks", league: "ctc" },
} as const satisfies Record<string, { label: string; league: LeagueCode }>;

export type ScrimmageTrackPool = keyof typeof scrimmageTrackPools;

export function isScrimmageTrackPool(value: unknown): value is ScrimmageTrackPool {
  return typeof value === "string" && Object.hasOwn(scrimmageTrackPools, value);
}

export type MatchJson = {
  score_source?: "accounted" | "unaccounted";
  entry_mode?: "gp" | "totals";
  title_str?: string;
  format?: string;
  races_played?: number;
  league?: string | null;
  season?: string | null;
  division?: string | null;
  match_number?: number;
  match_type?: "regular" | "playoff" | null;
  scrimmage_track_pool?: ScrimmageTrackPool;
  result_type?: "played" | "free_win" | "mutual_tie";
  free_win_winner?: string;
  playoff_format?: "three_team" | "four_team";
  playoff_stage?: "semifinals" | "finals";
  playoff_series_number?: number;
  series_match_number?: number;
  best_of?: number;
  match_label?: string;
  rxx?: string[];
  tracks?: string[];
  teams?: Record<string, TeamJson>;
  review_notes?: string;
  [key: string]: unknown;
};

export function isScrimmageMatch(match: MatchJson): boolean {
  return (
    match.league === null &&
    match.season === null &&
    match.division === null &&
    match.match_type === null
  );
}

export function scrimmageMatch(match: MatchJson, trackPool: ScrimmageTrackPool): MatchJson {
  const wasSpecialResult = match.result_type === "free_win" || match.result_type === "mutual_tie";
  return {
    ...match,
    league: null,
    season: null,
    division: null,
    match_type: null,
    scrimmage_track_pool: trackPool,
    playoff_format: undefined,
    playoff_stage: undefined,
    playoff_series_number: undefined,
    series_match_number: undefined,
    best_of: undefined,
    result_type: "played",
    free_win_winner: undefined,
    races_played: wasSpecialResult && !match.races_played ? 12 : match.races_played,
  };
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseMatchJson(rawJson: string): MatchJson {
  const parsed: unknown = JSON.parse(rawJson);
  if (!isJsonObject(parsed)) throw new Error("Match JSON must be a single JSON object.");
  if (parsed.tracks !== undefined && !Array.isArray(parsed.tracks)) {
    throw new Error('Match JSON field "tracks" must be an array.');
  }
  if (parsed.rxx !== undefined && !Array.isArray(parsed.rxx)) {
    throw new Error('Match JSON field "rxx" must be an array.');
  }
  if (
    parsed.races_played !== undefined &&
    (!Number.isInteger(parsed.races_played) || Number(parsed.races_played) < 0)
  ) {
    throw new Error('Match JSON field "races_played" must be a non-negative whole number.');
  }
  if (parsed.teams !== undefined) {
    if (!isJsonObject(parsed.teams)) {
      throw new Error('Match JSON field "teams" must be an object.');
    }
    for (const [teamKey, team] of Object.entries(parsed.teams)) {
      if (!isJsonObject(team)) throw new Error(`Team "${teamKey}" must be a JSON object.`);
      if (
        team.aggregate_awards !== undefined &&
        (!Array.isArray(team.aggregate_awards) ||
          team.aggregate_awards.some((award) => !isJsonObject(award)))
      ) {
        throw new Error(`Team "${teamKey}" aggregate_awards must be an array of objects.`);
      }
      if (team.players === undefined) continue;
      if (!isJsonObject(team.players)) {
        throw new Error(`Team "${teamKey}" field "players" must be an object.`);
      }
      for (const [friendCode, player] of Object.entries(team.players)) {
        if (!isJsonObject(player)) {
          throw new Error(`Player "${friendCode}" on team "${teamKey}" must be a JSON object.`);
        }
        if (
          player.aggregate_scores !== undefined &&
          (!Array.isArray(player.aggregate_scores) ||
            player.aggregate_scores.some((score) => !isJsonObject(score)))
        ) {
          throw new Error(`Player "${friendCode}" aggregate_scores must be an array of objects.`);
        }
      }
    }
  }
  return parsed as MatchJson;
}

export type PlacementDraft = { playerKey: string; role: RaceRole };
export type UnplacedResultDraft = { playerKey: string; score: number; role: RaceRole };
export type MissingPlayerResultDraft = {
  teamKey: string;
  score: number;
  reason: MissingPlayerReason;
};
export type RaceDraft = {
  raceNumber: number;
  trackName: string;
  roomSize: number;
  placements: Array<PlacementDraft | null>;
  unplacedResults: UnplacedResultDraft[];
  missingPlayerResults: MissingPlayerResultDraft[];
};

export const SCORE_TABLES: Record<number, number[]> = {
  7: [15, 10, 7, 5, 3, 1, 0],
  8: [15, 11, 8, 6, 4, 2, 1, 0],
  9: [15, 11, 8, 6, 4, 3, 2, 1, 0],
  10: [15, 12, 10, 8, 6, 4, 3, 2, 1, 0],
  11: [15, 12, 10, 9, 8, 7, 6, 5, 4, 2, 1],
  12: [15, 12, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
};

export function scoreForPosition(position: number, roomSize: number): number | null {
  return SCORE_TABLES[roomSize]?.[position - 1] ?? null;
}

export function expectedRoomSize(format = "5v5"): number {
  const teamMatch = format.match(/^(\d+)v(\d+)$/i);
  if (teamMatch) return Number(teamMatch[1]) + Number(teamMatch[2]);
  return format.toLowerCase() === "ffa" ? 12 : 10;
}

export function normalizeMatchForEditor(match: MatchJson): MatchJson {
  const normalized = { ...match };
  const legacyWeek = normalized.week;
  if (normalized.match_number === undefined && typeof legacyWeek === "number") {
    normalized.match_number = legacyWeek;
  }
  delete normalized.week;
  if (!isScrimmageMatch(normalized)) delete normalized.scrimmage_track_pool;
  if (normalized.result_type === "free_win") {
    const teams = Object.entries(normalized.teams ?? {});
    const winner = teams.find(
      ([key, team]) =>
        key === normalized.free_win_winner || teamTag(key, team) === normalized.free_win_winner
    );
    // Older compiled documents renamed team keys without updating the recipient.
    // Recover only an unambiguous, explicitly awarded 150–0 result.
    const awarded = teams.filter(([, team]) => team.total_score === 150);
    const recordedWinner =
      teams.length === 2 &&
      awarded.length === 1 &&
      teams.every(([, team]) => team.total_score === 150 || team.total_score === 0)
        ? awarded[0]
        : undefined;
    normalized.free_win_winner = (winner ?? recordedWinner)?.[0];
  }
  return normalized;
}

export type MatchNumbers = Pick<MatchJson, "match_number" | "series_match_number">;

export function automaticMatchLabel(match: MatchJson, loadedNumbers?: MatchNumbers): string {
  let existing = String(match.match_label ?? "")
    .trim()
    .replace(/ — (Free win|Mutual tie)$/, "");
  const resultLabel =
    match.result_type === "free_win"
      ? "Free win"
      : match.result_type === "mutual_tie"
        ? "Mutual tie"
        : "";
  if (resultLabel) existing = existing.replace(/ \[Unaccounted[^\]]*\]$/, "");
  if (match.match_type === "playoff") {
    if (
      existing &&
      (!loadedNumbers || loadedNumbers.series_match_number === match.series_match_number)
    ) {
      return existing;
    }
    const seriesLabel =
      match.playoff_stage === "finals"
        ? "Finals"
        : match.playoff_stage === "semifinals" && match.playoff_series_number
          ? `Semifinals Series ${match.playoff_series_number}`
          : "Playoff";
    return match.series_match_number
      ? `${seriesLabel} — Match ${match.series_match_number}`
      : seriesLabel;
  }
  const numberLabel =
    Number.isInteger(match.match_number) && Number(match.match_number) > 0
      ? `M${match.match_number}`
      : "";
  if (existing) {
    if (numberLabel && loadedNumbers && loadedNumbers.match_number !== match.match_number) {
      const description = existing.replace(/^(?:[MW]\d+(?:\s+\[M\d+\])?|\[M\d+\])(?=\s|$)\s*/i, "");
      existing = [numberLabel, description].filter(Boolean).join(" ");
    }
    return [existing, resultLabel].filter(Boolean).join(" — ");
  }
  const matchup = Object.entries(match.teams ?? {})
    .slice(0, 2)
    .map(([teamKey, team]) => teamTag(teamKey, team))
    .filter(Boolean)
    .join(" vs ");
  return [[numberLabel, matchup].filter(Boolean).join(" "), resultLabel]
    .filter(Boolean)
    .join(" — ");
}

export function defaultRoleForPosition(format: string | undefined, position: number): RaceRole {
  if ((format ?? "").trim().toLowerCase() !== "5v5") return null;
  return position <= 8 ? "runner" : "bagger";
}

export function teamTag(teamKey: string, team: TeamJson): string {
  if (!("table_tag_str" in team)) return teamKey;
  return String(team.table_tag_str ?? "")
    .replace(/#[0-9a-f]{3,6}/i, "")
    .trim();
}

export function teamColor(team: TeamJson): string {
  if ("hex_color" in team) return String(team.hex_color ?? "");
  return (team.table_tag_str ?? "").match(/#[0-9a-f]{3,6}/i)?.[0].toUpperCase() || "#64748B";
}

export function playerLabel(player: MatchPlayerJson, friendCode: string): string {
  return player.mii_name || player.lounge_name || player.table_name || friendCode;
}

function isMissingPlayerPlaceholder(player: MatchPlayerJson): boolean {
  return [player.table_str, player.mii_name, player.lounge_name, player.table_name].some((value) =>
    String(value ?? "")
      .toLowerCase()
      .includes("missing player")
  );
}

export function allPlayers(
  match: MatchJson
): Array<{ playerKey: string; friendCode: string; teamKey: string; player: MatchPlayerJson }> {
  return Object.entries(match.teams ?? {}).flatMap(([teamKey, team]) =>
    Object.entries(team.players ?? {}).map(([friendCode, player]) => ({
      playerKey: `${teamKey}::${friendCode}`,
      friendCode,
      teamKey,
      player,
    }))
  );
}

export function racesFromMatch(match: MatchJson): RaceDraft[] {
  if (
    match.score_source === "unaccounted" ||
    (match.tournament && (match.result_type === "free_win" || match.result_type === "mutual_tie"))
  )
    return [];
  const count = match.races_played ?? match.tracks?.length ?? 12;
  const players = allPlayers(match);
  const fallbackRoom = expectedRoomSize(match.format);
  return Array.from({ length: count }, (_, raceIndex) => {
    const byPosition = new Map<number, PlacementDraft>();
    const scorePairs: Array<{ position: number; score: number }> = [];
    const unplacedResults: UnplacedResultDraft[] = [];
    const missingPlayerResults = Object.entries(match.teams ?? {}).flatMap(([teamKey, team]) => {
      const explicitResults = (team.missing_player_results ?? [])
        .filter((result) => result.race_number === raceIndex + 1)
        .map((result) => ({
          teamKey,
          score: result.score,
          reason: result.reason ?? ("unknown" as MissingPlayerReason),
        }));
      if (explicitResults.length > 0) return explicitResults;
      const legacyScore = team.missing_player_scores?.[raceIndex];
      return typeof legacyScore === "number"
        ? [{ teamKey, score: legacyScore, reason: "unknown" as MissingPlayerReason }]
        : [];
    });
    players.forEach(({ playerKey, teamKey, player }) => {
      const position = player.race_positions?.[raceIndex];
      const score = player.race_scores?.[raceIndex];
      if (
        match.tournament &&
        position != null &&
        (!Number.isInteger(position) || position < 1 || position > 12 || byPosition.has(position))
      )
        throw new Error(
          `Race ${raceIndex + 1}: invalid or repeated position ${position}. Check ${teamKey} ${playerKey}.`
        );
      if (typeof position === "number" && position > 0 && !byPosition.has(position)) {
        const rawRole = player.race_roles?.[raceIndex];
        const role: RaceRole =
          rawRole === "runner" || rawRole === "bagger"
            ? rawRole
            : defaultRoleForPosition(match.format, position);
        byPosition.set(position, { playerKey, role });
      }
      if (
        (position === null || position === undefined) &&
        typeof score === "number" &&
        (score !== 0 ||
          (!!match.tournament &&
            (isMissingPlayerPlaceholder(player) || player.race_roles?.[raceIndex] != null)))
      ) {
        if (isMissingPlayerPlaceholder(player)) {
          if (!missingPlayerResults.some((result) => result.teamKey === teamKey)) {
            missingPlayerResults.push({ teamKey, score, reason: "unknown" });
          }
        } else {
          const rawRole = player.race_roles?.[raceIndex];
          unplacedResults.push({
            playerKey,
            score,
            role: rawRole === "runner" || rawRole === "bagger" ? rawRole : null,
          });
        }
      }
      if (typeof position === "number" && typeof score === "number")
        scorePairs.push({ position, score });
    });
    const largestPosition = Math.max(0, ...Array.from(byPosition.keys()));
    const candidates = Object.keys(SCORE_TABLES)
      .map(Number)
      .filter((size) => size >= largestPosition);
    const scoredCandidates = candidates
      .map((size) => ({
        size,
        matches: scorePairs.filter(
          ({ position, score }) => scoreForPosition(position, size) === score
        ).length,
      }))
      .sort(
        (left, right) =>
          right.matches - left.matches ||
          Math.abs(left.size - byPosition.size) - Math.abs(right.size - byPosition.size) ||
          Math.abs(left.size - fallbackRoom) - Math.abs(right.size - fallbackRoom)
      );
    const roomSize = scoredCandidates[0]?.matches
      ? scoredCandidates[0].size
      : SCORE_TABLES[fallbackRoom]
        ? fallbackRoom
        : 10;
    if (match.tournament && SCORE_TABLES[byPosition.size] && byPosition.size === largestPosition) {
      for (const pair of scorePairs) {
        if (scoreForPosition(pair.position, byPosition.size) !== pair.score)
          throw new Error(
            `Race ${raceIndex + 1}: ${byPosition.get(pair.position)?.playerKey} in position ${pair.position} earns ${scoreForPosition(pair.position, byPosition.size)} in a ${byPosition.size}-player room.`
          );
      }
    }
    const hasCompleteExpectedRoom = byPosition.size >= fallbackRoom;
    return {
      raceNumber: raceIndex + 1,
      trackName: match.tracks?.[raceIndex] ?? "",
      roomSize,
      placements: Array.from({ length: roomSize }, (_, index) => byPosition.get(index + 1) ?? null),
      // Table Bot substitution rows can repeat a substitute's shared-slot scores before or after
      // that player actually raced. Only a full room for the match format proves those
      // positionless scores are substitution artifacts. A complete reduced room (for example,
      // nine finishers in a 5v5) can still have one or more genuine pre-race DC awards.
      unplacedResults: hasCompleteExpectedRoom && !match.tournament ? [] : unplacedResults,
      missingPlayerResults,
    };
  });
}

function gpGroups(scores: Array<number | null>): Array<Array<number | null>> {
  const result: Array<Array<number | null>> = [];
  for (let index = 0; index < scores.length; index += 4)
    result.push(scores.slice(index, index + 4));
  return result;
}

export function compileMatch(
  match: MatchJson,
  races: RaceDraft[],
  loadedNumbers?: MatchNumbers
): MatchJson {
  const normalizedMatch = normalizeMatchForEditor(match);
  const matchLabel = automaticMatchLabel(normalizedMatch, loadedNumbers);
  const specialResult =
    normalizedMatch.result_type === "free_win" || normalizedMatch.result_type === "mutual_tie";
  if (specialResult) {
    const teams = Object.fromEntries(
      Object.entries(normalizedMatch.teams ?? {}).map(([teamKey, team]) => {
        const tag = teamTag(teamKey, team);
        const color = teamColor(team);
        const winner =
          normalizedMatch.result_type === "free_win" &&
          (normalizedMatch.free_win_winner === teamKey || normalizedMatch.free_win_winner === tag);
        return [
          tag,
          {
            table_tag_str: `${tag} ${color}`,
            hex_color: color,
            total_score: winner ? 150 : 0,
            penalties: 0,
            players: {},
          },
        ];
      })
    );
    return {
      ...normalizedMatch,
      playoff_series_number: undefined,
      series_match_number: undefined,
      playoff_stage: undefined,
      playoff_format: undefined,
      best_of: undefined,
      races: undefined,
      gp_totals: undefined,
      race_roles: undefined,
      had_penalties: undefined,
      aggregate_awards: undefined,
      players: undefined,
      gp_scores: undefined,
      race_positions: undefined,
      race_scores: undefined,
      missing_player_scores: undefined,
      missing_player_results: undefined,
      penalties: undefined,
      match_type: normalizedMatch.tournament ? undefined : "regular",
      score_source: normalizedMatch.tournament ? undefined : "accounted",
      entry_mode: undefined,
      aggregate_scores: undefined,
      free_win_winner:
        normalizedMatch.result_type === "free_win" && normalizedMatch.free_win_winner
          ? teamTag(
              normalizedMatch.free_win_winner,
              normalizedMatch.teams?.[normalizedMatch.free_win_winner] ?? {}
            )
          : undefined,
      match_label: matchLabel,
      format: "5v5",
      title_str: "#title 0 races\n",
      races_played: 0,
      rxx: [],
      tracks: [],
      teams,
    };
  }
  if (normalizedMatch.score_source === "unaccounted") {
    const teams = Object.fromEntries(
      Object.entries(normalizedMatch.teams ?? {}).map(([key, team]) => {
        const tag = teamTag(key, team);
        const color = teamColor(team);
        return [tag, { ...team, table_tag_str: `${tag} ${color}`, hex_color: color }];
      })
    );
    return compileUnaccounted(
      { ...normalizedMatch, free_win_winner: undefined, teams },
      matchLabel
    );
  }
  const orderedRaces = [...races].sort((left, right) => left.raceNumber - right.raceNumber);
  const teams = Object.fromEntries(
    Object.entries(normalizedMatch.teams ?? {}).map(([teamKey, team]) => {
      const tag = teamTag(teamKey, team);
      const color = teamColor(team);
      const players = Object.fromEntries(
        Object.entries(team.players ?? {}).map(([friendCode, player]) => {
          const key = `${teamKey}::${friendCode}`;
          const positions = orderedRaces.map((race) => {
            const index = race.placements.findIndex((placement) => placement?.playerKey === key);
            return index >= 0 ? index + 1 : null;
          });
          const scores = positions.map((position, index) => {
            if (position) return scoreForPosition(position, orderedRaces[index].roomSize);
            return (
              orderedRaces[index].unplacedResults.find((result) => result.playerKey === key)
                ?.score ?? null
            );
          });
          const roles = orderedRaces.map(
            (race) =>
              race.placements.find((placement) => placement?.playerKey === key)?.role ??
              race.unplacedResults.find((result) => result.playerKey === key)?.role ??
              null
          );
          const total =
            scores.reduce<number>((sum, score) => sum + (score ?? 0), 0) - (player.penalties ?? 0);
          const played = positions
            .map((position, index) => (position ? index : -1))
            .filter((index) => index >= 0);
          const gpScores = gpGroups(scores);
          const gpTotals = gpScores.map((gp) =>
            gp.reduce<number>((sum, score) => sum + (score ?? 0), 0)
          );
          const name = player.table_name || player.lounge_name || player.mii_name || friendCode;
          return [
            friendCode,
            {
              ...player,
              table_str: `${name} ${gpTotals.join("|")}`,
              tag,
              total_score: total,
              had_penalties: (player.penalties ?? 0) !== 0,
              subbed_out: played.length > 0 && played[played.length - 1] < orderedRaces.length - 1,
              race_scores: scores,
              race_positions: positions,
              gp_scores: gpScores,
              race_roles: roles,
            },
          ];
        })
      );
      const gross = Object.values(players).reduce<number>(
        (sum, player) => sum + Number((player as MatchPlayerJson).total_score ?? 0),
        0
      );
      const missingPlayerScores = orderedRaces.map((race) => {
        const scores = race.missingPlayerResults
          .filter((result) => result.teamKey === teamKey)
          .map((result) => result.score);
        return scores.length ? scores.reduce((sum, score) => sum + score, 0) : null;
      });
      const missingPlayerTotal = missingPlayerScores.reduce<number>(
        (sum, score) => sum + (score ?? 0),
        0
      );
      const missingPlayerResults = orderedRaces.flatMap((race) =>
        race.missingPlayerResults
          .filter((result) => result.teamKey === teamKey)
          .map((result) => ({
            race_number: race.raceNumber,
            score: result.score,
            reason: result.reason,
          }))
      );
      const penalties = Number(team.penalties ?? 0);
      return [
        tag,
        {
          ...team,
          table_tag_str: `${tag} ${color}`,
          table_penalty_str: penalties ? `Penalty -${penalties}` : "",
          hex_color: color,
          total_score: gross + missingPlayerTotal - penalties,
          players,
          missing_player_scores: missingPlayerScores.some((score) => score !== null)
            ? missingPlayerScores
            : undefined,
          missing_player_results: missingPlayerResults.length ? missingPlayerResults : undefined,
        },
      ];
    })
  );
  return {
    ...normalizedMatch,
    free_win_winner: undefined,
    match_label: matchLabel,
    rxx: (normalizedMatch.rxx ?? []).map((code) => code.trim()).filter(Boolean),
    title_str: `#title ${orderedRaces.length} races\n`,
    races_played: orderedRaces.length,
    tracks: orderedRaces.map((race) => race.trackName),
    teams,
  };
}

export const blankMatch: MatchJson = {
  title_str: "#title 12 races\n",
  format: "5v5",
  races_played: 12,
  league: "ctc",
  season: "",
  division: "",
  match_label: "",
  result_type: "played",
  rxx: [""],
  tracks: Array(12).fill(""),
  review_notes: "",
  teams: {
    TeamA: { table_tag_str: "TeamA #4F8CFF", hex_color: "#4F8CFF", penalties: 0, players: {} },
    TeamB: { table_tag_str: "TeamB #F45D8C", hex_color: "#F45D8C", penalties: 0, players: {} },
  },
};
