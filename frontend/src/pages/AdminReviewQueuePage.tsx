import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { fetchJson, postJson } from "../api";
import AdminSessionPanel from "../components/AdminSessionPanel";
import { BackToHomeLink } from "../components/BackToHomeLink";
import { LeagueHeaderControls } from "../components/LeagueHeaderControls";
import { isLeagueCode } from "../config/leagues";
import { useLeague } from "../context/LeagueContext";
import { useAdminSession } from "../hooks/useAdminSession";

type Submission = {
  tournament?: { round: string; number: number; key: string };
  submission_id: string;
  fingerprint?: string;
  status: string;
  original_filename: string;
  match_label: string | null;
  submitted_at: string;
  warnings: string[];
  claimed_by_admin_user_id: number | null;
  decision_note: string | null;
  accepted_match_id: number | null;
  match?: Record<string, unknown>;
};

function submissionLabel(submission: Submission): string {
  return submission.match_label?.trim() || "Unlabeled match";
}

export default function AdminReviewQueuePage(): React.JSX.Element {
  const { leaguePath, activeSlug: event } = useLeague();
  const auth = useAdminSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();

  const host = params.get("league");
  const queue =
    event === null
      ? "/api/admin/review-submissions"
      : `/api/admin/tournaments/${encodeURIComponent(host ?? "")}/${encodeURIComponent(event)}/review-submissions`;
  const [accepted, setAccepted] = useState<{ id: number; label: string; archive: string }[]>([]);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [selected, setSelected] = useState<Submission | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadQueue = useCallback(async () => {
    if (!auth.session?.authenticated) return;
    try {
      setSubmissions(await fetchJson<Submission[]>(queue));
      if (event) setAccepted(await fetchJson(queue.replace("/review-submissions", "/matches")));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load review queue.");
    }
  }, [auth.session?.authenticated, queue, event]);
  useEffect(() => {
    setSelected(null);
    setAccepted([]);
    setSubmissions([]);
    void loadQueue();
  }, [loadQueue]);

  const loadSubmission = async (id: string) => {
    setError(null);
    try {
      setSelected(await fetchJson<Submission>(`${queue}/${id}`));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load submission.");
    }
  };
  const claim = async () => {
    if (!selected) return;
    const updated = await postJson<Submission>(`${queue}/${selected.submission_id}/claim`, {});
    setSelected({ ...selected, ...updated });
    if (event) await loadSubmission(selected.submission_id);
    await loadQueue();
  };
  const reject = async () => {
    if (!selected) return;
    const note = window.prompt("Rejection reason")?.trim();
    if (!note) return;
    await postJson(`${queue}/${selected.submission_id}/reject`, { note });
    if (event && host && selected.match && auth.session?.admin) {
      try {
        for (let index = sessionStorage.length - 1; index >= 0; index--) {
          const key = sessionStorage.key(index);
          if (!key?.startsWith('["event",')) continue;
          const parts = JSON.parse(key);
          if (
            parts[1]?.host === host &&
            parts[1]?.event === event &&
            parts[2] === selected.submission_id &&
            parts[4] === selected.fingerprint &&
            parts[5] === auth.session.admin.admin_user_id
          )
            sessionStorage.removeItem(key);
        }
      } catch {
        setError("Rejected. Could not clean up the browser draft.");
      }
    }
    setSelected(null);
    await loadQueue();
  };
  const openEditor = () => {
    if (!selected?.match) return;
    if (event !== null) {
      const slot = selected.match.tournament as {
        host: string;
        event: string;
        key: string;
        round: string;
        number: number;
      };
      if (!host || slot?.host !== host || slot.event !== event) {
        setError("Reload the event queue.");
        return;
      }

      navigate(
        leaguePath(
          "/json-editor?" +
            new URLSearchParams({
              round: slot.round,
              pairing: slot.key,
              review_submission: selected.submission_id,
            })
        )
      );
      return;
    }
    const submittedLeague = String(selected.match.league ?? "ctc")
      .trim()
      .toLowerCase();
    const league = isLeagueCode(submittedLeague) ? submittedLeague : "ctc";
    try {
      sessionStorage.setItem(
        "ctc-review-draft",
        JSON.stringify({
          submissionId: selected.submission_id,
          filename: selected.original_filename,
          match: selected.match,
        })
      );
    } catch {
      setError("Browser storage is unavailable. Download the submission before leaving.");
      return;
    }
    navigate(
      `/json-editor?review_submission=${encodeURIComponent(selected.submission_id)}&league=${league}`
    );
  };
  return (
    <main className="relative z-10 min-h-screen bg-black/85 px-5 py-8 text-white sm:px-8">
      <div className="mx-auto max-w-6xl space-y-5">
        <header className="flex flex-wrap justify-between gap-3">
          <div>
            <BackToHomeLink className="-ml-2 mb-1" />
            <p className="text-sm uppercase text-blue-200">Restricted administration</p>
            <h1 className="text-3xl font-bold">
              JSON Review Queue {event && ` · ${host} / ${event}`}
            </h1>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-4">
            <nav className="flex gap-3">
              <Link to={leaguePath("/admin/database")} className="text-blue-300">
                Database management
              </Link>
              <Link to={leaguePath("/admin/access")} className="text-blue-300">
                Access
              </Link>
            </nav>
            <LeagueHeaderControls />
          </div>
        </header>
        <section className="border border-white/15 bg-zinc-950/90 p-5">
          <AdminSessionPanel {...auth} />
        </section>
        {event && host && accepted.length > 0 && (
          <details>
            <summary>Accepted matches and corrections</summary>
            {accepted.map((row) => (
              <div className="p-2" key={row.id}>
                {row.label} · {row.archive}{" "}
                {row.archive === "complete" && (
                  <Link
                    className="underline"
                    to={leaguePath(`/json-editor?correct_result=${row.id}`)}
                  >
                    Correct result
                  </Link>
                )}
              </div>
            ))}
          </details>
        )}
        {auth.session?.authenticated ? (
          <div className="grid gap-5 lg:grid-cols-[0.8fr_1.2fr]">
            <section className="border border-white/15 bg-zinc-950/90 p-4">
              <h2 className="text-xl font-bold">Submissions</h2>
              <div className="mt-3 max-h-[65vh] overflow-auto">
                {submissions.map((entry) => (
                  <button
                    type="button"
                    key={entry.submission_id}
                    onClick={() => void loadSubmission(entry.submission_id)}
                    className="block w-full border-t border-white/10 p-3 text-left hover:bg-white/5"
                  >
                    <strong>{submissionLabel(entry)}</strong>
                    <span className="float-right text-sm text-blue-200">{entry.status}</span>
                    <p className="text-xs text-gray-400">
                      {entry.tournament &&
                        `${event} · ${entry.tournament.round} · ${entry.tournament.key} M${entry.tournament.number} · `}
                      {new Date(entry.submitted_at).toLocaleString()}
                    </p>
                  </button>
                ))}
              </div>
            </section>
            <section className="border border-white/15 bg-zinc-950/90 p-4">
              {selected ? (
                <div className="space-y-4">
                  <div>
                    <h2 className="text-xl font-bold">{submissionLabel(selected)}</h2>
                    <p className="text-gray-400">{selected.submission_id}</p>
                  </div>
                  {selected.warnings.length ? (
                    <ul className="list-disc space-y-1 pl-5 text-amber-200">
                      {selected.warnings.map((warning) => (
                        <li key={warning}>{warning}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-emerald-300">No server warnings.</p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void claim().catch((caught) =>
                          setError(caught instanceof Error ? caught.message : "Claim failed.")
                        )
                      }
                      className="rounded border border-blue-300/40 px-3 py-2"
                    >
                      Claim
                    </button>
                    <button
                      type="button"
                      onClick={openEditor}
                      className="rounded bg-emerald-500 px-3 py-2 font-bold text-black"
                    >
                      Review in editor
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void reject().catch((caught) =>
                          setError(caught instanceof Error ? caught.message : "Rejection failed.")
                        )
                      }
                      className="rounded border border-red-400/40 px-3 py-2 text-red-200"
                    >
                      Reject
                    </button>
                  </div>
                  <pre className="max-h-[45vh] overflow-auto bg-black/60 p-3 text-xs">
                    {JSON.stringify(selected.match, null, 2)}
                  </pre>
                </div>
              ) : (
                <p className="text-gray-400">Select a submission to review it.</p>
              )}
            </section>
          </div>
        ) : null}
        {error ? (
          <p className="border border-red-500/40 bg-red-950/40 p-3 text-red-200">{error}</p>
        ) : null}
      </div>
    </main>
  );
}
