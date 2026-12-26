import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { fetchJson, patchJson, postJson } from "../../api";
import { blankMatch, type MatchJson } from "./matchJsonEditorModel";

type Correction = { fingerprint: string; id: string; match: MatchJson; revision: number };
type Slot = {
  roster?: { name: string; code: string; entry: number }[];
  key: string;
  round: string;
  number: number | null;
  teams: number[];
  blocked: string | null;
  pairing_id: number;
  start: string | null;
};
type Catalog = {
  id: number;
  host: string;
  event: string;
  revision: number;
  teams: { id: number; tag: string; name: string }[];
  slots: Slot[];
};
export type Fixture = {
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
        {error} <Link to={`/json-editor?league=${host}`}>Back to editor</Link>
      </div>
    );
  if (!catalog) return <p className="p-8 text-white">{error || "Loading published draw…"}</p>;
  if (correctionId) {
    if (!correction || correction.id !== correctionId)
      return <p>{error || "Loading archived document…"}</p>;
    const slot = correction.match.tournament as { host: string; event: string; id: number };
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
    const initial = { ...correction.match, tournament: { ...slot, revision: catalog.revision } };
    const saved = sessionStorage.getItem(draft);
    return render({
      path,
      draft,
      initial: saved ? JSON.parse(saved) : initial,
      host,
      correction,
      review: null,
    });
  }
  if (catalog.host !== host || catalog.event !== event) return <p>Reopen the matching event.</p>;
  const round =
    params.get("round") || (catalog.slots.find((s) => !s.blocked) ?? catalog.slots[0])?.round;
  const games = catalog.slots.filter((slot) => slot.round === round);
  const slot = games.find((game) => game.key === params.get("pairing"));
  const team = (id: number) => catalog.teams.find((t) => t.id === id);
  const select = (changes: Record<string, string>) =>
    setParams({ league: host, event, ...changes });
  function editor(game: Slot) {
    if (!catalog) return null;
    const identity = {
      host,
      event,
      id: catalog.id,
      revision: catalog.revision,
      key: game.key,
      round: game.round,
      pairing_id: game.pairing_id,
      number: game.number,
    };
    const draft = JSON.stringify(["event", identity, review, game.teams]);
    const saved = sessionStorage.getItem(draft);
    const queued = review ? sessionStorage.getItem(`event-review:${review}`) : null;
    if (review) {
      const candidate = queued && JSON.parse(queued);
      if (!candidate || Object.entries(identity).some(([k, v]) => candidate.tournament?.[k] !== v))
        return <p>Submission is stale. Reopen the matching queue document.</p>;
    }
    const stored = saved ?? queued;
    const initial: MatchJson = stored
      ? JSON.parse(stored)
      : {
          ...blankMatch,
          league: undefined,
          season: undefined,
          division: undefined,
          tournament: identity,
          scheduled_start: game.start ?? undefined,
          match_label: `${event} · ${game.round} · ${game.key} M${game.number}`,
          teams: Object.fromEntries(
            game.teams.map((id, i) => {
              const side = team(id);
              if (!side) throw new Error("Reload the published teams.");
              return [
                side.tag,
                {
                  hex_color: i ? "#F45D8C" : "#4F8CFF",
                  players: Object.fromEntries(
                    (game.roster ?? [])
                      .filter((p) => p.entry === id)
                      .filter(
                        (p, i, all) =>
                          all.findIndex((row) => row.name === p.name && row.code === p.code) === i
                      )
                      .map((p) => [p.code, { table_name: p.name, tag: side.tag }])
                  ),
                },
              ];
            })
          ),
        };
    return render({ initial, path, draft, review, host });
  }
  return (
    <main className="relative z-10 p-5 text-white">
      <nav className="relative z-10 mx-auto flex max-w-6xl flex-wrap items-center gap-4 rounded-xl bg-zinc-900 p-5">
        <strong>
          {host.toUpperCase()} / {event}
        </strong>
        <select
          className="bg-zinc-800 p-2"
          aria-label="Round"
          value={round}
          onChange={(e) => select({ round: e.target.value })}
        >
          {Array.from(new Set(catalog.slots.map((g) => g.round))).map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
        <select
          className="bg-zinc-800 p-2"
          aria-label="Pairing"
          value={slot?.key ?? ""}
          onChange={(e) => select({ round, pairing: e.target.value })}
        >
          <option value="">Choose pairing</option>
          {games.map((g) => (
            <option key={g.key} value={g.key} disabled={!!g.blocked}>
              {g.key} · {g.teams.map((id) => team(id)?.name ?? "TBD").join(" vs ")}{" "}
              {g.blocked ?? ""}
            </option>
          ))}
        </select>
        {slot &&
          (slot.blocked || (
            <>
              <b>M{slot.number}</b>
              {slot.start && new Date(slot.start).toLocaleString()}
            </>
          ))}
        <Link to={`/admin/review-queue?league=${host}&event=${event}`}>Review queue</Link>
        <Link to={`/json-editor?league=${host}`}>Exit tournament</Link>
      </nav>
      {slot && !slot.blocked && editor(slot)}
    </main>
  );
}

export function TournamentActions({
  fixture,
  match,
  admin,
}: {
  fixture: Fixture;
  match: MatchJson;
  admin: boolean;
}) {
  const [fingerprint, setFingerprint] = useState("");
  const [validated, setValidated] = useState("");
  const [message, setMessage] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) {
      try {
        sessionStorage.setItem(fixture.draft, JSON.stringify(match));
      } catch {
        setMessage("Browser storage is full. Download JSON to keep your edits.");
      }
    }
  }, [match, fixture.draft, done]);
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
        setValidated(JSON.stringify(match));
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
    <fieldset
      disabled={busy || done}
      className="sticky top-0 z-30 flex flex-wrap gap-4 bg-zinc-900 p-4"
    >
      {fixture.correction && (
        <>
          <Link
            to={`/json-editor?event=${encodeURIComponent(fixture.path.split("/").pop() ?? "")}&league=${fixture.host}`}
          >
            Return to draw
          </Link>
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
      <button type="button" onClick={() => void send("preview")}>
        Validate preview
      </button>
      {fingerprint && validated === JSON.stringify(match) && (
        <button type="button" onClick={() => void send(admin ? "accept" : "review")}>
          {admin ? "Accept result" : "Acknowledge warnings and submit"}
        </button>
      )}
      <span role="status">{message}</span>
      {done && <a href={location.href}>Reload slots</a>}
    </fieldset>
  );
}
