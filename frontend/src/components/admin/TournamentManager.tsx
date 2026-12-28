import { useEffect, useState } from "react";
import { fetchJson, postFormData, postJson } from "../../api";
import TournamentConstruction from "./construction/Editor";
import { deviceZone, TournamentClock, TournamentTimeZone } from "./TournamentTimeZone";

type Entry = {
  entry_id?: number;
  team_id: number;
  tag: string;
  name: string;
  players: number[];
  logo_ref?: string;
  color?: string;
};
type Draft = {
  status?: string;
  slug: string;
  host: string;
  revision: number;
  name: string;
  short_name: string;
  logo_ref: string;
  accent: string;
  field_size: number;
  time_zone: string;
  entries: Entry[];
};
type Catalog = {
  drafts: { slug: string; name: string }[];
  teams: { team_id: number; canonical_name: string; canonical_tag: string }[];
  players: { player_id: number; canonical_name: string; primary_friend_code: string }[];
};
const input =
  "league-focus-ring block h-10 min-w-0 w-full rounded border border-white/20 bg-black/50 px-3 text-sm font-normal text-white disabled:opacity-60";
const field = "grid min-w-0 content-start gap-1 text-sm font-bold text-gray-200";
const secondary =
  "league-focus-ring inline-flex h-10 shrink-0 items-center justify-center rounded border border-white/20 bg-white/5 px-3 text-sm font-bold text-gray-100 hover:bg-white/10 disabled:opacity-40";

