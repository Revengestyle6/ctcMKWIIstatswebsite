import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { fetchJson } from "../../api";
import { DashboardShell } from "../../components/dashboard/DashboardPrimitives";
import { useLeague } from "../../context/LeagueContext";
import { Badge } from "../../features/tournament/Cards";
import {
  type CloseLink,
  type EventView,
  type Match,
  nameOf,
  type Stats,
  scopes,
} from "../../features/tournament/model";

export function ResultMetrics({ event: e }: { event: EventView }) {
  const { leaguePath } = useLeague();
  const endpoint = `/api/tournaments/${e.host}/${e.slug}`;
  const url: CloseLink = (path, filters) => leaguePath(`${path}?${new URLSearchParams(filters)}`);
  const { pathname, search } = useLocation();
  const query = new URLSearchParams(search);

  const stage = query.get("round") ?? "total";
  const minimum = query.get("minimum") ?? "2/3";
  const role = query.get("role") ?? "all";
  const navigate = useNavigate();
  const [snapshot, setSnapshot] = useState<{ key: string; data: Stats | null }>();

  const stageUrl = `${endpoint}/stats?${new URLSearchParams({ round: stage, minimum })}`;
  useEffect(() => {
    let active = true;
    fetchJson<Stats>(stageUrl)
      .then((data) => {
        if (active) setSnapshot({ key: stageUrl, data });
      })
      .catch(() => {
        if (active) setSnapshot({ key: stageUrl, data: null });
      });
    return () => {
      active = false;
    };
  }, [stageUrl]);
  const current = snapshot?.key === stageUrl ? snapshot.data : undefined;
  if (!current)
    return (
      <DashboardShell title={e.name} identity={<strong>{e.name}</strong>} controls={null}>
        <p role="status">
          {current === null ? "Results unavailable for this round." : "Loading results…"}
        </p>
      </DashboardShell>
    );
  const [route, subject] = pathname.split("/").slice(1);
  const section =
    (
      {
        stats: "players",
        "top-team-players": "players",
        standings: "players",
        "best-matchups": "teams",
      } as Record<string, string>
    )[route] ?? route;
  const id = Number(subject);
  const selectedTeam = query.get("team");
  const filters = { round: stage, minimum, role, ...(selectedTeam ? { team: selectedTeam } : {}) };
  function change(key: string, value: string) {
    navigate(url(pathname, { ...filters, [key]: value }));
  }
  const team = (key: number) => {
    const t = e.teams.find((t) => t.id === key);
    return t ? (
      <Link to={url(`/teams/${key}`, filters)}>
        <Badge logo={t.logo} /> {t.tag}
      </Link>
    ) : (
      "—"
    );
  };
  const player = (key: number, name: string) => (
    <Link to={url(`/players/${key}`, filters)}>{name}</Link>
  );
  const activeGames = new Set(current.races.map((r) => r.match));
  const matches = e.matches.filter((g) => activeGames.has(g.id));
  function summary(g: Match) {
    const [a, b] = Object.keys(g.scores).map(Number);
    return (
      <div key={g.id} className="flex flex-wrap items-center gap-3 border-b border-white/10 py-3">
        {team(a)}
        <Link className="font-bold" to={url("/matches", { match: String(g.id) })}>
          {g.scores[a]} – {g.scores[b]}
        </Link>
        {team(b)}
        <small>
          {nameOf(e, g.key)} · M{e.fixtures.find((f) => f.key === g.key)?.meeting ?? g.number} ·{" "}
          {g.count} races
        </small>
      </div>
    );
  }
  const missing = <p role="alert">No matching result in this competition.</p>;
  const people = current.players.filter(
    (p) =>
      p.role === role &&
      (route !== "top-team-players" || p.eligible) &&
      (!selectedTeam || p.team === Number(selectedTeam)) &&
      (!subject || (section === "teams" ? p.team : p.id) === id)
  );
  const title = subject
    ? section === "teams"
      ? e.teams.find((t) => t.id === id)?.name
      : section === "players"
        ? current.players.find((p) => p.id === id)?.name
        : section === "tracks"
          ? current.races.find((r) => r.trackId === id)?.track
          : null
    : ((
        {
          stats: "Player Statistics",
          "top-team-players": "Top Team Players",
          "best-matchups": "Best Matchups",
          tracks: "Track Analytics",
          standings: "Player results",
        } as Record<string, string>
      )[route] ?? section);
  if (!title)
    return (
      <DashboardShell title={e.name} identity={missing} controls={null}>
        <Link to={leaguePath("/")}>Home</Link>
      </DashboardShell>
    );
  const games = matches.filter(
    (m) =>
      (!selectedTeam || Number(selectedTeam) in m.scores) &&
      (!subject ||
        (section === "teams"
          ? id in m.scores
          : current.races.some(
              (r) =>
                r.match === m.id &&
                (section === "tracks" ? r.trackId === id : r.players.some((p) => p.id === id))
            )))
  );
  const rounds = { ...scopes(e), ...(e.series.length ? { playoffs: "Playoffs" } : {}) };
  const played = section === "teams" && subject ? games : [];
  const scoreLine = played.map((game) => {
    const opponent = Object.keys(game.scores)
      .map(Number)
      .find((t) => t !== id) as number;
    return game.scores[id] - game.scores[opponent];
  });
  const wins = scoreLine.filter((m) => m > 0).length;
  const draws = scoreLine.filter((m) => m === 0).length;
  const tracks = new Map<number, { name: string; count: number; points: number }>();
  for (const r of current.races) {
    if (section === "tracks" && subject && r.trackId !== id) continue;
    const active = r.players.filter(
      (p) =>
        (!selectedTeam || Number(selectedTeam) === p.team) &&
        (role === "all" || role === p.role) &&
        (!subject || section === "tracks" || (section === "teams" ? p.team : p.id) === id)
    );
    if (!active.length) continue;
    const row = tracks.get(r.trackId) ?? { name: r.track, count: 0, points: 0 };
    row.count++;
    row.points += active.reduce((n, p) => n + p.points, 0);
    tracks.set(r.trackId, row);
  }
  return (
    <DashboardShell
      title={title}
      identity={<h2 className="text-3xl font-bold capitalize">{title}</h2>}
      controls={
        <div className="flex flex-wrap items-center gap-3 text-sm [&_select]:min-h-10 [&_select]:rounded-md [&_select]:bg-white [&_select]:p-2 [&_select]:text-black">
          <label>
            Round{" "}
            <select value={stage} onChange={(ev) => change("round", ev.target.value)}>
              {Object.entries(rounds).map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {!subject && section !== "teams" && (
            <label>
              Team{" "}
              <select value={selectedTeam ?? ""} onChange={(ev) => change("team", ev.target.value)}>
                <option value="">All teams</option>
                {e.teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {route === "top-team-players" && (
            <label>
              Minimum participation{" "}
              <select value={minimum} onChange={(ev) => change("minimum", ev.target.value)}>
                <option value="2/3">⅔ of team races</option>
                <option value="1/2">½ of team races</option>
                <option value="0">Any</option>
              </select>
            </label>
          )}
          {(section !== "teams" || subject) && (
            <label>
              Role{" "}
              <select value={role} onChange={(ev) => change("role", ev.target.value)}>
                <option value="runner">Runner</option>
                <option value="bagger">Bagger</option>
                <option value="all">All roles</option>
              </select>
            </label>
          )}
        </div>
      }
    >
      {route === "best-matchups" && <MatchupRecords games={matches} team={team} />}
      {section === "teams" && subject && (
        <p className="my-4">
          {wins} wins · {draws} draws · {played.length - wins - draws} losses · Differential{" "}
          {scoreLine.reduce((sum, d) => sum + d, 0)}
        </p>
      )}
      {section === "teams" &&
        route !== "best-matchups" &&
        !subject &&
        e.teams.map((t) => (
          <p key={t.id} className="my-3">
            {team(t.id)} · {t.name} · {matches.filter((g) => t.id in g.scores).length} matches
          </p>
        ))}
      {section === "players" && subject && (
        <div className="my-5 flex flex-wrap gap-5">
          {people.map((row) => (
            <span key={row.team}>
              {team(row.team)} · {row.points} points · {row.races} races · {row.average.toFixed(2)}{" "}
              / GP
            </span>
          ))}
        </div>
      )}
      {((section === "players" && !subject) || (section === "teams" && subject)) && (
        <div className="overflow-auto">
          <table className="w-full min-w-max border-collapse text-left text-sm [&_td]:px-3 [&_th]:px-3 [&_td]:py-2 [&_th]:py-2">
            <thead className="league-accent-bg text-black">
              <tr>
                {["Player", "Team", "Races", "Team races", "Points", "Avg / GP"].map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {people.map((p) => (
                <tr className="border-b border-white/10 odd:bg-white/5" key={`${p.id}:${p.team}`}>
                  <th>{player(p.id, p.name)}</th>
                  <td>{team(p.team)}</td>
                  <td>{p.races}</td>
                  <td>{p.teamRaces}</td>
                  <td>{p.points}</td>
                  <td>{p.average.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {people.length === 0 && <p>No players in this round.</p>}
        </div>
      )}
      {(section === "tracks" || subject) && (
        <>
          <h2>Tracks</h2>
          <div className="overflow-auto">
            <table className="w-full min-w-max border-collapse text-left text-sm [&_td]:px-3 [&_th]:px-3 [&_td]:py-2 [&_th]:py-2">
              <thead className="league-accent-bg text-black">
                <tr>
                  <th>Track</th>
                  <th>Races</th>
                  <th>Points</th>
                </tr>
              </thead>
              <tbody>
                {Array.from(tracks).map(([key, row]) => (
                  <tr className="border-b border-white/10 odd:bg-white/5" key={key}>
                    <th>
                      <Link to={url(`/tracks/${key}`, filters)}>{row.name}</Link>
                    </th>
                    <td>{row.count}</td>
                    <td>{row.points}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {subject && (
        <>
          <h2>Results · {games.length}</h2>
          {games.map(summary)}
        </>
      )}
    </DashboardShell>
  );
}

function MatchupRecords({
  games,
  team,
}: {
  games: Match[];
  team: (id: number) => React.ReactNode;
}) {
  const records = new Map<
    string,
    { a: number; b: number; wins: number; losses: number; ties: number; margin: number }
  >();
  for (const game of games) {
    const [a, b] = Object.keys(game.scores)
      .map(Number)
      .sort((x, y) => x - y);
    const key = `${a}:${b}`;
    const row = records.get(key) ?? { a, b, wins: 0, losses: 0, ties: 0, margin: 0 };
    const delta = game.scores[a] - game.scores[b];
    if (delta > 0) row.wins++;
    else if (delta < 0) row.losses++;
    else row.ties++;
    row.margin += delta;
    records.set(key, row);
  }
  return (
    <div className="overflow-auto">
      <table className="w-full text-left text-sm [&_th]:p-3 [&_td]:p-3">
        <thead className="league-accent-bg text-black">
          <tr>
            <th>Team</th>
            <th>Opponent</th>
            <th>W</th>
            <th>D</th>
            <th>L</th>
            <th>+/−</th>
          </tr>
        </thead>
        <tbody>
          {Array.from(records)
            .sort((a, b) => Math.abs(b[1].margin) - Math.abs(a[1].margin))
            .map(([key, r]) => (
              <tr key={key} className="border-b border-white/10 odd:bg-white/5">
                <th>{team(r.a)}</th>
                <td>{team(r.b)}</td>
                <td>{r.wins}</td>
                <td>{r.ties}</td>
                <td>{r.losses}</td>
                <td>{r.margin}</td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}
