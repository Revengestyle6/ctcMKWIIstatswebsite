import React from "react";
import { Link } from "react-router-dom";
import type { CompetitionStatus } from "../../api";
import { useLeague } from "../../context/LeagueContext";
import type { AggregateAward, AggregateScore } from "../match-editor/unaccountedMatchModel";
import { UnaccountedScorecard } from "./UnaccountedScorecard";

export type MatchSummary = {
  score_source?: "accounted" | "unaccounted";
  entry_mode?: "gp" | "totals" | null;
  match_id: number;
  match_type: "regular" | "playoff";
  result_type: "played" | "free_win" | "mutual_tie";
  match_number: number | null;
  playoff_series_id: number | null;
  series_match_number: number | null;
  playoff_stage: "semifinals" | "finals" | null;
  playoff_series_number: number | null;
  playoff_semifinal_series_count: number | null;
  label: string;
  races: number;
  teams: string;
  scores: string;
  team_statuses: Array<CompetitionStatus>;
  import_status: string;
  review_notes: string | null;
  last_update_at?: string | null;
};

export type Track = {
  race_number: number;
  name: string;
  raw_name: string;
};

export type MatchPlayer = {
  aggregate_scores?: AggregateScore[];
  player_id: number;
  name: string;
  friend_code: string;
  flag?: string | null;
  total: number;
  penalties: number;
  subbed_out: boolean;
  scores: Array<number | null>;
  positions: Array<number | null>;
  roles: string[];
};

export type MatchTeam = {
  aggregate_awards?: AggregateAward[];
  team_id: number;
  tag: string;
  name: string;
  competition_status: CompetitionStatus;
  competition_status_note: string | null;
  hex_color: string;
  raw_total_score: number;
  team_penalties: number;
  final_score: number;
  penalty: {
    points: number;
    notes: string;
  };
  missing_player: {
    scores: Array<number | null>;
    reasons: string[][];
    total: number;
  };
  players: MatchPlayer[];
};

export type MatchDetail = {
  score_source?: "accounted" | "unaccounted";
  entry_mode?: "gp" | "totals" | null;
  match_id: number;
  league: string;
  match_type: "regular" | "playoff";
  result_type: "played" | "free_win" | "mutual_tie";
  season: string;
  division: string;
  match_number: number | null;
  playoff_series_id: number | null;
  series_match_number: number | null;
  playoff_stage: "semifinals" | "finals" | null;
  playoff_series_number: number | null;
  playoff_semifinal_series_count: number | null;
  label: string;
  format: string | null;
  races_played: number;
  import_status: string;
  review_notes: string | null;
  tracks: Track[];
  teams: MatchTeam[];
  differential: number[];
};

type ScorecardPlayer = Pick<
  MatchPlayer,
  | "aggregate_scores"
  | "name"
  | "friend_code"
  | "flag"
  | "total"
  | "penalties"
  | "scores"
  | "positions"
> & { player_id?: number };
type ScorecardTeam = Pick<
  MatchTeam,
  | "aggregate_awards"
  | "tag"
  | "name"
  | "hex_color"
  | "team_penalties"
  | "final_score"
  | "missing_player"
> & { team_id?: number; players: ScorecardPlayer[] };

export type ScorecardMatch = Pick<
  MatchDetail,
  "score_source" | "entry_mode" | "races_played" | "tracks" | "differential"
> & { teams: ScorecardTeam[] };

export type TableMode = "traditional" | "vertical";
export type ChartMode = "cumulative" | "perRace";
export type TeamColors = Record<number, string>;
export type ScoreColumn = {
  key: string;
  label: string;
  indexes: number[];
};

export function playoffSeriesAbbreviation(
  stage: "semifinals" | "finals" | null,
  seriesNumber: number | null,
  semifinalSeriesCount: number | null
): string {
  if (stage === "finals") return "GF";
  if (stage === "semifinals" && semifinalSeriesCount === 1) return "SF";
  if (stage === "semifinals" && seriesNumber) return `SF${seriesNumber}`;
  return "";
}

export function matchRoundLabel(
  match: Pick<
    MatchSummary,
    | "match_type"
    | "match_number"
    | "playoff_stage"
    | "playoff_series_number"
    | "playoff_semifinal_series_count"
    | "series_match_number"
  >
): string {
  if (match.match_type === "regular") return match.match_number ? `M${match.match_number}` : "";
  const series = playoffSeriesAbbreviation(
    match.playoff_stage,
    match.playoff_series_number,
    match.playoff_semifinal_series_count
  );
  return series && match.series_match_number ? `${series} M${match.series_match_number}` : series;
}

function scoreValue(score: number | null): string {
  return score === null || score === undefined ? "-" : String(score);
}

