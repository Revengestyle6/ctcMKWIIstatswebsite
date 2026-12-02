import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import {
  canRenderLorenzi,
  defaultLorenziSettings,
  type LorenziSettings,
  type LorenziSource,
  lorenziTableText,
  renderLorenzi,
} from "./lorenziTable";
import { editorInputClass } from "./matchJsonEditorStyles";

const themes = [
  ["", "Default"],
  ["dark", "Dark"],
  ["rank", "Color by ranking"],
  ["mku", "Mario Kart Universal"],
  ["200l", "200 League"],
  ["americas", "Americas Cup"],
  ["euro", "EuroLeague"],
  ["japan", "Japan Team League"],
  ["cwl", "Clan War League"],
  ["runners", "Runners Assemble"],
  ["mkworlds", "Mario Kart Worlds"],
  ["copaamerica", "Copa América"],
];
const buttonClass =
  "rounded-md border border-white/20 px-3 py-2 text-sm font-semibold hover:bg-white/10 disabled:opacity-50";
const fieldClass = "block text-sm font-medium text-gray-200";
const checkboxClass = "flex items-center gap-2 text-sm text-gray-200";

export function LorenziTableButton({ source }: { source: LorenziSource }) {
  const [selected, setSelected] = useState<LorenziSource | null>(null);
  return (
    <>
      <button
        type="button"
        className={buttonClass}
        disabled={!canRenderLorenzi(source)}
        onClick={() => setSelected(source)}
      >
        Lorenzi Table
      </button>
      {selected && <LorenziTableDialog source={selected} onClose={() => setSelected(null)} />}
    </>
  );
}

