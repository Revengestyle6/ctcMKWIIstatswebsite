import { useState } from "react";
import type { Fixture, ScheduleDocument, ScheduleTeam } from "./scheduleTypes";

const controlClass =
  "min-w-0 max-w-full rounded border border-white/20 bg-zinc-900 px-1.5 py-1 text-xs text-white";

export default function AddHistoricalFixture({
  draft,
  index,
  teams,
  onAdd,
}: {
  draft: ScheduleDocument;
  index: number;
  teams: ScheduleTeam[];
  onAdd: (fixtures: Fixture[]) => void;
}) {
  const [selectedNumber, setSelectedNumber] = useState<number | null>(null);
  const [first, setFirst] = useState<number | null>(null);
  const [second, setSecond] = useState<number | null>(null);
  const single = draft.format === "single_round_robin";
  const crossConference = draft.format === "conferences" && index % 2 === 1;
  const paired = !single && !crossConference;
  const firstNumber = single ? index + 1 : index * 2 + 1;
  const number = selectedNumber ?? firstNumber;
  const numbers = paired ? [firstNumber, firstNumber + 1] : [number];
  const week = draft.weeks[index];
  const taken = new Set([
    ...week.fixtures
      .filter((fixture) => numbers.includes(fixture.number))
      .flatMap((fixture) => fixture.teams),
    ...week.byes.map((bye) => bye.entry),
  ]);
  const available = teams.filter((team) => !taken.has(team.id));
  const home = available.find((team) => team.id === first);
  const opponents = home
    ? available.filter((team) => {
        if (team.id === home.id) return false;
        if (
          draft.format === "conferences" &&
          (team.conference_id !== home.conference_id) !== crossConference
        )
          return false;
        return !draft.weeks.some((week) =>
          week.fixtures.some(
            (fixture) => fixture.teams.includes(team.id) && fixture.teams.includes(home.id)
          )
        );
      })
    : [];
  const away = opponents.find((team) => team.id === second);
  // A cross-conference week may still have openings in its other numbered round.
  if (!crossConference && available.length < 2) return null;
  if (
    crossConference &&
    [firstNumber, firstNumber + 1].every(
      (slot) =>
        week.fixtures.filter((fixture) => fixture.number === slot).length * 2 >= teams.length
    )
  )
    return null;

  return (
    <details className="border-t border-white/10 px-2 py-1.5 text-xs">
      <summary className="cursor-pointer font-semibold league-accent-text">
        Add verified fixture
      </summary>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        {crossConference ? (
          <select
            aria-label="Fixture number"
            className={controlClass}
            value={number}
            onChange={(event) => {
              setSelectedNumber(Number(event.target.value));
              setFirst(null);
              setSecond(null);
            }}
          >
            {[firstNumber, firstNumber + 1].map((slot) => (
              <option key={slot} value={slot}>
                M{slot}
              </option>
            ))}
          </select>
        ) : null}
        <select
          aria-label="First team"
          className={controlClass}
          value={home?.id ?? ""}
          onChange={(event) => {
            setFirst(Number(event.target.value) || null);
            setSecond(null);
          }}
        >
          <option value="">First team</option>
          {available.map((team) => (
            <option key={team.id} value={team.id}>
              {team.name || team.tag}
            </option>
          ))}
        </select>
        <select
          aria-label="Opponent"
          className={controlClass}
          value={away?.id ?? ""}
          onChange={(event) => setSecond(Number(event.target.value) || null)}
        >
          <option value="">Opponent</option>
          {opponents.map((team) => (
            <option key={team.id} value={team.id}>
              {team.name || team.tag}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={`${controlClass} font-semibold disabled:opacity-40`}
          disabled={!home || !away}
          onClick={() => {
            if (!home || !away) return;
            const ids = [home.id, away.id].sort((a, b) => a - b);
            onAdd(
              numbers.map((slot) => ({
                id: [slot, ...ids].join("-"),
                number: slot,
                teams: [home.id, away.id],
                sides_known: false,
                evidence: "verified",
              }))
            );
            setFirst(null);
            setSecond(null);
          }}
        >
          Add
        </button>
      </div>
    </details>
  );
}