function signedValue(value: number | null | undefined): string {
  if (value === null || value === undefined) return "-";
  return value > 0 ? `+${value}` : String(value);
}

function diffTextClass(value: number | null | undefined): string {
  if (value === null || value === undefined || value === 0) return "text-gray-300";
  return value > 0 ? "text-emerald-300" : "text-rose-300";
}

function medalLabel(index: number): string {
  if (index === 0) return "1st";
  if (index === 1) return "2nd";
  if (index === 2) return "3rd";
  return `${index + 1}th`;
}

function medalTextClass(place: number | null): string {
  if (place === 1) return "text-[#FFE66D] drop-shadow-[0_0_5px_rgba(255,215,0,0.75)]";
  if (place === 2) return "text-[#E5F0FF] drop-shadow-[0_0_5px_rgba(147,197,253,0.8)]";
  if (place === 3) return "text-[#F6A04D] drop-shadow-[0_0_5px_rgba(246,160,77,0.7)]";
  return "text-white";
}

function teamShade(hexColor: string, fallback: string): string {
  return hexColor || fallback;
}

export function teamColor(
  team: Pick<ScorecardTeam, "team_id" | "hex_color">,
  teamColors: TeamColors,
  fallback: string
): string {
  const override = team.team_id === undefined ? undefined : teamColors[team.team_id];
  return override || teamShade(team.hex_color, fallback);
}

export function normalizeHexColor(value: string): string | null {
  const cleaned = value.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) return `#${cleaned.toUpperCase()}`;
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return `#${cleaned
      .split("")
      .map((char) => char + char)
      .join("")
      .toUpperCase()}`;
  }
  return null;
}

function scoreColumnValue(player: ScorecardPlayer, column: ScoreColumn): number | null {
  return scoreArrayColumnValue(player.scores, column);
}

function scoreArrayColumnValue(values: Array<number | null>, column: ScoreColumn): number | null {
  const scores = column.indexes
    .map((index) => values[index])
    .filter((score): score is number => score !== null && score !== undefined);
  if (scores.length === 0) return null;
  return scores.reduce((sum, score) => sum + score, 0);
}

function columnHasDisconnectedResult(player: ScorecardPlayer, column: ScoreColumn): boolean {
  return column.indexes.some(
    (index) =>
      player.scores[index] !== null &&
      player.scores[index] !== undefined &&
      (player.positions[index] === null || player.positions[index] === undefined)
  );
}

function raceResultClass(
  score: number | null | undefined,
  position: number | null | undefined
): string {
  if (score !== null && score !== undefined && (position === null || position === undefined)) {
    return "text-amber-300";
  }
  return racePositionClass(position);
}

function raceResultValue(
  score: number | null | undefined,
  position: number | null | undefined
): string {
  if (score !== null && score !== undefined && (position === null || position === undefined)) {
    return `DC ${score}`;
  }
  return scoreValue(score ?? null);
}

function hasMissingPlayerResults(team: ScorecardTeam): boolean {
  return team.missing_player.scores.some((score) => score !== null && score !== undefined);
}

function missingReasonTitle(team: ScorecardTeam, indexes: number[]): string {
  const labels: Record<string, string> = {
    short_roster: "Started short",
    unreplaced_disconnect: "Disconnect/substitution not replaced",
    unknown: "Missing player",
  };
  return Array.from(new Set(indexes.flatMap((index) => team.missing_player.reasons[index] ?? [])))
    .map((reason) => labels[reason] ?? reason)
    .join(", ");
}

function groupedScoreClass(
  match: ScorecardMatch,
  column: ScoreColumn,
  value: number | null
): string {
  if (value === null || value === undefined) return "text-gray-500";
  const distinctScores = Array.from(
    new Set(
      match.teams
        .flatMap((team) => team.players)
        .map((player) => scoreColumnValue(player, column))
        .filter((score): score is number => score !== null && score !== undefined)
    )
  ).sort((a, b) => b - a);
  const place = distinctScores.indexOf(value) + 1;
  return medalTextClass(place || null);
}

function racePositionClass(position: number | null | undefined): string {
  if (position === null || position === undefined) return "text-gray-500";
  return medalTextClass(position);
}

function buildScoreColumns(match: ScorecardMatch, groupByGp: boolean): ScoreColumn[] {
  if (!groupByGp) {
    return match.tracks.map((track, index) => ({
      key: `race-${track.race_number}`,
      label: `R${track.race_number}`,
      indexes: [index],
    }));
  }

  const columns: ScoreColumn[] = [];
  for (let index = 0; index < match.tracks.length; index += 4) {
    const gpTracks = match.tracks.slice(index, index + 4);
    if (gpTracks.length === 0) continue;
    const firstRace = gpTracks[0].race_number;
    const lastRace = gpTracks[gpTracks.length - 1].race_number;
    columns.push({
      key: `gp-${columns.length + 1}`,
      label: `GP${columns.length + 1} (${firstRace}-${lastRace})`,
      indexes: gpTracks.map((_, offset) => index + offset),
    });
  }
  return columns;
}

