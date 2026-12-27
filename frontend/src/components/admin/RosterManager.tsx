import { useEffect, useState } from "react";

import { fetchJson, postJson } from "../../api";

type Target = {
  id: number;
  season: { code: string; name: string };
  division: { code: string; name: string };
  display_name: string;
  clan_tag: string;
};

type Player = { player_id: number; friend_code?: string | null };
type Registration = Player & {
  canonical_name: string | null;
  active: boolean;
  registered: boolean;
  appearances: number;
};
type Preview = {
  input: string;
  player_id: number | null;
  friend_code: string | null;
  name: string | null;
  status: string;
};
type Candidate = { id: number; label: string; secondary: string | null };
type Result = {
  changed: number[];
  unchanged: number[];
  rejected: { player_id: number; reason: string }[];
  players: Registration[];
};

const input =
  "min-h-10 w-full rounded border border-white/20 bg-black/60 px-3 text-white league-focus-ring";
const button =
  "rounded border border-white/25 px-3 py-2 text-sm font-bold hover:bg-white/10 disabled:opacity-40 league-focus-ring";
const primary =
  "rounded bg-amber-200 px-4 py-2 font-bold text-black hover:bg-amber-100 disabled:opacity-40 league-focus-ring";
const statuses: Record<string, string> = {
  add: "Ready",
  reinstate: "Reinstate",
  registered: "Already on roster",
  duplicate: "Duplicate player",
  unknown: "Unknown code",
  invalid: "Invalid format",
};

function message(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Could not update the roster.";
}

function PlayerSearch({ add, disabled }: { add: (player: Candidate) => void; disabled: boolean }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Candidate[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    const term = query.trim();
    if (term.length < 2) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      fetchJson<Candidate[]>("/api/admin/aliases/players", { query: term, limit: 8 })
        .then((rows) => {
          if (!cancelled) setResults(rows);
        })
        .catch((caught) => {
          if (!cancelled) setError(message(caught));
        });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);
  return (
    <div>
      <label className="block text-sm font-bold">
        Find a player
        <input
          type="search"
          className={`${input} mt-2`}
          placeholder="Name, alias or friend code"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setResults([]);
            setError("");
          }}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      {results.map((player) => (
        <div
          key={player.id}
          className="flex items-center justify-between gap-2 border-b border-white/10 py-2 text-sm"
        >
          <span className="break-words">
            {player.label} · #{player.id} <span className="text-gray-400">{player.secondary}</span>
          </span>
          <button type="button" className={button} onClick={() => add(player)} disabled={disabled}>
            Add
          </button>
        </div>
      ))}
    </div>
  );
}

