import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { TeamScope } from "../../api";
import { fetchJson, postJson } from "../../api";
import { useLeague } from "../../context/LeagueContext";
import { useAdminSession } from "../../hooks/useAdminSession";
import { blankMatch, type MatchJson, racesFromMatch } from "./matchJsonEditorModel";

type QueueOriginal = {
  match?: MatchJson;
  fingerprint: string;
  status: string;
  expires_at?: string;
  claimed_by_admin_user_id: number | null;
};
function readDraft(key: string) {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(key);
    if (raw === null) return {};
    const value: MatchJson = JSON.parse(raw);
    if (
      !value?.teams ||
      typeof value.teams !== "object" ||
      Array.isArray(value.teams) ||
      !Array.isArray(value.tracks) ||
      value.tracks.some((t) => typeof t !== "string") ||
      (value.races_played !== undefined && value.races_played !== value.tracks.length) ||
      Object.values(value.teams).some(
        (t) => !t || typeof t !== "object" || (t.players && typeof t.players !== "object")
      )
    )
      throw new Error();
    racesFromMatch(value);
    return { value };
  } catch {
    return { error: raw ?? "" };
  }
}
function recovery(key: string, raw: string) {
  return (
    <div className="relative z-10 p-6 text-white">
      Unable to read the saved draft.{" "}
      <a
        download="damaged-draft.json"
        href={`data:application/json;charset=utf-8,${encodeURIComponent(raw)}`}
      >
        Download saved data
      </a>
      <button
        type="button"
        onClick={() => {
          if (window.confirm("Discard this damaged draft?")) {
            try {
              sessionStorage.removeItem(key);
              location.reload();
            } catch {
              window.alert("Enable browser storage, then reload.");
            }
          }
        }}
      >
        Discard this draft
      </button>
    </div>
  );
}
type Correction = {
  slot: Slot;
  fingerprint: string;
  id: string;
  match: MatchJson;
  revision: number;
};
export type Slot = {
  roster?: {
    name: string;
    code: string;
    entry: number;
    player_id: number;
    registration_id: number;
  }[];
  key: string;
  round: string;
  number: number | null;
  teams: number[];
  blocked: string | null;
  pairing_id: number;
  start: string | null;
};
type Catalog = {
  logo?: string | null;
  accent?: string;
  name?: string;
  rounds?: Record<string, string>;
  id: number;
  host: string;
  event: string;
  revision: number;
  teams: { id: number; team_id: number; tag: string; name: string }[];
  slots: Slot[];
};
export type Fixture = {
  brand: { accent?: string; name: string; logo: string | null; home: string; exit: string };
  title: string;
  roundName: string;
  games?: Slot[];
  choose?: (key: string, content?: MatchJson) => void;
  eventId: number;
  slug: string;
  revision: number;
  controls?: React.ReactNode;
  slot: Slot;
  teams: TeamScope[];
  empty: MatchJson;
  correction?: Correction;
  initial: MatchJson;
  path: string;
  draft: string;
  review: string | null;
  submitted?: MatchJson;
  restored?: boolean;
  source?: string;
  host: string;
};