function diffChartScale(
  values: number[],
  adjustedValues: number[]
): { maxAbs: number; guides: number[] } {
  const observedMax = Math.max(
    1,
    ...values.map((value) => Math.abs(value)),
    ...adjustedValues.map((value) => Math.abs(value))
  );
  const maxAbs = Math.max(6, observedMax * 1.12);
  const step = Math.max(10, Math.ceil(maxAbs / 500) * 10);
  const guides = Number.isFinite(maxAbs)
    ? Array.from({ length: Math.floor(maxAbs / step) }, (_, index) => (index + 1) * step)
    : [];
  return { maxAbs, guides };
}

function chartDifferentialValues(values: number[], chartMode: ChartMode): number[] {
  if (chartMode === "cumulative") return values;
  return values.map((value, index) => (index === 0 ? value : value - values[index - 1]));
}

function DifferentialLineChart({
  values,
  teams,
  chartMode,
  finalDifferential,
}: {
  values: number[];
  teams: ScorecardTeam[];
  chartMode: ChartMode;
  finalDifferential: number;
}): React.JSX.Element {
  const width = 840;
  const height = 166;
  const paddingX = 8;
  const paddingY = 28;
  const penaltyOffset =
    chartMode === "cumulative" && teams.length >= 2
      ? teams[1].team_penalties - teams[0].team_penalties
      : 0;
  const adjustedValues = values.map((value) => value + penaltyOffset);
  const hasNetPenalties = penaltyOffset !== 0;
  const { maxAbs, guides } = diffChartScale(values, adjustedValues);
  const yForValue = (value: number) => height / 2 - (value / maxAbs) * (height / 2 - paddingY);
  const makePoints = (series: number[]) =>
    series.map((value, index) => {
      const x =
        values.length <= 1
          ? width / 2
          : paddingX + (index * (width - paddingX * 2)) / (values.length - 1);
      const y = yForValue(value);
      return `${x},${y}`;
    });
  const points = makePoints(values);
  const penaltyPoints = makePoints(adjustedValues);
  const positiveTeam = teams[0]?.tag || "Team 1";
  const negativeTeam = teams[1]?.tag || "Team 2";

  return (
    <div className="rounded-md border border-white/10 bg-black/40 p-3">
      <div className="mb-2 flex items-center justify-between text-xs uppercase tracking-wide text-gray-300">
        <span>{chartMode === "cumulative" ? "Race differential" : "Per-race differential"}</span>
        <span>
          Final {finalDifferential > 0 ? "+" : ""}
          {finalDifferential}
        </span>
      </div>
      <svg
        aria-label="Match score differential chart"
        viewBox={`0 0 ${width} ${height}`}
        className="h-40 w-full"
        role="img"
      >
        {guides.flatMap((value) => [
          <line
            key={`positive-${value}`}
            x1={paddingX}
            y1={yForValue(value)}
            x2={width - paddingX}
            y2={yForValue(value)}
            stroke="rgba(255,255,255,.16)"
            strokeDasharray="4 6"
          />,
          <line
            key={`negative-${value}`}
            x1={paddingX}
            y1={yForValue(-value)}
            x2={width - paddingX}
            y2={yForValue(-value)}
            stroke="rgba(255,255,255,.16)"
            strokeDasharray="4 6"
          />,
        ])}
        <line
          x1={paddingX}
          y1={height / 2}
          x2={width - paddingX}
          y2={height / 2}
          stroke="rgba(255,255,255,.35)"
        />
        <text
          x={paddingX}
          y={18}
          fontSize="18"
          fontWeight="700"
          fill="rgba(255,255,255,.82)"
          style={{ textTransform: "none" }}
        >
          {positiveTeam}
        </text>
        <text
          x={paddingX}
          y={height - 4}
          fontSize="18"
          fontWeight="700"
          fill="rgba(255,255,255,.82)"
          style={{ textTransform: "none" }}
        >
          {negativeTeam}
        </text>
        <polyline
          points={points.join(" ")}
          fill="none"
          stroke="#60a5fa"
          strokeWidth="4"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        {hasNetPenalties && (
          <polyline
            points={penaltyPoints.join(" ")}
            fill="none"
            stroke="#f87171"
            strokeWidth="3"
            strokeDasharray="6 6"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )}
        {values.map((value, index) => {
          const [x, y] = points[index].split(",").map(Number);
          return (
            <g key={index}>
              <circle cx={x} cy={y} r="4" fill="#dbeafe" />
              <text
                x={x}
                y={value >= 0 ? y - 8 : y + 18}
                textAnchor="middle"
                fontSize="11"
                fill="white"
              >
                {value > 0 ? `+${value}` : value}
              </text>
            </g>
          );
        })}
      </svg>
      {hasNetPenalties && (
        <div className="mt-2 flex items-center gap-2 text-xs text-rose-200">
          <span className="inline-block h-px w-8 border-t-2 border-dashed border-rose-300" />
          <span>
            Penalty adjusted net: {penaltyOffset > 0 ? "+" : ""}
            {penaltyOffset}
          </span>
        </div>
      )}
    </div>
  );
}