export default function RosterManager({ league, entry }: { league: string; entry: Target }) {
  const { id, season, division } = entry;
  const path = `/api/admin/competition-setup/team-season-entries/${id}/roster`;
  const scope = { league, season: season.code, division: division.code };
  const [players, setPlayers] = useState<Registration[] | null>(null);
  const [codes, setCodes] = useState("");
  const [preview, setPreview] = useState<Preview[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [newCode, setNewCode] = useState("");
  const [name, setName] = useState("");
  const [searchKey, setSearchKey] = useState(0);
  useEffect(() => {
    if (retry > 0) setError("");
    let cancelled = false;
    fetchJson<{ players: Registration[] }>(path, {
      league,
      season: season.code,
      division: division.code,
    })
      .then((data) => {
        if (!cancelled) setPlayers(data.players);
      })
      .catch((caught) => {
        if (!cancelled) setError(message(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [path, league, season.code, division.code, retry]);
  const resetPreview = () => {
    setPreview([]);
    setSelected([]);
    setNewCode("");
    setName("");
  };
  async function review() {
    setBusy(true);
    setError("");
    setNotice("");
    resetPreview();
    try {
      const result = await postJson<{ rows: Preview[] }>(`${path}/preview`, { ...scope, codes });
      setPreview(result.rows);
      setSelected(
        result.rows.flatMap((row, i) =>
          row.status === "add" || row.status === "reinstate" ? [i] : []
        )
      );
    } catch (caught) {
      setError(message(caught));
    } finally {
      setBusy(false);
    }
  }
  async function change(action: "add" | "remove", members: Player[]) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await postJson<Result>(path, { ...scope, action, members });
      setPlayers(result.players);
      resetPreview();
      setSearchKey((key) => key + 1);
      setNotice(
        `${result.changed.length} ${action === "add" ? "added" : "removed"} · ${result.unchanged.length} unchanged · ${result.rejected.length} rejected`
      );
      if (result.rejected.length)
        setError(result.rejected.map((row) => `#${row.player_id}: ${row.reason}`).join(" · "));
    } catch (caught) {
      setError(message(caught));
    } finally {
      setBusy(false);
    }
  }
  async function createPlayer() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const player = await postJson<{ name: string; id: number }>("/api/admin/aliases/players", {
        canonical_name: name.trim(),
        friend_code: newCode,
      });
      resetPreview();
      setNotice(
        `Registered ${player.name} (#${player.id}) in the player directory. Preview the codes again to add them to this team.`
      );
    } catch (caught) {
      setError(message(caught));
    } finally {
      setBusy(false);
    }
  }
  const active = players?.filter((row) => row.active).length ?? 0;
  return (
    <section
      aria-label="Team roster"
      className="mt-4 rounded-lg border border-amber-200/30 bg-zinc-950/90 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-amber-200">
            {league.toUpperCase()} · {season.name} · {division.name}
          </p>
          <h4 className="text-xl font-bold">
            {entry.clan_tag} · {entry.display_name}
          </h4>
        </div>
        {players && (
          <span className="text-sm text-gray-300">
            {active} active · {players.length - active} former
          </span>
        )}
      </div>
      {notice && (
        <p role="status" className="mt-3 text-sm text-green-200">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-300">
          {error}
        </p>
      )}
      {!players ? (
        error ? (
          <button
            type="button"
            className={button}
            onClick={() => {
              setRetry(retry + 1);
            }}
          >
            Retry
          </button>
        ) : (
          <p role="status">Loading roster…</p>
        )
      ) : (
        <div className="mt-4 grid gap-5 lg:grid-cols-2">
          <div>
            <p className="font-bold">Roster</p>
            {!players.length && (
              <p className="mt-2 text-sm text-gray-400">No registered players yet.</p>
            )}
            {players.map((player) => (
              <div
                key={player.player_id}
                className="flex items-center justify-between gap-2 border-b border-white/10 py-2"
              >
                <div className="min-w-0">
                  <p className="break-words font-semibold">
                    {player.canonical_name || `Player #${player.player_id}`}{" "}
                    <span className="text-sm font-normal text-gray-400">{player.friend_code}</span>
                  </p>
                  <p className="text-xs text-gray-400">
                    {player.active
                      ? player.registered
                        ? "Registered"
                        : "From matches"
                      : "Former member"}{" "}
                    ·{" "}
                    {player.appearances
                      ? `${player.appearances} ${player.appearances === 1 ? "appearance" : "appearances"}`
                      : "Awaiting debut"}
                  </p>
                </div>
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() => {
                    if (
                      player.active &&
                      !window.confirm(
                        `Remove ${player.canonical_name || player.friend_code} from ${entry.display_name}? Recorded appearances are preserved.`
                      )
                    )
                      return;
                    void change(player.active ? "remove" : "add", [
                      { player_id: player.player_id },
                    ]);
                  }}
                >
                  {player.active ? "Remove" : "Reinstate"}
                </button>
              </div>
            ))}
          </div>
          <div className="min-w-0 space-y-4">
            <PlayerSearch
              key={searchKey}
              disabled={busy}
              add={(player) => void change("add", [{ player_id: player.id }])}
            />
            <label className="block text-sm font-bold">
              Bulk register by friend code
              <textarea
                className={`${input} mt-2 py-2 font-mono text-sm`}
                rows={4}
                placeholder={"0000-0000-0000\n1111-1111-1111"}
                value={codes}
                disabled={busy}
                onChange={(event) => {
                  setCodes(event.target.value);
                  resetPreview();
                  setNotice("");
                  setError("");
                }}
              />
            </label>
            <p className="text-xs text-gray-400">
              Paste up to 100 codes separated by spaces, commas, or new lines. Hyphens are optional.
            </p>
            <button
              type="button"
              disabled={busy || !codes.trim()}
              className={button}
              onClick={() => void review()}
            >
              Preview codes
            </button>
            {preview.length > 0 && (
              <div>
                {preview.map((row, index) => {
                  const eligible = row.status === "add" || row.status === "reinstate";
                  return (
                    <div
                      key={index}
                      className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 py-2 text-sm"
                    >
                      <label className="flex min-w-0 items-center gap-2">
                        <input
                          type="checkbox"
                          className="accent-amber-300"
                          disabled={busy || !eligible}
                          checked={selected.includes(index)}
                          onChange={() =>
                            setSelected((current) =>
                              current.includes(index)
                                ? current.filter((i) => i !== index)
                                : [...current, index]
                            )
                          }
                        />
                        <span className="break-all">
                          {row.name || (row.player_id ? `Player #${row.player_id}` : "")}{" "}
                          {row.friend_code || row.input}
                        </span>
                      </label>
                      {row.status === "unknown" && row.friend_code ? (
                        <button
                          className={button}
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setNewCode(row.friend_code ?? "");
                            setName("");
                          }}
                        >
                          Register new player
                        </button>
                      ) : (
                        <span className={eligible ? "text-green-200" : "text-gray-300"}>
                          {statuses[row.status] ?? row.status}
                        </span>
                      )}
                    </div>
                  );
                })}
                <button
                  type="button"
                  className={`${primary} mt-3`}
                  disabled={!selected.length || busy || !!newCode}
                  onClick={() =>
                    void change(
                      "add",
                      selected.flatMap((i) => {
                        const row = preview[i];
                        return row.player_id
                          ? [{ player_id: row.player_id, friend_code: row.friend_code }]
                          : [];
                      })
                    )
                  }
                >
                  Add selected ({selected.length})
                </button>
              </div>
            )}
            {newCode && (
              <form
                className="space-y-3 rounded border border-white/20 p-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  void createPlayer();
                }}
              >
                <p className="font-bold">Register a new player · {newCode}</p>
                <p className="text-xs text-gray-300">
                  Search for an existing player first. If this is another code for an existing
                  player, link it in Players under Alias Management, then preview again.
                </p>
                <label className="block text-sm">
                  Canonical name
                  <input
                    className={input}
                    required
                    maxLength={100}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>
                <div className="flex flex-wrap gap-2">
                  <button className={primary} type="submit" disabled={busy || !name.trim()}>
                    Create player
                  </button>
                  <button
                    type="button"
                    className={button}
                    disabled={busy}
                    onClick={() => setNewCode("")}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
