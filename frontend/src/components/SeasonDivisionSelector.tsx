import type React from "react";
import { type DivisionOption, formatDivisionName, type SeasonOption } from "../api";
import { useLeague } from "../context/LeagueContext";

interface SeasonDivisionSelectorProps {
  season: string;
  division: string;
  seasons: SeasonOption[];
  divisions: DivisionOption[];
  disabled?: boolean;
  onSeasonChange: (season: string) => void;
  onDivisionChange: (division: string) => void;
  className?: string;
  leagueOnly?: boolean;
  compact?: boolean;
  children?: React.ReactNode;
}

export default function SeasonDivisionSelector({
  season,
  division,
  seasons,
  divisions,
  disabled = false,
  onSeasonChange,
  onDivisionChange,
  className = "",
  leagueOnly = false,
  compact = false,
  children,
}: SeasonDivisionSelectorProps): React.JSX.Element {
  const layout = compact
    ? `grid grid-cols-2 gap-2 ${children ? "sm:grid-cols-3" : ""}`
    : "flex flex-col gap-4 sm:flex-row";
  const labelClass = `mb-1 block font-semibold ${compact ? "text-xs" : ""}`;
  const selectClass = `rounded-md border border-gray-400 bg-white text-black focus:outline-none focus:ring-2 focus:ring-blue-500 ${compact ? "w-full min-w-0 px-2 py-1.5 text-sm" : "min-w-40 px-4 py-2"}`;
  if (useLeague().tournament && !leagueOnly) return <div>{children}</div>;
  return (
    <div className={`${layout} ${className}`}>
      <div className={compact ? "min-w-0" : undefined}>
        <label htmlFor="season-selector" className={labelClass}>
          Season
        </label>
        <select
          id="season-selector"
          className={selectClass}
          value={season}
          onChange={(event) => onSeasonChange(event.target.value)}
          disabled={disabled || seasons.length === 0}
        >
          {seasons.map((option) => (
            <option key={option.season} value={option.season}>
              {option.name || option.season.toUpperCase()}
            </option>
          ))}
        </select>
      </div>

      <div className={compact ? "min-w-0" : undefined}>
        <label htmlFor="division-selector" className={labelClass}>
          Division
        </label>
        <select
          id="division-selector"
          className={selectClass}
          value={division}
          onChange={(event) => onDivisionChange(event.target.value)}
          disabled={disabled || divisions.length === 0}
        >
          {divisions.map((option) => (
            <option key={option.division} value={option.division}>
              {formatDivisionName(option)}
            </option>
          ))}
        </select>
      </div>
      {children}
    </div>
  );
}
