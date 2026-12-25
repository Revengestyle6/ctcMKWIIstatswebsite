import { useEffect, useState } from "react";
import { fetchJson, postFormData, postJson } from "../../api";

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
const input = "block w-full rounded border border-white/25 bg-zinc-900 p-2 text-white";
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
    time_zone: "UTC",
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
    <div className="grid gap-2">
      <label>
        {title}
        <input
          className={input}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void upload(file);
            e.target.value = "";
          }}
        />
      </label>
      <input
        aria-label={`${title} URL`}
        placeholder="HTTPS logo URL"
        className={input}
        value={reference ?? ""}
        onChange={(e) => update(e.target.value)}
      />
      {preview && <img src={preview} referrerPolicy="no-referrer" className="h-14" alt={title} />}
    </div>
  );
}
export default function TournamentManager({ host }: { host: string }) {
  const path = `/api/admin/tournaments/${host}`;
  const [catalog, setCatalog] = useState<Catalog>({ drafts: [], teams: [], players: [] });
  const [draft, setDraft] = useState(blank(host));
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    fetchJson<Catalog>(path)
      .then((result) => {
        if (active) setCatalog(result);
      })
      .catch((error) => {
        if (active) setMessage(error.message);
      });
    return () => {
      active = false;
    };
  }, [path]);
  async function load(slug: string) {
    setBusy(true);
    setMessage("");
    try {
      setDraft(slug ? await fetchJson<Draft>(`${path}/${slug}`) : blank(host));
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
      const { host: league, slug, ...settings } = draft;
      const result = await postJson<Draft>(`${path}/${encodeURIComponent(slug)}`, settings);
      setDraft(result);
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
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <fieldset disabled={busy} className="grid min-w-0 gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-bold">
            {host.toUpperCase()} · {draft.name || "New tournament"} · Private draft
          </h2>
          <select
            aria-label="Select draft"
            className={`${input} max-w-xs`}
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
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {(
            [
              ["name", "Name"],
              ["short_name", "Short name"],
              ["slug", "Slug"],
              ["time_zone", "Time zone"],
            ] as const
          ).map(([key, title]) => (
            <label key={key}>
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
          <Logo
            title="Event logo"
            host={host}
            reference={draft.logo_ref}
            update={(logo_ref) => setDraft({ ...draft, logo_ref })}
            busy={setBusy}
            report={setMessage}
          />
          <label>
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
          <label>
            Accent
            <input
              type="color"
              className="block h-10 w-full"
              value={draft.accent}
              onChange={(e) => setDraft({ ...draft, accent: e.target.value })}
            />
          </label>
          <div
            style={{ backgroundColor: draft.accent }}
            className="flex items-center justify-around rounded p-2 font-bold"
          >
            <span className="text-black">{draft.short_name || "Dark text"}</span>
            <span className="text-white">{draft.short_name || "Light text"}</span>
          </div>
        </div>
        <h3 className="font-bold">
          Starting order · {draft.entries.length} of {draft.field_size}
        </h3>
        {draft.entries.map((entry, index) => (
          <fieldset
            className="grid min-w-0 gap-3 rounded border border-white/20 p-3 md:grid-cols-3"
            key={entry.team_id}
          >
            <legend className="px-2" style={{ color: entry.color || draft.accent }}>
              {index + 1}. {entry.tag} · {entry.name}
            </legend>
            <label>
              Display name
              <input
                className={input}
                required
                value={entry.name}
                onChange={(e) => change(index, { name: e.target.value })}
              />
            </label>
            <label>
              Tag
              <input
                className={input}
                required
                value={entry.tag}
                onChange={(e) => change(index, { tag: e.target.value })}
              />
            </label>
            <Logo
              title="Logo override"
              host={host}
              reference={entry.logo_ref}
              update={(logo_ref) => change(index, { logo_ref })}
              busy={setBusy}
              report={setMessage}
            />
            <label>
              Team color
              <input
                type="color"
                className="block"
                value={entry.color || draft.accent}
                onChange={(e) => change(index, { color: e.target.value })}
              />
            </label>
            <label>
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
                  .filter((p) => !draft.entries.some((team) => team.players.includes(p.player_id)))
                  .map((p) => (
                    <option key={p.player_id} value={p.player_id}>
                      {p.canonical_name} · {p.primary_friend_code || p.player_id}
                    </option>
                  ))}
              </select>
            </label>
            <div className="flex gap-3">
              <button
                type="button"
                disabled={!index}
                className="disabled:opacity-40"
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
                className="text-red-300"
                onClick={() =>
                  setDraft({ ...draft, entries: draft.entries.filter((row) => row !== entry) })
                }
              >
                Remove team
              </button>
            </div>
            <div className="flex flex-wrap gap-2 md:col-span-3">
              {entry.players.map((id) => (
                <button
                  type="button"
                  key={id}
                  className="rounded bg-zinc-800 p-2"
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
        <label>
          Add team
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
              Choose team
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
        <div className="flex items-center gap-4">
          <button className="rounded bg-emerald-300 px-4 py-2 font-bold text-black" type="submit">
            Save draft
          </button>
          <button type="button" onClick={() => void load(draft.revision ? draft.slug : "")}>
            Reload
          </button>
          <p role="status">{message}</p>
        </div>
      </fieldset>
    </form>
  );
}
