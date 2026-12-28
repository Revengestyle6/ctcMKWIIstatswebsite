import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { fetchJson, resolveAssetUrl } from "../../api";
import { useLeague } from "../../context/LeagueContext";

export interface Card {
  slug: string;
  host: string;
  name: string;
  logo: string | null;
  accent: string;
  status: string;
}
export function Badge({ logo }: { logo: string | null }) {
  return logo ? (
    <img className={"inline-block h-7 w-9 object-contain"} alt="" src={resolveAssetUrl(logo)} />
  ) : null;
}
export function TournamentCards() {
  const { league } = useLeague();
  const { search } = useLocation();
  const [events, setEvents] = useState<Card[]>([]);
  useEffect(() => {
    let active = true;
    fetchJson<Card[]>(`/api/tournaments/${league}`)
      .then((data) => {
        if (active && Array.isArray(data)) setEvents(data);
      })
      .catch(() => {
        if (active) setEvents([]);
      });
    return () => {
      active = false;
    };
  }, [league]);
  const cards = events.filter((c) => c.host === league);
  if (!cards.length) return null;
  const previous = new URLSearchParams(search);
  const params = new URLSearchParams({ league });
  for (const k of ["season", "division"])
    if (previous.get(k)) params.set(`prior_${k}`, previous.get(k) ?? "");
  return (
    <section
      aria-labelledby="tournament-navigation-heading"
      className="rounded-xl border border-white/10 bg-black/35 p-4 shadow-lg sm:p-6"
    >
      <p className="text-xs font-bold uppercase tracking-[0.2em] league-accent-text">Tournaments</p>
      <h2 id="tournament-navigation-heading" className="mt-1 mb-4 text-xl font-bold text-white">
        Follow a tournament
      </h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map((c) => (
          <Link
            key={c.slug}
            to={`/?${params}&tournament=${c.slug}`}
            className="group flex items-center gap-3 rounded-lg border border-white/15 bg-black/55 px-4 py-4 transition hover:-translate-y-0.5 hover:border-white/35 hover:bg-black/80 focus:outline-none league-focus-ring"
          >
            <Badge logo={c.logo} />
            <span className="min-w-0 flex-1">
              <strong className="block break-words text-base font-bold text-white">{c.name}</strong>
              <span className="mt-2 block text-sm leading-5 text-gray-300 capitalize">
                {c.status}
              </span>
            </span>
            <span
              aria-hidden="true"
              className="league-accent-text transition-transform group-hover:translate-x-0.5"
            >
              →
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}