export function TrackList({ tracks }: { tracks: Track[] }): React.JSX.Element {
  const gps: Track[][] = [];
  for (let index = 0; index < tracks.length; index += 4) {
    gps.push(tracks.slice(index, index + 4));
  }

  return (
    <div className="rounded-md border border-white/10 bg-black/45 p-4">
      <h2 className="mb-3 text-lg font-semibold text-white">Tracks</h2>
      <div className="grid gap-3 text-sm text-gray-200 sm:grid-cols-2 lg:grid-cols-3">
        {gps.map((gpTracks, gpIndex) => (
          <ol key={gpIndex} className="space-y-2">
            {gpTracks.map((track) => (
              <li key={track.race_number} className="flex gap-2 rounded bg-white/5 px-3 py-2">
                <span className="font-semibold text-blue-300">R{track.race_number}</span>
                <span>{track.name}</span>
              </li>
            ))}
          </ol>
        ))}
      </div>
    </div>
  );
}

function ScorecardLink({
  section,
  id,
  name,
  className,
  linkClassName,
  title,
}: {
  section: "players" | "teams";
  id?: number;
  name: string;
  className?: string;
  linkClassName?: string;
  title?: string;
}): React.JSX.Element {
  const { leaguePath } = useLeague();
  return id === undefined ? (
    <span className={className} title={title}>
      {name}
    </span>
  ) : (
    <Link
      to={leaguePath(`/${section}/${id}`)}
      className={[className, linkClassName].filter(Boolean).join(" ")}
      title={title}
    >
      {name}
    </Link>
  );
}

function VerticalPlayerHeader({
  player,
  rank,
}: {
  player: ScorecardPlayer;
  rank: number;
}): React.JSX.Element {
  return (
    <th className="h-16 w-[4.5rem] min-w-[4.5rem] max-w-[4.5rem] px-1 pb-2 pt-1 text-center align-top">
      <span className="mt-0.5 block text-[10px] font-semibold text-blue-300">
        {medalLabel(rank - 1)}
      </span>
      <ScorecardLink
        section="players"
        id={player.player_id}
        name={player.name}
        className="flex h-10 w-full items-center justify-center break-words text-center text-[11px] font-semibold leading-tight text-gray-100"
        title={player.name}
      />
    </th>
  );
}

