import type { ScorecardMatch } from "../match-history/matchHistoryViews";
import type { MatchJson } from "./matchJsonEditorModel";

export function draftMatchScorecard(compiled: MatchJson): ScorecardMatch {
  const trackNames = compiled.tracks ?? [];
  let raceCount = 0;
  trackNames.forEach((name, index) => {
    if (name.trim()) raceCount = index + 1;
  });

  const projected = Object.entries(compiled.teams ?? {}).map(([tag, team]) => {
    const missingScores = team.missing_player_scores ?? [];
    const reasons: string[][] = Array.from({ length: trackNames.length }, () => []);
    for (const award of team.missing_player_results ?? []) {
      reasons[award.race_number - 1]?.push(award.reason);
    }
    const players = Object.entries(team.players ?? {}).map(([friendCode, player]) => ({
      friend_code: friendCode,
      flag: player.flag,
      name: String(player.table_name || player.lounge_name || player.mii_name || friendCode),
      total: player.total_score ?? 0,
      penalties: player.penalties ?? 0,
      scores: player.race_scores ?? [],
      positions: player.race_positions ?? [],
      aggregate_scores: player.aggregate_scores,
    }));
    players.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
    const raceTotals = trackNames.map((_, index) => {
      const missingScore = missingScores[index];
      let total = missingScore ?? 0;
      let hasResult = missingScore != null;
      for (const player of players) {
        const score = player.scores[index];
        total += score ?? 0;
        hasResult ||= score != null || player.positions[index] != null;
      }
      if (hasResult) raceCount = Math.max(raceCount, index + 1);
      return total;
    });
    return {
      raceTotals,
      team: {
        tag,
        name: "",
        hex_color: team.hex_color ?? "",
        team_penalties: team.penalties ?? 0,
        final_score: team.total_score ?? 0,
        aggregate_awards: team.aggregate_awards,
        missing_player: {
          scores: missingScores,
          reasons,
          total: missingScores.reduce<number>((sum, score) => sum + (score ?? 0), 0),
        },
        players,
      },
    };
  });
  projected.sort((a, b) => b.team.final_score - a.team.final_score);

  const tracks = trackNames.slice(0, raceCount).map((name, index) => ({
    race_number: index + 1,
    name: name.trim() || "Track pending",
    raw_name: name,
  }));
  const [firstTeam, secondTeam] = projected;
  let runningDifferential = 0;
  const differential =
    firstTeam && secondTeam
      ? tracks.map((_, index) => {
          runningDifferential += firstTeam.raceTotals[index] - secondTeam.raceTotals[index];
          return runningDifferential;
        })
      : [];

  return {
    score_source: compiled.score_source,
    entry_mode: compiled.entry_mode,
    races_played:
      compiled.score_source === "unaccounted" ? (compiled.races_played ?? 0) : raceCount,
    tracks,
    teams: projected.map(({ team }) => team),
    differential,
  };
}
