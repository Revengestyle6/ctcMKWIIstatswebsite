import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { TeamScope } from "../../api";
import { fetchJson, patchJson, postJson } from "../../api";
import { useLeague } from "../../context/LeagueContext";
import { blankMatch, type MatchJson } from "./matchJsonEditorModel";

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
  const correctionId = params.get("correct_result");
  const [correction, setCorrection] = useState<Correction>();
  const adminPath = `/api/admin${path}/matches`;
  useEffect(() => {
    if (!correctionId) return;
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
  }, [adminPath, correctionId]);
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
        {error} <Link to={leaguePath("/")}>Back to tournament</Link>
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
      return <p>Reload the event.</p>;
    const draft = JSON.stringify([
      "correct",
      host,
      event,
      correctionId,
      correction.fingerprint,
      catalog.revision,
    ]);
    const game = correction.slot;
    if (game.key !== slot.key || game.number !== slot.number)
      return <p>Reload the original pairing.</p>;
    const initial = {
      ...correction.match,
      match_label: label(game),
      tournament: { ...slot, revision: catalog.revision },
    };
    const saved = sessionStorage.getItem(draft);
    return render({
      ...context,
      brand,
      path,
      draft,
      initial: saved ? JSON.parse(saved) : initial,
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
  const round =
    params.get("round") ||
    requested?.round ||
    (catalog.slots.find((s) => !s.blocked) ?? catalog.slots[0])?.round;
  if (!round) return <p className="p-8 text-white">No matches have been published yet.</p>;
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
  if (review && (!slot || slot.blocked))
    return <p>Submission unavailable. Reopen the review queue.</p>;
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
        select({ round });
        return;
      }
      const game = games.find((g) => g.key === key && !g.blocked);
      if (!game) return;
      if (content) {
        const draft = JSON.stringify(["event", identityFor(game), review, game.teams]);
        if (!sessionStorage.getItem(draft))
          sessionStorage.setItem(
            draft,
            JSON.stringify({
              ...content,
              tournament: identityFor(game),
              scheduled_start: game.start ?? undefined,
              match_label: label(game),
            })
          );
      }
      select({ round, pairing: key });
    },
    teams: teamsFor(),
    controls,
  };
  function editor(game: Slot) {
    if (!catalog) return null;
    const identity = identityFor(game);
    const draft = JSON.stringify(["event", identity, review, game.teams]);
    const saved = sessionStorage.getItem(draft);
    const queued = review ? sessionStorage.getItem(`event-review:${review}`) : null;
    if (review) {
      const candidate = queued && JSON.parse(queued);
      if (!candidate || Object.entries(identity).some(([k, v]) => candidate.tournament?.[k] !== v))
        return <p>Submission is stale. Reopen the matching queue document.</p>;
    }
    const stored = saved ?? queued;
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
      initial: stored ? { ...JSON.parse(stored), match_label: empty.match_label } : empty,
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
  if (slot && !slot.blocked) return editor(slot);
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
    initial: empty,
    empty,
    title,
    roundName: roundLabel(round),
    ...selection,
    host,
    path,
    review: null,
    draft: JSON.stringify(["select", host, event, round]),
    slot: {
      key: "",
      round,
      number: null,
      teams: [],
      blocked: slot?.blocked || "Choose both teams before submitting for review.",
      pairing_id: 0,
      start: null,
    },
  });
}

export function TournamentActions({
  fixture,
  match,
  admin,
  blocked,
}: {
  fixture: Fixture;
  match: MatchJson;
  admin: boolean;
  blocked: boolean;
}) {
  const { leaguePath } = useLeague();
  const [fingerprint, setFingerprint] = useState("");

  const [message, setMessage] = useState("");
  const current = JSON.stringify(match);
  const [submitted, setSubmitted] = useState(current);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done && !fixture.slot.blocked) {
      try {
        sessionStorage.setItem(fixture.draft, current);
      } catch {
        setMessage("Browser storage is full. Download JSON to keep your edits.");
      }
    }
  }, [current, fixture.draft, fixture.slot.blocked, done]);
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
      setDone(true);
      sessionStorage.removeItem(fixture.draft);
      setMessage("Result withdrawn. Return to the draw to reload the next slot.");
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function send(action: "preview" | "review" | "accept") {
    setBusy(true);
    setMessage("");
    setSubmitted(current);
    setFingerprint("");
    try {
      const prefix = `/api${fixture.path}`;
      const queue = `/api/admin${fixture.path}`;
      const amend = fixture.correction ? `${queue}/matches/${fixture.correction.id}` : null;
      const url = amend
        ? amend + (action === "preview" ? "/preview" : "")
        : action === "preview"
          ? `${prefix}/matches/preview`
          : action === "review"
            ? `${prefix}/review-submissions`
            : fixture.review
              ? `${queue}/review-submissions/${fixture.review}/accept`
              : `${queue}/matches/commit`;
      const request = amend && action === "accept" ? patchJson : postJson;
      const reply = await request<{
        preview?: { fingerprint: string; warnings: string[] };
        receipt?: string;
        archive_status?: string;
      }>(url, {
        match,
        reason,
        expected_source_fingerprint: fixture.correction?.fingerprint,
        expected_preview_fingerprint: fingerprint,
        warnings_acknowledged: true,
      });
      if (reply.preview) {
        setFingerprint(reply.preview.fingerprint);
        setMessage(["Preview validated.", ...reply.preview.warnings].join(" "));
      } else {
        setDone(true);
        sessionStorage.removeItem(fixture.draft);
        if (fixture.review) sessionStorage.removeItem(`event-review:${fixture.review}`);
        setMessage(
          reply.receipt
            ? `Review receipt ${reply.receipt}`
            : `Recorded. Archive ${reply.archive_status}`
        );
      }
    } catch (error) {
      setMessage(String(error));
      setFingerprint("");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      id="event-preview"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && !done && !blocked) void send("preview");
      }}
    >
      <fieldset
        hidden={!fixture.correction && !done && !busy && (!message || submitted !== current)}
        disabled={busy || done}
        className="mt-5 flex flex-wrap items-center gap-4 rounded-lg border border-white/10 bg-zinc-950/85 p-4 [&[hidden]]:hidden"
      >
        {fixture.correction && (
          <>
            <Link to={leaguePath("/json-editor")}>Return to draw</Link>
            <input
              className="bg-zinc-800 p-2"
              aria-label="Correction reason"
              placeholder="Correction reason"
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setFingerprint("");
              }}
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
        {fingerprint && submitted === current && (
          <button
            className="rounded-md bg-emerald-500 px-4 py-2 font-bold text-black"
            type="button"
            disabled={blocked}
            onClick={() => void send(admin ? "accept" : "review")}
          >
            {admin ? "Accept result" : "Acknowledge warnings and submit"}
          </button>
        )}
        <span role="status">
          {busy ? "Checking match…" : done || submitted === current ? message : ""}
        </span>
        {done && <a href={location.href}>Reload slots</a>}
      </fieldset>
    </form>
  );
}