export function TraditionalTable({
  match,
  groupByGp,
  teamColors,
  chartMode,
}: {
  match: ScorecardMatch;
  groupByGp: boolean;
  teamColors: TeamColors;
  chartMode: ChartMode;
}): React.JSX.Element {
  if (match.score_source === "unaccounted")
    return <UnaccountedScorecard match={match} teamColors={teamColors} />;
  const columns = buildScoreColumns(match, groupByGp);
  const chartValues = chartDifferentialValues(match.differential, chartMode);
  const chartFinalPenaltyOffset =
    match.teams.length >= 2 ? match.teams[1].team_penalties - match.teams[0].team_penalties : 0;
  const chartFinalDifferential = (match.differential.at(-1) ?? 0) + chartFinalPenaltyOffset;
  const raceColumnClass = groupByGp ? "w-28 min-w-28 max-w-28" : "w-12 min-w-12 max-w-12";
  const counterpartDiff = (teamIndex: number, playerIndex: number): number | null => {
    const team = match.teams[teamIndex];
    const opponent = match.teams[teamIndex === 0 ? 1 : 0];
    const player = team?.players[playerIndex];
    const counterpart = opponent?.players[playerIndex];
    if (!player || !counterpart) return null;
    return player.total - counterpart.total;
  };
  const teamDiff = (teamIndex: number): number | null => {
    const team = match.teams[teamIndex];
    const opponent = match.teams[teamIndex === 0 ? 1 : 0];
    if (!team || !opponent) return null;
    return team.final_score - opponent.final_score;
  };

  return (
    <div className="space-y-5">
      <div className="overflow-x-auto rounded-md border border-white/10 bg-black/70">
        <table className="min-w-[980px] w-full table-fixed border-collapse text-sm">
          <thead>
            <tr className="bg-black/80 text-gray-200">
              <th className="sticky left-0 z-10 w-56 bg-black/90 px-3 py-3 text-left">
                Team / Player
              </th>
              {columns.map((column) => (
                <th
                  key={column.key}
                  className={`${raceColumnClass} border-l border-white/10 px-2 py-3 text-center`}
                >
                  {column.label}
                </th>
              ))}
              <th className="w-20 border-l border-white/20 px-3 py-3 text-center">Total</th>
              <th className="w-16 px-3 py-3 text-center">Diff</th>
            </tr>
          </thead>
          <tbody>
            {match.teams.map((team, teamIndex) => {
              const color = teamColor(team, teamColors, teamIndex === 0 ? "#1d4ed8" : "#be185d");
              return (
                <React.Fragment key={team.team_id ?? team.tag}>
                  <tr style={{ backgroundColor: `${color}80` }}>
                    <td
                      className="sticky left-0 z-10 px-3 py-3 text-[1.6rem] font-bold leading-none text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.95)]"
                      style={{
                        background: `linear-gradient(rgba(0,0,0,.28), rgba(0,0,0,.28)), ${color}`,
                      }}
                    >
                      <ScorecardLink
                        section="teams"
                        id={team.team_id}
                        name={team.tag}
                        linkClassName="hover:text-blue-100"
                      />
                    </td>
                    <td colSpan={columns.length} className="px-3 py-3 text-white">
                      <ScorecardLink
                        section="teams"
                        id={team.team_id}
                        name={team.name}
                        linkClassName="hover:text-blue-100"
                      />
                      {team.team_penalties ? (
                        <span className="ml-3 text-sm text-rose-100">
                          Penalty -{team.team_penalties}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-3 py-3 text-center text-2xl font-bold text-white">
                      {team.final_score}
                    </td>
                    <td
                      className={`px-3 py-3 text-center text-sm font-bold ${diffTextClass(teamDiff(teamIndex))}`}
                    >
                      {signedValue(teamDiff(teamIndex))}
                    </td>
                  </tr>
                  {team.players.map((player, playerIndex) => {
                    const playerDiff = counterpartDiff(teamIndex, playerIndex);
                    return (
                      <tr
                        key={player.player_id ?? player.friend_code}
                        className={playerIndex % 2 === 0 ? "bg-white/5" : "bg-white/[.025]"}
                      >
                        <th className="sticky left-0 z-10 bg-zinc-950 px-3 py-2 text-left font-semibold text-white">
                          <span className="mr-2 text-xs text-blue-300">
                            {medalLabel(playerIndex)}
                          </span>
                          <ScorecardLink
                            section="players"
                            id={player.player_id}
                            name={player.name}
                            linkClassName="hover:text-blue-200"
                          />
                        </th>
                        {columns.map((column) => {
                          const value = scoreColumnValue(player, column);
                          const hasDisconnectedResult = columnHasDisconnectedResult(player, column);
                          const textClass = groupByGp
                            ? groupedScoreClass(match, column, value)
                            : raceResultClass(
                                player.scores[column.indexes[0]],
                                player.positions[column.indexes[0]]
                              );
                          return (
                            <td
                              key={column.key}
                              title={
                                groupByGp && hasDisconnectedResult
                                  ? "Includes disconnection points without a placement"
                                  : undefined
                              }
                              className={`${raceColumnClass} border-l border-white/10 px-2 py-2 text-center text-[1.05rem] font-semibold ${textClass}`}
                            >
                              {groupByGp ? (
                                <>
                                  {scoreValue(value)}
                                  {hasDisconnectedResult && (
                                    <span className="ml-1 text-[10px] font-bold text-amber-300">
                                      DC
                                    </span>
                                  )}
                                </>
                              ) : (
                                raceResultValue(
                                  player.scores[column.indexes[0]],
                                  player.positions[column.indexes[0]]
                                )
                              )}
                            </td>
                          );
                        })}
                        <td className="border-l border-white/20 px-3 py-2 text-center text-lg font-bold text-white">
                          {player.total}
                        </td>
                        <td
                          className={`px-3 py-2 text-center text-sm font-bold ${diffTextClass(playerDiff)}`}
                        >
                          {signedValue(playerDiff)}
                        </td>
                      </tr>
                    );
                  })}
                  {hasMissingPlayerResults(team) && (
                    <tr className="bg-amber-950/20">
                      <th className="sticky left-0 z-10 bg-zinc-950 px-3 py-2 text-left font-semibold text-amber-200">
                        Missing player
                      </th>
                      {columns.map((column) => {
                        const value = scoreArrayColumnValue(team.missing_player.scores, column);
                        return (
                          <td
                            key={column.key}
                            title={missingReasonTitle(team, column.indexes)}
                            className={`${raceColumnClass} border-l border-white/10 px-2 py-2 text-center text-[1.05rem] font-semibold text-amber-300`}
                          >
                            {scoreValue(value)}
                          </td>
                        );
                      })}
                      <td className="border-l border-white/20 px-3 py-2 text-center text-lg font-bold text-amber-200">
                        {team.missing_player.total}
                      </td>
                      <td className="px-3 py-2 text-center text-gray-500">-</td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <DifferentialLineChart
        values={chartValues}
        teams={match.teams}
        chartMode={chartMode}
        finalDifferential={chartFinalDifferential}
      />
    </div>
  );
}

function VerticalDifferentialChart({
  values,
  leftTeam,
  rightTeam,
  chartMode,
}: {
  values: number[];
  leftTeam: ScorecardTeam;
  rightTeam: ScorecardTeam;
  chartMode: ChartMode;
}): React.JSX.Element {
  const width = 224;
  const rowHeight = 40;
  const height = Math.max(140, values.length * rowHeight);
  const paddingX = 6;
  const paddingY = rowHeight / 2;
  const penaltyOffset =
    chartMode === "cumulative" ? rightTeam.team_penalties - leftTeam.team_penalties : 0;
  const adjustedValues = values.map((value) => value + penaltyOffset);
  const hasNetPenalties = penaltyOffset !== 0;
  const { maxAbs, guides } = diffChartScale(values, adjustedValues);
  const xForValue = (value: number) => width / 2 - (value / maxAbs) * (width / 2 - paddingX);
  const makePoints = (series: number[]) =>
    series.map((value, index) => {
      const x = xForValue(value);
      const y =
        values.length <= 1
          ? height / 2
          : paddingY + (index * (height - paddingY * 2)) / (values.length - 1);
      return `${x},${y}`;
    });
  const points = makePoints(values);
  const penaltyPoints = makePoints(adjustedValues);

  return (
    <div className="flex min-w-56 flex-col items-center">
      <div className="mb-1 grid w-full grid-cols-3 px-2 text-xs font-bold tracking-wide text-gray-200">
        <span className="truncate text-left">{leftTeam.tag}</span>
        <span className="text-center">0</span>
        <span className="truncate text-right">{rightTeam.tag}</span>
      </div>
      <svg
        aria-label="Vertical match score differential chart"
        viewBox={`0 0 ${width} ${height}`}
        className="w-56 overflow-visible"
        style={{ height }}
        role="img"
      >
        {guides.flatMap((value) => [
          <line
            key={`left-${value}`}
            x1={xForValue(value)}
            y1={paddingY}
            x2={xForValue(value)}
            y2={height - paddingY}
            stroke="rgba(255,255,255,.16)"
            strokeDasharray="4 6"
          />,
          <line
            key={`right-${value}`}
            x1={xForValue(-value)}
            y1={paddingY}
            x2={xForValue(-value)}
            y2={height - paddingY}
            stroke="rgba(255,255,255,.16)"
            strokeDasharray="4 6"
          />,
        ])}
        <line
          x1={width / 2}
          y1={paddingY}
          x2={width / 2}
          y2={height - paddingY}
          stroke="rgba(255,255,255,.35)"
        />
        <polyline
          points={points.join(" ")}
          fill="none"
          stroke="#60a5fa"
          strokeWidth="4"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        {hasNetPenalties && (
          <polyline
            points={penaltyPoints.join(" ")}
            fill="none"
            stroke="#f87171"
            strokeWidth="3"
            strokeDasharray="6 6"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )}
        {values.map((value, index) => {
          const [x, y] = points[index].split(",").map(Number);
          const nearLeftEdge = x < 28;
          const nearRightEdge = x > width - 28;
          const labelAnchor = nearLeftEdge
            ? "start"
            : nearRightEdge
              ? "end"
              : value > 0
                ? "end"
                : value < 0
                  ? "start"
                  : "middle";
          const labelX = nearLeftEdge
            ? x + 7
            : nearRightEdge
              ? x - 7
              : value > 0
                ? x - 7
                : value < 0
                  ? x + 7
                  : x;
          return (
            <g key={index}>
              <circle cx={x} cy={y} r="4" fill="#dbeafe" />
              <text x={labelX} y={y + 4} textAnchor={labelAnchor} fontSize="10" fill="white">
                {value > 0 ? `+${value}` : value}
              </text>
            </g>
          );
        })}
      </svg>
      {hasNetPenalties && (
        <div className="mt-1 flex items-center gap-1 text-[10px] text-rose-200">
          <span className="inline-block h-px w-5 border-t-2 border-dashed border-rose-300" />
          <span>
            {penaltyOffset > 0 ? "+" : ""}
            {penaltyOffset}
          </span>
        </div>
      )}
    </div>
  );
}

export function VerticalScorecard({
  match,
  teamColors,
  chartMode,
}: {
  match: ScorecardMatch;
  teamColors: TeamColors;
  chartMode: ChartMode;
}): React.JSX.Element {
  if (match.score_source === "unaccounted")
    return <UnaccountedScorecard match={match} teamColors={teamColors} />;
  const leftTeam = match.teams[0];
  const rightTeam = match.teams[1];
  if (!leftTeam || !rightTeam)
    return <p className="text-gray-300">Match table requires two teams.</p>;

  const leftPlayers = [...leftTeam.players].sort((a, b) => b.total - a.total);
  const rightPlayers = [...rightTeam.players].sort((a, b) => b.total - a.total);
  const leftHasMissing = hasMissingPlayerResults(leftTeam);
  const rightHasMissing = hasMissingPlayerResults(rightTeam);
  const leftColumnCount = leftPlayers.length + (leftHasMissing ? 1 : 0);
  const rightColumnCount = rightPlayers.length + (rightHasMissing ? 1 : 0);
  const finalDiff = leftTeam.final_score - rightTeam.final_score;
  const leftColor = teamColor(leftTeam, teamColors, "#1d4ed8");
  const rightColor = teamColor(rightTeam, teamColors, "#be185d");
  const chartValues = chartDifferentialValues(match.differential, chartMode);
  const leftPlayerDiff = (playerIndex: number): number | null => {
    const player = leftPlayers[playerIndex];
    const counterpart = rightPlayers[playerIndex];
    if (!player || !counterpart) return null;
    return player.total - counterpart.total;
  };
  const rightPlayerDiff = (playerIndex: number): number | null => {
    const player = rightPlayers[playerIndex];
    const counterpart = leftPlayers[playerIndex];
    if (!player || !counterpart) return null;
    return player.total - counterpart.total;
  };

  return (
    <div className="overflow-x-auto rounded-md border border-white/10 bg-black/70">
      <table className="min-w-[1100px] w-full border-collapse text-sm">
        <thead>
          <tr className="bg-black/80 text-white">
            <th className="px-3 py-3 text-left">Track</th>
            <th
              colSpan={leftColumnCount}
              className="px-3 py-3 text-center text-[1.6rem] font-bold leading-none"
              style={{ backgroundColor: `${leftColor}aa` }}
            >
              <ScorecardLink
                section="teams"
                id={leftTeam.team_id}
                name={leftTeam.tag}
                linkClassName="hover:text-blue-100"
              />
            </th>
            <th className="px-3 py-3 text-center">Diff</th>
            <th
              colSpan={rightColumnCount}
              className="px-3 py-3 text-center text-[1.6rem] font-bold leading-none"
              style={{ backgroundColor: `${rightColor}aa` }}
            >
              <ScorecardLink
                section="teams"
                id={rightTeam.team_id}
                name={rightTeam.tag}
                linkClassName="hover:text-blue-100"
              />
            </th>
          </tr>
          <tr className="bg-zinc-950 text-xs text-gray-200">
            <th className="px-3 py-2"></th>
            {leftPlayers.map((player, playerIndex) => (
              <VerticalPlayerHeader
                key={player.player_id ?? player.friend_code}
                player={player}
                rank={playerIndex + 1}
              />
            ))}
            {leftHasMissing && (
              <th className="w-[4.5rem] min-w-[4.5rem] max-w-[4.5rem] border-l border-amber-300/20 px-1 py-2 text-center text-[11px] font-semibold leading-tight text-amber-200">
                Missing
              </th>
            )}
            <th className="px-2 py-2"></th>
            {rightHasMissing && (
              <th className="w-[4.5rem] min-w-[4.5rem] max-w-[4.5rem] border-l border-amber-300/20 px-1 py-2 text-center text-[11px] font-semibold leading-tight text-amber-200">
                Missing
              </th>
            )}
            {rightPlayers.map((player, playerIndex) => (
              <VerticalPlayerHeader
                key={player.player_id ?? player.friend_code}
                player={player}
                rank={playerIndex + 1}
              />
            ))}
          </tr>
        </thead>
        <tbody>
          {match.tracks.map((track, raceIndex) => (
            <tr key={track.race_number}>
              <th className="max-w-56 px-3 py-2 text-left text-[15px] font-semibold text-gray-100">
                <span className="mr-2 text-blue-300">R{track.race_number}</span>
                {track.name}
              </th>
              {leftPlayers.map((player, playerIndex) => (
                <td
                  key={player.player_id ?? player.friend_code}
                  className={`w-[4.5rem] min-w-[4.5rem] max-w-[4.5rem] border-l border-white/10 px-2 py-2 text-center text-[1.05rem] font-semibold ${raceResultClass(player.scores[raceIndex], player.positions[raceIndex])} ${playerIndex % 2 === 0 ? "bg-white/5" : "bg-white/[.025]"}`}
                >
                  {raceResultValue(player.scores[raceIndex], player.positions[raceIndex])}
                </td>
              ))}
              {leftHasMissing && (
                <td
                  title={missingReasonTitle(leftTeam, [raceIndex])}
                  className="w-[4.5rem] min-w-[4.5rem] max-w-[4.5rem] border-l border-amber-300/20 bg-amber-950/20 px-2 py-2 text-center text-[1.05rem] font-semibold text-amber-300"
                >
                  {scoreValue(leftTeam.missing_player.scores[raceIndex])}
                </td>
              )}
              {raceIndex === 0 && (
                <td
                  rowSpan={match.tracks.length}
                  className="w-56 min-w-56 border-x border-white/20 bg-black/25 px-1 py-1 align-top"
                >
                  <VerticalDifferentialChart
                    values={chartValues}
                    leftTeam={leftTeam}
                    rightTeam={rightTeam}
                    chartMode={chartMode}
                  />
                </td>
              )}
              {rightHasMissing && (
                <td
                  title={missingReasonTitle(rightTeam, [raceIndex])}
                  className="w-[4.5rem] min-w-[4.5rem] max-w-[4.5rem] border-l border-amber-300/20 bg-amber-950/20 px-2 py-2 text-center text-[1.05rem] font-semibold text-amber-300"
                >
                  {scoreValue(rightTeam.missing_player.scores[raceIndex])}
                </td>
              )}
              {rightPlayers.map((player, playerIndex) => (
                <td
                  key={player.player_id ?? player.friend_code}
                  className={`w-[4.5rem] min-w-[4.5rem] max-w-[4.5rem] border-l border-white/10 px-2 py-2 text-center text-[1.05rem] font-semibold ${raceResultClass(player.scores[raceIndex], player.positions[raceIndex])} ${playerIndex % 2 === 0 ? "bg-white/5" : "bg-white/[.025]"}`}
                >
                  {raceResultValue(player.scores[raceIndex], player.positions[raceIndex])}
                </td>
              ))}
            </tr>
          ))}
          <tr className="bg-black/90 text-white">
            <th className="px-3 py-3 text-left">Final</th>
            {leftPlayers.map((player) => (
              <td
                key={player.player_id ?? player.friend_code}
                className="px-2 py-3 text-center font-bold"
              >
                {player.total}
              </td>
            ))}
            {leftHasMissing && (
              <td className="px-2 py-3 text-center font-bold text-amber-200">
                {leftTeam.missing_player.total}
              </td>
            )}
            <td className="px-2 py-3 text-center font-bold">{signedValue(finalDiff)}</td>
            {rightHasMissing && (
              <td className="px-2 py-3 text-center font-bold text-amber-200">
                {rightTeam.missing_player.total}
              </td>
            )}
            {rightPlayers.map((player) => (
              <td
                key={player.player_id ?? player.friend_code}
                className="px-2 py-3 text-center font-bold"
              >
                {player.total}
              </td>
            ))}
          </tr>
          <tr className="bg-black/85 text-white">
            <th className="px-3 py-2.5 text-left text-xs uppercase tracking-wide text-gray-300">
              Player diff
            </th>
            {leftPlayers.map((player, playerIndex) => {
              const diff = leftPlayerDiff(playerIndex);
              return (
                <td
                  key={player.player_id ?? player.friend_code}
                  className={`px-2 py-2.5 text-center text-sm font-bold ${diffTextClass(diff)}`}
                >
                  {signedValue(diff)}
                </td>
              );
            })}
            {leftHasMissing && <td className="px-2 py-2.5 text-center text-gray-500">-</td>}
            <td className="px-2 py-2.5"></td>
            {rightHasMissing && <td className="px-2 py-2.5 text-center text-gray-500">-</td>}
            {rightPlayers.map((player, playerIndex) => {
              const diff = rightPlayerDiff(playerIndex);
              return (
                <td
                  key={player.player_id ?? player.friend_code}
                  className={`px-2 py-2.5 text-center text-sm font-bold ${diffTextClass(diff)}`}
                >
                  {signedValue(diff)}
                </td>
              );
            })}
          </tr>
          <tr className="bg-black/80 text-white">
            <th className="px-3 py-2.5 text-left">Team total</th>
            <td colSpan={leftColumnCount} className="px-3 py-2.5 text-center text-2xl font-bold">
              {leftTeam.final_score}
              <span className={`ml-3 text-sm ${diffTextClass(finalDiff)}`}>
                {signedValue(finalDiff)}
              </span>
            </td>
            <td className="px-3 py-2.5"></td>
            <td colSpan={rightColumnCount} className="px-3 py-2.5 text-center text-2xl font-bold">
              {rightTeam.final_score}
              <span className={`ml-3 text-sm ${diffTextClass(-finalDiff)}`}>
                {signedValue(-finalDiff)}
              </span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