function LorenziTableDialog({ source, onClose }: { source: LorenziSource; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const backgroundInput = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  const imageUrl = useRef<string | null>(null);
  const titleId = useId();
  const [settings, setSettings] = useState(() => defaultLorenziSettings(source));
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const legacy = settings.renderer === "legacy";
  const awarded = source.resultType === "free_win" || source.resultType === "mutual_tie";
  const aggregate = source.match.score_source === "unaccounted";
  const filenameStem = settings.title
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const fileName = `${filenameStem || "lorenzi-table"}.png`;

  useEffect(() => {
    const element = dialog.current;
    if (!element?.open) element?.showModal();
    return () => {
      request.current?.abort();
      if (imageUrl.current) URL.revokeObjectURL(imageUrl.current);
    };
  }, []);

  function clearPreview() {
    if (imageUrl.current) URL.revokeObjectURL(imageUrl.current);
    imageUrl.current = null;
    setPreview(null);
  }

  function update(patch: Partial<LorenziSettings>) {
    setSettings((value) => ({ ...value, ...patch }));
    setError("");
    setStatus("");
    clearPreview();
  }

  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    setStatus("");
    clearPreview();
    try {
      const png = await renderLorenzi(
        lorenziTableText(source, settings),
        settings,
        controller.signal
      );
      if (controller.signal.aborted) return;
      imageUrl.current = URL.createObjectURL(png);
      setPreview(imageUrl.current);
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(
          failure instanceof Error ? failure.message : "Lorenzi could not generate this table."
        );
      }
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(lorenziTableText(source, settings));
      setStatus("Table code copied.");
    } catch {
      setStatus("The browser could not copy the table code.");
    }
  }

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      aria-labelledby={titleId}
      className="m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-5xl overflow-y-auto rounded-lg border border-white/20 bg-zinc-950 p-4 text-white shadow-2xl backdrop:bg-black/75 sm:p-6"
    >
      <div className="mb-4 flex items-center justify-between gap-4">
        <h2 id={titleId} className="text-xl font-bold">
          Lorenzi Table
        </h2>
        <button type="button" className={buttonClass} onClick={() => dialog.current?.close()}>
          Close
        </button>
      </div>
      <form onSubmit={(event) => void generate(event)}>
        <fieldset disabled={busy} className="grid gap-4 sm:grid-cols-2">
          <label className={fieldClass}>
            Renderer
            <select
              className={editorInputClass}
              value={settings.renderer}
              onChange={(event) =>
                update({
                  renderer: event.target.value === "v2" ? "v2" : "legacy",
                  theme: "",
                  background: null,
                })
              }
            >
              <option value="legacy">Legacy</option>
              <option value="v2">V2</option>
            </select>
          </label>
          <label className={fieldClass}>
            Score columns
            <select
              className={editorInputClass}
              disabled={aggregate || awarded}
              value={awarded || source.match.entry_mode === "totals" ? "total" : settings.grouping}
              onChange={(event) =>
                update({ grouping: event.target.value === "race" ? "race" : "gp" })
              }
            >
              {awarded || source.match.entry_mode === "totals" ? (
                <option value="total">Total</option>
              ) : (
                <>
                  <option value="gp">Per GP</option>
                  {!aggregate && <option value="race">Per race</option>}
                </>
              )}
            </select>
          </label>
          <label className={fieldClass}>
            Title
            <input
              className={editorInputClass}
              maxLength={120}
              value={settings.title}
              onChange={(event) => update({ title: event.target.value })}
            />
          </label>
          <label className={fieldClass}>
            Date
            <input
              className={editorInputClass}
              type="date"
              disabled={!legacy && !settings.showDate}
              value={settings.date}
              onChange={(event) => update({ date: event.target.value })}
            />
          </label>
          <label className={fieldClass}>
            Theme
            <select
              className={editorInputClass}
              value={settings.theme}
              onChange={(event) =>
                update({
                  theme: event.target.value,
                  ...(event.target.value === "rank" ? { teamColors: false } : {}),
                })
              }
            >
              {(legacy ? themes : themes.slice(0, 2)).map(([value, text]) => (
                <option value={value} key={value}>
                  {text}
                </option>
              ))}
            </select>
          </label>
          {legacy ? (
            <label className={fieldClass}>
              Graph
              <select
                className={editorInputClass}
                value={settings.graph}
                onChange={(event) => update({ graph: event.target.value })}
              >
                <option value="">None</option>
                <option value="abs">Absolute scores</option>
                {source.match.teams.length === 2 && <option value="diff">Score difference</option>}
              </select>
            </label>
          ) : (
            <label className={fieldClass}>
              Resolution
              <select
                className={editorInputClass}
                value={settings.resolutionScale}
                onChange={(event) =>
                  update({ resolutionScale: event.target.value === "2" ? 2 : 1 })
                }
              >
                <option value="1">1×</option>
                <option value="2">2×</option>
              </select>
            </label>
          )}
          <div className="space-y-2">
            <label className={checkboxClass}>
              <input
                type="checkbox"
                checked={settings.teamColors}
                onChange={(event) => update({ teamColors: event.target.checked })}
              />
              Use team colors
            </label>
            {settings.teamColors && (
              <div className="flex flex-wrap gap-3">
                {source.match.teams.map((team, index) => (
                  <label key={team.tag} className={checkboxClass}>
                    {team.tag || `Team ${index + 1}`} color
                    <input
                      type="color"
                      value={settings.colors[index]}
                      onChange={(event) =>
                        update({
                          colors: settings.colors.map((color, i) =>
                            i === index ? event.target.value : color
                          ),
                        })
                      }
                    />
                  </label>
                ))}
              </div>
            )}
          </div>
          <label className={checkboxClass}>
            <input
              type="checkbox"
              checked={settings.flags}
              onChange={(event) => update({ flags: event.target.checked })}
            />
            Show player flags
          </label>
          {!legacy && (
            <>
              <label className={fieldClass}>
                Font
                <select
                  className={editorInputClass}
                  value={settings.font}
                  onChange={(event) => update({ font: event.target.value })}
                >
                  <option value="">Renderer default</option>
                  <option value="Roboto">Roboto</option>
                  <option value="Rubik Mono One">Rubik Mono One</option>
                </select>
              </label>
              <div className="flex flex-wrap items-center gap-3">
                <label className={checkboxClass}>
                  Text color
                  <input
                    type="color"
                    value={
                      settings.textColor || (settings.theme === "dark" ? "#ffffff" : "#000000")
                    }
                    onChange={(event) => update({ textColor: event.target.value })}
                  />
                </label>
                <label className={checkboxClass}>
                  Background color
                  <input
                    type="color"
                    value={settings.backgroundColor || "#000000"}
                    onChange={(event) => update({ backgroundColor: event.target.value })}
                  />
                </label>
              </div>
              <div>
                <label className={fieldClass}>
                  Background image
                  <input
                    ref={backgroundInput}
                    type="file"
                    className={editorInputClass}
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(event) => update({ background: event.target.files?.[0] ?? null })}
                  />
                </label>
                {settings.background && (
                  <button
                    type="button"
                    className={`mt-1 ${buttonClass}`}
                    onClick={() => {
                      if (backgroundInput.current) backgroundInput.current.value = "";
                      update({ background: null });
                    }}
                  >
                    Remove background
                  </button>
                )}
              </div>
              <label className={fieldClass}>
                Background opacity ({Math.round(settings.backgroundOpacity * 100)}%)
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  className="mt-3 block w-full"
                  value={settings.backgroundOpacity}
                  onChange={(event) => update({ backgroundOpacity: Number(event.target.value) })}
                />
              </label>
              <div className="flex flex-wrap gap-3 sm:col-span-2">
                {(
                  [
                    ["showDate", "Show date"],
                    ["showRankings", "Show team rankings"],
                    ["rankingIcons", "Use ranking icons"],
                    ["polkaDots", "Show background pattern"],
                  ] as const
                ).map(([key, text]) => (
                  <label key={key} className={checkboxClass}>
                    <input
                      type="checkbox"
                      checked={settings[key]}
                      onChange={(event) => update({ [key]: event.target.checked })}
                    />
                    {text}
                  </label>
                ))}
              </div>
            </>
          )}
        </fieldset>
        <div className="mt-5 flex flex-wrap gap-3">
          <button
            type="submit"
            disabled={busy}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold hover:bg-blue-500 disabled:opacity-50"
          >
            {busy ? "Generating…" : "Generate table"}
          </button>
          <button type="button" className={buttonClass} onClick={() => void copyCode()}>
            Copy table code
          </button>
          {preview && (
            <a className={buttonClass} href={preview} download={fileName}>
              Download PNG
            </a>
          )}
        </div>
      </form>
      {status && (
        <p role="status" className="mt-3 text-sm text-gray-300">
          {status}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-300">
          {error}
        </p>
      )}
      {preview && (
        <img className="mt-4 w-full rounded-md" src={preview} alt="Generated Lorenzi match table" />
      )}
    </dialog>
  );
}