function blank(host: string): Draft {
  return {
    host,
    slug: "",
    revision: 0,
    name: "",
    short_name: "",
    logo_ref: "",
    accent: "#6ee7b7",
    field_size: 8,
    time_zone: deviceZone(),
    entries: [],
  };
}
function Logo({
  host,
  reference,
  title,
  update,
  busy,
  report,
}: {
  host: string;
  reference?: string;
  title: string;
  update: (value: string) => void;
  busy: (value: boolean) => void;
  report: (msg: string) => void;
}) {
  const [preview, setPreview] = useState("");
  useEffect(() => {
    let active = true;
    setPreview("");
    if (reference?.startsWith(`/api/admin/tournaments/${host}/assets/`)) {
      fetchJson<{ preview: string }>(reference)
        .then((result) => {
          if (active) setPreview(result.preview);
        })
        .catch((error) => {
          if (active) report(error.message);
        });
    } else if (reference?.startsWith("https://")) setPreview(reference);
    return () => {
      active = false;
    };
  }, [host, reference, report]);
  async function upload(file: File) {
    const body = new FormData();
    body.set("image", file);
    busy(true);
    try {
      const result = await postFormData<{ logo_ref: string }>(
        `/api/admin/tournaments/${host}/assets/upload`,
        body
      );
      update(result.logo_ref);
    } catch (error) {
      report(String(error));
    } finally {
      busy(false);
    }
  }
  return (
    <div className={field}>
      <span>{title}</span>
      <div className="flex min-w-0 items-center gap-2">
        {preview && (
          <img
            src={preview}
            referrerPolicy="no-referrer"
            className="size-10 shrink-0 rounded border border-white/15 bg-black/40 object-contain"
            alt={title}
          />
        )}
        <input
          aria-label={`${title} URL`}
          placeholder="HTTPS logo URL"
          className={input}
          value={reference ?? ""}
          onChange={(e) => update(e.target.value)}
        />
        <label
          className={`${secondary} cursor-pointer focus-within:ring-2 focus-within:ring-white`}
        >
          <input
            className="sr-only"
            aria-label={title}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void upload(file);
              e.target.value = "";
            }}
          />
          Upload
        </label>
      </div>
    </div>
  );
}
function Eligibility({ draft, reload }: { draft: Draft; reload: () => Promise<void> }) {
  const [changes, setChanges] = useState({
    code: "",
    active: true,
    start: "",
    end: "",
    entry_id: draft.entries[0]?.entry_id ?? 0,
    reason: "",
  });
  const [preview, setPreview] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const decision = { ...changes, revision: draft.revision };
  async function submit(apply: boolean) {
    setBusy(true);
    try {
      const result = await postJson<{ conflicts: number[]; applied: boolean }>(
        `/api/admin/tournaments/${draft.host}/${draft.slug}/eligibility`,
        { ...decision, apply }
      );
      setPreview("");
      if (result.applied) {
        await reload();
        return;
      }
      if (result.conflicts.length) {
        setNote(`Correct these appearances before applying: ${result.conflicts.join(", ")}`);
        return;
      }
      setPreview(JSON.stringify(decision));
      setNote("No recorded appearances conflict.");
    } catch (e) {
      setNote(String(e));
      setPreview("");
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="my-4 rounded-lg border border-white/15 p-4 text-white">
      <summary>Registration changes</summary>
      <fieldset className="grid gap-3 py-3 sm:grid-cols-2" disabled={busy}>
        <label>
          Entry
          <select
            className={input}
            value={changes.entry_id}
            onChange={(e) => setChanges({ ...changes, entry_id: Number(e.target.value) })}
          >
            {draft.entries.map((row) => (
              <option key={row.entry_id} value={row.entry_id}>
                {row.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Friend code
          <input
            className={input}
            value={changes.code}
            placeholder="0000-0000-0000"
            onChange={(e) => setChanges({ ...changes, code: e.target.value })}
          />
        </label>
        <label>
          Effective from (optional)
          <input
            className={input}
            placeholder="2027-08-10T14:00Z"
            value={changes.start}
            onChange={(e) => setChanges({ ...changes, start: e.target.value })}
          />
        </label>
        <label>
          Until, exclusive (optional)
          <input
            className={input}
            placeholder="2027-09-10T14:00Z"
            value={changes.end}
            onChange={(e) => setChanges({ ...changes, end: e.target.value })}
          />
        </label>
        <label>
          Decision
          <select
            className={input}
            value={String(changes.active)}
            onChange={(e) => setChanges({ ...changes, active: e.target.value === "true" })}
          >
            <option value="true">Register or reinstate</option>
            <option value="false">Remove</option>
          </select>
        </label>
        <label>
          Reason
          <input
            className={input}
            value={changes.reason}
            onChange={(e) => setChanges({ ...changes, reason: e.target.value })}
          />
        </label>
        <button type="button" className={secondary} onClick={() => void submit(false)}>
          Check prior appearances
        </button>
        {preview === JSON.stringify(decision) && (
          <button className={secondary} type="button" onClick={() => void submit(true)}>
            Apply registration
          </button>
        )}
        <span role="status">{note}</span>
      </fieldset>
    </details>
  );
}

export default function TournamentManager({ host }: { host: string }) {
  const path = `/api/admin/tournaments/${host}`;
  const [catalog, setCatalog] = useState<Catalog>({ drafts: [], teams: [], players: [] });
  const [draft, setDraft] = useState(() => blank(host));
  const [building, setBuilding] = useState(false);
  const [saved, setSaved] = useState<Draft>();
  const [message, setMessage] = useState("");
  const [catalogError, setCatalogError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (catalogError) return;
    let active = true;
    fetchJson<Catalog>(path)
      .then((result) => {
        if (active) setCatalog(result);
      })
      .catch((error) => {
        if (active)
          setCatalogError(error.status >= 500 ? "The server is unavailable." : error.message);
      });
    return () => {
      active = false;
    };
  }, [path, catalogError]);
  async function load(slug: string) {
    setBusy(true);
    setMessage("");
    try {
      const current = slug ? await fetchJson<Draft>(`${path}/${slug}`) : blank(host);
      setDraft(current);
      setSaved(current);
      setBuilding(Boolean(current.revision && current.status !== "draft"));
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    setBusy(true);
    setMessage("");
    try {
      const { host: league, slug, status, ...settings } = draft;
      const result = await postJson<Draft>(`${path}/${encodeURIComponent(slug)}`, settings);
      setDraft(result);
      setSaved(result);
      setCatalog((old) => ({
        ...old,
        drafts: [...old.drafts.filter((item) => item.slug !== slug), { slug, name: result.name }],
      }));
      setMessage(`Saved private draft · revision ${result.revision}`);
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }
  function change(index: number, patch: Partial<Entry>) {
    setDraft({
      ...draft,
      entries: draft.entries.map((entry, i) => (i === index ? { ...entry, ...patch } : entry)),
    });
  }
  if (building)
    return (
      <TournamentConstruction
        key={`${path}/${draft.slug}`}
        path={`${path}/${draft.slug}/construction`}
        name={draft.name}
        host={host}
        back={async () => {
          await load(draft.slug);
          setBuilding(false);
        }}
      />
    );
  const locked = Boolean(draft.status && draft.status !== "draft");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {catalogError && (
        <div
          role="alert"
          className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded border border-red-400/30 bg-red-950/30 px-3 py-2 text-sm text-red-200"
        >
          <span>Couldn’t load tournaments, teams, or players. {catalogError}</span>
          <button className={secondary} type="button" onClick={() => setCatalogError("")}>
            Retry
          </button>
        </div>
      )}
      {locked && (
        <Eligibility
          key={path + draft.slug + draft.revision}
          draft={draft}
          reload={() => load(draft.slug)}
        />
      )}
      <fieldset disabled={busy || Boolean(catalogError)} className="grid min-w-0 gap-4">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1 basis-48">
            <p className="text-xs font-bold uppercase tracking-wider text-emerald-200">
              {host.toUpperCase()} · {locked ? "Published setup" : "Private draft"}
            </p>
            <h2 className="truncate text-xl font-bold">{draft.name || "New tournament"}</h2>
            {locked && (
              <a
                className="text-emerald-300 underline"
                href={`/json-editor?league=${host}&event=${draft.slug}`}
              >
                Enter match
              </a>
            )}
          </div>
          <select
            aria-label="Select draft"
            className={`${input} sm:max-w-xs`}
            value={draft.revision ? draft.slug : ""}
            onChange={(e) => void load(e.target.value)}
          >
            <option value="">New tournament</option>
            {catalog.drafts.map((item) => (
              <option key={item.slug} value={item.slug}>
                {item.name} / {item.slug}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <button
            type="button"
            className={secondary}
            disabled={
              !draft.revision || draft !== saved || draft.entries.length !== draft.field_size
            }
            onClick={() => setBuilding(true)}
          >
            Schedule &amp; standings →
          </button>
          {draft.entries.length !== draft.field_size ? (
            <span className="text-gray-400">
              Fill all {draft.field_size} places and save to construct the draw.
            </span>
          ) : (
            draft !== saved && (
              <span className="text-gray-400">Save the field before constructing the draw.</span>
            )
          )}
        </div>
        <fieldset disabled={locked} className="grid min-w-0 gap-4">
          <div className="grid min-w-0 gap-3 lg:grid-cols-12">
            <section className="grid min-w-0 content-start gap-3 rounded-lg border border-blue-300/20 bg-blue-950/15 p-3 sm:grid-cols-6 lg:col-span-7">
              <div className="col-span-full flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <h3 className="text-xs font-bold uppercase tracking-wider text-blue-200">
                  Tournament details
                </h3>
                <TournamentClock zone={draft.time_zone} />
              </div>
              {(
                [
                  ["name", "Name"],
                  ["short_name", "Short name"],
                  ["slug", "URL Slug"],
                ] as const
              ).map(([key, title]) => (
                <label
                  key={key}
                  className={
                    key === "name" ? `${field} col-span-2 sm:col-span-4` : `${field} sm:col-span-2`
                  }
                >
                  {title}
                  <input
                    className={input}
                    value={draft[key] ?? ""}
                    required={key !== "short_name"}
                    pattern={key === "slug" ? "[a-z0-9]+(-[a-z0-9]+)*" : undefined}
                    disabled={key === "slug" && draft.revision > 0}
                    onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                  />
                </label>
              ))}
              <div className={`${field} sm:col-span-2`}>
                <span>Time zone</span>
                <TournamentTimeZone
                  value={draft.time_zone}
                  className={input}
                  onChange={(time_zone) => setDraft((current) => ({ ...current, time_zone }))}
                />
              </div>
              <label className={`${field} sm:col-span-2`}>
                Field size
                <input
                  className={input}
                  required
                  type="number"
                  min={Math.max(2, draft.entries.length)}
                  value={draft.field_size || ""}
                  onChange={(e) => setDraft({ ...draft, field_size: Number(e.target.value) })}
                />
              </label>
            </section>
            <section className="grid min-w-0 content-start gap-3 rounded-lg border border-violet-300/20 bg-violet-950/15 p-3 lg:col-span-5">
              <h3 className="text-xs font-bold uppercase tracking-wider text-violet-200">
                Appearance
              </h3>
              <Logo
                title="Event logo"
                host={host}
                reference={draft.logo_ref}
                update={(logo_ref) => setDraft({ ...draft, logo_ref })}
                busy={setBusy}
                report={setMessage}
              />
              <div className={field}>
                <span>Accent</span>
                <div className="flex min-w-0 items-center gap-2">
                  <label className="flex h-10 shrink-0 cursor-pointer items-center gap-1.5 rounded border border-white/20 bg-black/50 px-2">
                    <input
                      type="color"
                      aria-label="Accent"
                      className="league-focus-ring h-7 w-8 shrink-0 cursor-pointer rounded bg-transparent"
                      value={draft.accent}
                      onChange={(e) => setDraft({ ...draft, accent: e.target.value })}
                    />
                    <span className="hidden font-mono text-xs font-normal uppercase sm:inline">
                      {draft.accent}
                    </span>
                  </label>
                  <div
                    style={{ backgroundColor: draft.accent }}
                    className="flex h-10 min-w-0 flex-1 items-center justify-evenly gap-2 rounded px-2 text-sm font-bold"
                  >
                    <span className="truncate text-black">{draft.short_name || "Dark text"}</span>
                    <span className="truncate text-white">{draft.short_name || "Light text"}</span>
                  </div>
                </div>
              </div>
            </section>
          </div>
          <section className="grid min-w-0 gap-3 rounded-lg border border-emerald-300/20 bg-emerald-950/15 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-3 text-xs font-bold uppercase tracking-wider text-emerald-200">
                Starting order{" "}
                <span className="text-sm font-normal normal-case tracking-normal text-gray-300">
                  {draft.entries.length} of {draft.field_size} teams
                </span>
              </h3>
              <label className="w-full min-w-0 sm:max-w-xs">
                <span className="sr-only">Add team</span>
                <select
                  className={input}
                  disabled={draft.entries.length >= draft.field_size}
                  value=""
                  onChange={(e) => {
                    const team = catalog.teams.find((t) => t.team_id === Number(e.target.value));
                    if (team)
                      setDraft({
                        ...draft,
                        entries: [
                          ...draft.entries,
                          {
                            team_id: team.team_id,
                            name: team.canonical_name,
                            tag: team.canonical_tag,
                            players: [],
                          },
                        ],
                      });
                  }}
                >
                  <option value="" disabled>
                    Add team
                  </option>
                  {catalog.teams
                    .filter((t) => !draft.entries.some((entry) => entry.team_id === t.team_id))
                    .map((t) => (
                      <option key={t.team_id} value={t.team_id}>
                        {t.canonical_name} · {t.canonical_tag}
                      </option>
                    ))}
                </select>
              </label>
            </div>
            {draft.entries.map((entry, index) => (
              <fieldset
                className="grid min-w-0 items-end gap-3 rounded border border-white/15 bg-black/30 p-3 sm:grid-cols-6 lg:grid-cols-12"
                key={entry.team_id}
              >
                <legend
                  className="max-w-full truncate px-2 text-sm font-bold"
                  style={{ color: entry.color || draft.accent }}
                >
                  {index + 1}. {entry.tag} · {entry.name}
                </legend>
                <label className={`${field} sm:col-span-4 lg:col-span-3`}>
                  Display name
                  <input
                    className={input}
                    required
                    value={entry.name}
                    onChange={(e) => change(index, { name: e.target.value })}
                  />
                </label>
                <label className={`${field} sm:col-span-2`}>
                  Tag
                  <input
                    className={input}
                    required
                    value={entry.tag}
                    onChange={(e) => change(index, { tag: e.target.value })}
                  />
                </label>
                <div className="min-w-0 sm:col-span-6 lg:col-span-7">
                  <Logo
                    title="Logo override"
                    host={host}
                    reference={entry.logo_ref}
                    update={(logo_ref) => change(index, { logo_ref })}
                    busy={setBusy}
                    report={setMessage}
                  />
                </div>
                <label className={`${field} sm:col-span-2`}>
                  Team color
                  <input
                    type="color"
                    className={`${input} cursor-pointer p-1`}
                    value={entry.color || draft.accent}
                    onChange={(e) => change(index, { color: e.target.value })}
                  />
                </label>
                <label className={`${field} sm:col-span-4 lg:col-span-3`}>
                  Register player
                  <select
                    className={input}
                    value=""
                    onChange={(e) =>
                      change(index, { players: [...entry.players, Number(e.target.value)] })
                    }
                  >
                    <option value="" disabled>
                      Choose player
                    </option>
                    {catalog.players
                      .filter(
                        (p) => !draft.entries.some((team) => team.players.includes(p.player_id))
                      )
                      .map((p) => (
                        <option key={p.player_id} value={p.player_id}>
                          {p.canonical_name} · {p.primary_friend_code || p.player_id}
                        </option>
                      ))}
                  </select>
                </label>
                <div className="flex flex-wrap items-center gap-3 text-sm font-bold sm:col-span-6 lg:col-span-7 lg:justify-end">
                  <button
                    type="button"
                    disabled={!index}
                    className={secondary}
                    onClick={() => {
                      const entries = [...draft.entries];
                      [entries[index - 1], entries[index]] = [entry, entries[index - 1]];
                      setDraft({ ...draft, entries });
                    }}
                  >
                    Move up
                  </button>
                  <button
                    type="button"
                    className="league-focus-ring h-10 rounded px-2 text-red-300 hover:bg-red-950/50"
                    onClick={() =>
                      setDraft({ ...draft, entries: draft.entries.filter((row) => row !== entry) })
                    }
                  >
                    Remove team
                  </button>
                </div>
                <div className="col-span-full flex flex-wrap gap-2 text-sm empty:hidden">
                  {entry.players.map((id) => (
                    <button
                      type="button"
                      key={id}
                      className="rounded bg-zinc-800 px-2 py-1 hover:bg-zinc-700"
                      onClick={() =>
                        change(index, { players: entry.players.filter((pid) => pid !== id) })
                      }
                    >
                      {catalog.players.find((p) => p.player_id === id)?.canonical_name || id} ×
                    </button>
                  ))}
                </div>
              </fieldset>
            ))}
          </section>
          <div className="flex flex-wrap items-center gap-2">
            <button
              className="league-focus-ring h-10 rounded bg-emerald-300 px-4 text-sm font-bold text-black hover:bg-emerald-200 disabled:opacity-50"
              type="submit"
            >
              Save draft
            </button>
            <button
              className={secondary}
              type="button"
              onClick={() => void load(draft.revision ? draft.slug : "")}
            >
              Reload
            </button>
            <p role="status" className="min-w-0 break-words text-sm text-gray-300 sm:ml-2">
              {message}
            </p>
          </div>
        </fieldset>
      </fieldset>
    </form>
  );
}