export function TournamentEntry({
  host,
  event,
  render,
}: {
  host: string;
  event: string;
  render: (fixture: Fixture) => React.ReactNode;
}) {
  const [params, setParams] = useSearchParams();
  const { leaguePath } = useLeague();
  const [catalog, setCatalog] = useState<Catalog>();
  const [error, setError] = useState("");
  const path = `/tournaments/${encodeURIComponent(host)}/${encodeURIComponent(event)}`;
  const review = params.get("review_submission");
  const { session, loading } = useAdminSession();
  const operator = session?.admin?.admin_user_id;
  const [original, setOriginal] = useState<QueueOriginal & { id: string }>();
  const [queueError, setQueueError] = useState("");
  useEffect(() => {
    if (!review || !operator) return;
    let active = true;
    setOriginal(undefined);
    setQueueError("");
    fetchJson<QueueOriginal>(`/api/admin${path}/review-submissions/${encodeURIComponent(review)}`)
      .then((value) => {
        if (active) setOriginal({ ...value, id: review });
      })
      .catch((e) => {
        if (active) setQueueError(String(e));
      });
    return () => {
      active = false;
    };
  }, [review, path, operator]);
  const correctionId = params.get("correct_result");
  const [correction, setCorrection] = useState<Correction>();
  const adminPath = `/api/admin${path}/matches`;
  useEffect(() => {
    if (!correctionId || !operator) return;
    let active = true;
    setCorrection(undefined);
    fetchJson<Correction>(`${adminPath}/${encodeURIComponent(correctionId)}`)
      .then((data) => {
        if (active) setCorrection({ ...data, id: correctionId });
      })
      .catch((err) => {
        if (active) setError(String(err));
      });
    return () => {
      active = false;
    };
  }, [adminPath, correctionId, operator]);
  useEffect(() => {
    let active = true;
    fetchJson<Catalog>(`/api${path}/entry`)
      .then((value) => {
        if (active) setCatalog(value);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [path]);
  if (error)
    return (
      <div className="relative z-10 p-5 text-white">
        {error}{" "}
        <button type="button" onClick={() => location.reload()}>
          Reload event
        </button>{" "}
        <Link to={leaguePath("/")}>Back to tournament</Link>
      </div>
    );
  if (!catalog) return <p className="p-8 text-white">{error || "Loading published draw…"}</p>;
  const teamsFor = (game?: Slot): TeamScope[] =>
    catalog.teams
      .filter((t) => !game || game.teams.includes(t.id))
      .map((t) => ({
        league: host,
        season: "",
        division: "",
        team_id: t.team_id,
        team_season_entry_id: t.id,
        display_name: t.name,
        canonical_name: t.name,
        clan_tag: t.tag,
        canonical_tag: t.tag,
        competition_status: "active",
        competition_status_note: null,
      }));
  const context = { eventId: catalog.id, slug: event, revision: catalog.revision };
  const title = catalog.name || event;
  const brand = {
    name: title,
    logo: catalog.logo ?? null,
    accent: catalog.accent,
    home: leaguePath("/"),
    exit: `/json-editor?league=${host}`,
  };
  const roundLabel = (round: string) =>
    round === "round_robin"
      ? "Group stage"
      : (catalog.rounds?.[round] ?? round.replaceAll("_", " "));
  const matchup = (game: Slot) =>
    game.teams.map((id) => catalog.teams.find((t) => t.id === id)?.tag ?? "TBD").join(" vs ");
  const label = (game: Slot) =>
    `${roundLabel(game.round)} · ${matchup(game)} · Match ${game.number}`;
  if ((correctionId || review) && loading) return <p>Loading administrator session…</p>;
  if ((correctionId || review) && !operator)
    return <p>Sign in and reopen this submission from the queue.</p>;
  if (correctionId) {
    if (!correction || correction.id !== correctionId)
      return <p>{error || "Loading archived document…"}</p>;
    const slot = correction.match.tournament as {
      host: string;
      event: string;
      id: number;
      key: string;
      number: number;
      round: string;
    };
    if (
      review ||
      slot.host !== host ||
      slot.event !== event ||
      slot.id !== catalog.id ||
      correction.revision !== catalog.revision
    )
      return (
        <p>
          Event changed.{" "}
          <button type="button" onClick={() => location.reload()}>
            Reload published draw
          </button>
        </p>
      );
    const draft = JSON.stringify([
      "correct",
      host,
      event,
      correctionId,
      correction.fingerprint,
      operator,
      catalog.revision,
    ]);
    const game = correction.slot;
    if (game.key !== slot.key || game.number !== slot.number)
      return <p>Reload the original pairing.</p>;
    const initial = {
      ...correction.match,
      scheduled_start: game.start ?? undefined,
      match_label: label(game),
      tournament: { ...slot, revision: catalog.revision },
    };
    const saved = readDraft(draft);
    if (saved.error !== undefined) return recovery(draft, saved.error);
    if (
      saved.value &&
      Object.entries(initial.tournament).some(
        ([k, v]) => (saved.value?.tournament as Record<string, unknown> | undefined)?.[k] !== v
      )
    )
      return recovery(draft, JSON.stringify(saved.value));
    return render({
      ...context,
      brand,
      path,
      draft,
      initial: saved.value ? { ...saved.value, scheduled_start: game.start ?? undefined } : initial,
      restored: !!saved.value,
      host,
      slot: game,
      teams: teamsFor(game),
      empty: initial,
      correction,
      title,
      roundName: roundLabel(game.round),

      review: null,
    });
  }
  if (catalog.host !== host || catalog.event !== event) return <p>Reopen the matching event.</p>;
  const requested = catalog.slots.find((g) => g.key === params.get("pairing"));
  const requestedRound = params.get("round");
  const round =
    (catalog.slots.some((g) => g.round === requestedRound) ? requestedRound : null) ||
    requested?.round ||
    (catalog.slots.find((s) => !s.blocked) ?? catalog.slots[0])?.round;
  if (!round)
    return (
      <section className="relative p-8 text-white">
        No matches have been published yet.{" "}
        <button type="button" onClick={() => location.reload()}>
          Reload published draw
        </button>
      </section>
    );
  const games = catalog.slots.filter((slot) => slot.round === round);
  const slot = games.find((game) => game.key === params.get("pairing"));
  const team = (id: number) => catalog.teams.find((t) => t.id === id);
  const select = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params);
    next.delete("tournament");
    next.set("event", event);
    next.delete("pairing");
    for (const [key, value] of Object.entries(changes)) next.set(key, value);
    setParams(next);
  };
  const controls = (
    <>
      <label className="text-sm font-semibold text-gray-200">
        Round
        <select
          className="mt-1 w-full rounded-md border border-white/20 bg-zinc-950 p-2 text-white"
          value={round}
          onChange={(e) => select({ round: e.target.value })}
        >
          {Array.from(new Set(catalog.slots.map((g) => g.round))).map((r) => (
            <option key={r} value={r}>
              {roundLabel(r)}
            </option>
          ))}
        </select>
      </label>
    </>
  );
  function unavailable(message: string) {
    return (
      <section className="relative z-10 p-6 text-white">
        <p>{message}</p>
        <button type="button" onClick={() => location.reload()}>
          Reload draw and submission
        </button>
        {" · "}
        <Link to={leaguePath("/admin/review-queue")}>Review queue and rejection</Link>
        {" · "}
        <Link to={leaguePath("/json-editor")}>Choose a current fixture</Link>
        {original?.match && (
          <details>
            <summary>Submitted JSON (read only)</summary>
            <pre className="whitespace-pre-wrap">{JSON.stringify(original.match, null, 2)}</pre>
          </details>
        )}
      </section>
    );
  }
  if (review) {
    if (queueError) return unavailable(queueError);
    if (!original || original.id !== review) return <p>Loading submitted JSON…</p>;
    if (
      !original.match ||
      !original.fingerprint ||
      (original.expires_at && Date.parse(original.expires_at) <= Date.now()) ||
      !["pending", "in_review"].includes(original.status) ||
      (original.claimed_by_admin_user_id && original.claimed_by_admin_user_id !== operator) ||
      !slot ||
      slot.blocked
    )
      return unavailable(slot?.blocked || "This submission or its slot is unavailable.");
  }
  const unassigned = JSON.stringify(["select", host, event, catalog.revision, round]);
  const pending = readDraft(unassigned);
  const identityFor = (game: Slot) => ({
    host,
    event,
    id: catalog.id,
    revision: catalog.revision,
    key: game.key,
    round: game.round,
    pairing_id: game.pairing_id,
    number: game.number,
  });
  const selection = {
    games,
    choose: (key: string, content?: MatchJson) => {
      if (!key) {
        try {
          sessionStorage.removeItem(unassigned);
        } catch {
          window.alert("Could not clear this selection.");
          return;
        }
        select({ round });
        return;
      }
      const game = games.find((g) => g.key === key && !g.blocked);
      if (content?.tournament && (content.tournament as { key: string }).key !== key) {
        window.alert(
          "Imported event results must keep the original pairing. Clear the import before switching games."
        );
        return;
      }
      if (!game) return;
      if (content) {
        const draft = JSON.stringify(["event", identityFor(game), review, game.teams]);
        const existing = readDraft(draft);
        if (existing.error !== undefined) {
          window.alert(
            "Your current edits are still in the unassigned round draft. Recover the game draft first."
          );
          select({ round, pairing: key });
          return;
        }
        if (
          existing.value &&
          !window.confirm(
            `Replace the saved draft for ${label(game)} (Race 1: ${existing.value.tracks?.[0] || "empty"}) with the current import and edits (Race 1: ${content.tracks?.[0] || "empty"})?`
          )
        ) {
          select({ round });
          return;
        }
        try {
          sessionStorage.setItem(
            draft,
            JSON.stringify({
              ...content,
              tournament: identityFor(game),
              scheduled_start: game.start ?? undefined,
              match_label: label(game),
            })
          );
          sessionStorage.removeItem(unassigned);
        } catch {
          window.alert("Could not store this import. Download the JSON to preserve it.");
          return;
        }
      }
      select({ round, pairing: key });
    },
    teams: teamsFor(),
    controls,
  };
  function editor(game: Slot) {
    if (!catalog) return null;
    const identity = identityFor(game);
    const draft = JSON.stringify([
      "event",
      identity,
      review,
      game.teams,
      ...(review ? [original?.fingerprint, operator] : []),
    ]);
    const saved = readDraft(draft);
    if (saved.error !== undefined) return recovery(draft, saved.error);
    const submitted = review ? original?.match : undefined;
    const stored = saved.value ?? submitted;
    if (submitted) {
      try {
        racesFromMatch(submitted);
      } catch (e) {
        return unavailable(`Review invalid submitted race data before proceeding. ${String(e)}`);
      }
    }
    for (const doc of [submitted, stored]) {
      if (!doc) continue;
      const identityData = doc.tournament as Record<string, unknown>;
      if (
        !identityData ||
        Object.entries(identity).some(([key, value]) => identityData[key] !== value)
      )
        return unavailable("This draft or submission belongs to another game or publication.");
    }
    const empty: MatchJson = {
      ...blankMatch,
      format: "5v5",
      league: undefined,
      season: undefined,
      division: undefined,
      tournament: identity,
      scheduled_start: game.start ?? undefined,
      match_label: label(game),
      teams: Object.fromEntries(
        game.teams.map((id, i) => {
          const side = team(id);
          if (!side) throw new Error("Reload the published teams.");
          return [
            side.tag,
            {
              hex_color: i ? "#F45D8C" : "#4F8CFF",
              players: {},
            },
          ];
        })
      ),
    };
    return render({
      ...context,
      brand,
      initial: stored
        ? { ...stored, scheduled_start: game.start ?? undefined, match_label: empty.match_label }
        : empty,
      submitted,
      source: original?.fingerprint,
      restored: !!saved.value,
      title,
      roundName: roundLabel(game.round),

      empty,
      slot: game,
      ...(review ? { teams: teamsFor(game) } : selection),
      path,
      draft,
      review,
      host,
    });
  }
  if (slot?.blocked) return unavailable(slot.blocked);
  if (params.has("pairing") && !slot)
    return unavailable("The selected game is no longer published in this round.");
  if (slot) return editor(slot);
  if (pending.error !== undefined) return recovery(unassigned, pending.error);
  if (pending.value?.tournament) {
    const target = pending.value.tournament as Record<string, unknown>;
    if (
      !games.some(
        (g) =>
          !g.blocked && Object.entries(identityFor(g)).every(([k, value]) => target[k] === value)
      )
    )
      return recovery(unassigned, JSON.stringify(pending.value));
  }
  const empty = {
    ...blankMatch,
    format: "5v5",
    league: undefined,
    season: undefined,
    division: undefined,
    teams: Object.fromEntries(
      Object.entries(blankMatch.teams ?? {}).map(([key, side]) => [
        key,
        { ...side, table_tag_str: `#${side.hex_color?.replace("#", "")}` },
      ])
    ),
  };
  return render({
    ...context,
    brand,
    initial: pending.value ?? empty,
    empty,
    title,
    roundName: roundLabel(round),
    ...selection,
    host,
    path,
    review: null,
    draft: unassigned,
    slot: {
      key: "",
      round,
      number: null,
      teams: [],
      blocked: games.some((g) => !g.blocked)
        ? "Choose both teams before submitting for review."
        : (games[0]?.blocked ?? "No published pairing is available in this round."),
      pairing_id: 0,
      start: null,
    },
  });
}

export function TournamentDraft({
  fixture,
  match,
  done,
  reason,
  onReasonChange,
}: {
  fixture: Fixture;
  match: MatchJson;
  done: boolean;
  reason: string;
  onReasonChange: (reason: string) => void;
}) {
  const { leaguePath } = useLeague();
  const [message, setMessage] = useState("");
  const current = JSON.stringify(match);
  const [busy, setBusy] = useState(false);
  const [withdrawn, setWithdrawn] = useState(false);
  useEffect(() => {
    try {
      if (done || withdrawn) {
        sessionStorage.removeItem(fixture.draft);
      } else if (
        !fixture.slot.blocked ||
        (match.result_type && match.result_type !== "played") ||
        Object.keys(match.teams ?? {}).some((k) => !["TeamA", "TeamB"].includes(k)) ||
        match.tracks?.some(Boolean) ||
        match.review_notes ||
        match.tournament ||
        Object.values(match.teams ?? {}).some((t) => Object.keys(t.players ?? {}).length)
      ) {
        sessionStorage.setItem(fixture.draft, current);
      }
    } catch {
      setMessage(
        done || withdrawn
          ? "Result saved. Unable to remove this browser draft."
          : "Browser storage is full. Download JSON to keep your edits."
      );
    }
  }, [current, fixture.draft, fixture.slot.blocked, done, withdrawn, match]);
  async function withdraw() {
    if (
      !fixture.correction ||
      !reason.trim() ||
      !window.confirm(
        "Withdraw this result and reopen the slot? Its archive and audit history will be kept."
      )
    )
      return;
    setBusy(true);
    try {
      await postJson(`/api/admin${fixture.path}/matches/${fixture.correction.id}/withdraw`, {
        expected_source_fingerprint: fixture.correction.fingerprint,
        reason,
      });
      setWithdrawn(true);
      try {
        sessionStorage.removeItem(fixture.draft);
      } catch {
        setMessage("Withdrawn. Browser draft cleanup failed.");
      }
      window.location.replace(leaguePath("/json-editor"));
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy(false);
    }
  }
  if (done)
    return (
      <a className="underline" href={leaguePath("/json-editor")}>
        Reload published fixtures
      </a>
    );
  if (withdrawn)
    return (
      <a className="underline" href={leaguePath("/json-editor")}>
        Result withdrawn. Reload current games
      </a>
    );
  if (!fixture.correction && !message) return null;
  return (
    <fieldset
      disabled={busy || done || withdrawn}
      className="mt-5 flex flex-wrap items-center gap-4 rounded-lg border border-white/10 bg-zinc-950/85 p-4"
    >
      {fixture.correction && (
        <>
          <Link to={leaguePath("/json-editor")}>Return to draw</Link>
          <input
            className="bg-zinc-800 p-2"
            aria-label="Correction reason"
            placeholder="Correction reason"
            value={reason}
            onChange={(e) => onReasonChange(e.target.value)}
          />
          <button
            type="button"
            disabled={!reason.trim()}
            className="text-red-300"
            onClick={() => void withdraw()}
          >
            Withdraw this result
          </button>
        </>
      )}
      {message && <span role="status">{message}</span>}
    </fieldset>
  );
}
