import { type JSX, lazy, Suspense, useRef } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";

import BackgroundSlideshow, {
  type BackgroundSlideshowControls,
} from "./components/BackgroundSlideshow";
import { LeagueProvider } from "./context/LeagueContext";
import { useSitePreference } from "./hooks/useSitePreference";

const BestMatchups = lazy(() => import("./pages/BestMatchups"));
const AdminAccessPage = lazy(() => import("./pages/AdminAccessPage"));
const AdminAliasManagementPage = lazy(() => import("./pages/AdminAliasManagementPage"));
const AdminReviewQueuePage = lazy(() => import("./pages/AdminReviewQueuePage"));
const DatabaseHealthDashboard = lazy(() => import("./pages/DatabaseHealthDashboard"));
const DivisionSchedulePage = lazy(() => import("./pages/DivisionSchedulePage"));
const HomePage = lazy(() => import("./pages/HomePage"));
const MatchHistory = lazy(() => import("./features/match-history/MatchHistory"));
const MatchJsonEditor = lazy(() => import("./features/match-editor/MatchJsonEditor"));
const SiteSettings = lazy(() => import("./components/SiteSettings"));
const PlayerDashboard = lazy(() => import("./pages/PlayerDashboard"));
const PlayerStats = lazy(() => import("./pages/PlayerStats"));
const StandingsPage = lazy(() => import("./pages/StandingsPage"));
const StandingsAuditPage = lazy(() => import("./pages/StandingsAuditPage"));
const TeamDashboard = lazy(() => import("./pages/TeamDashboard"));
const TopTeamPlayers = lazy(() => import("./pages/TopTeamPlayers"));
const TrackAnalyticsPage = lazy(() => import("./pages/TrackAnalyticsPage"));
const TrackDashboard = lazy(() => import("./pages/TrackDashboard"));
const PlayerDirectory = lazy(() =>
  import("./pages/DashboardDirectories").then((module) => ({
    default: module.PlayerDirectory,
  }))
);
const TeamDirectory = lazy(() =>
  import("./pages/DashboardDirectories").then((module) => ({
    default: module.TeamDirectory,
  }))
);

function ScopedRedirect({ path }: { path: string }) {
  const { search, hash } = useLocation();
  return <Navigate replace to={{ pathname: path, search, hash }} />;
}

function RouteFallback(): JSX.Element {
  return (
    <main className="relative z-10 flex min-h-screen items-center justify-center text-white">
      <p role="status" className="rounded bg-black/60 px-4 py-2">
        Loading…
      </p>
    </main>
  );
}

export default function App(): JSX.Element {
  const [slideshowPaused, setSlideshowPaused] = useSitePreference("slideshowPaused");
  const slideshow = useRef<BackgroundSlideshowControls>(null);

  return (
    <BrowserRouter>
      <LeagueProvider>
        <BackgroundSlideshow paused={slideshowPaused} ref={slideshow} />
        <Suspense fallback={null}>
          <SiteSettings
            slideshowPaused={slideshowPaused}
            setSlideshowPaused={setSlideshowPaused}
            stepBackground={(direction) => slideshow.current?.step(direction)}
          />
        </Suspense>
        <Suspense fallback={<RouteFallback />}>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/stats" element={<PlayerStats />} />
            <Route path="/standings" element={<StandingsPage />} />
            <Route path="/standings/schedule" element={<DivisionSchedulePage />} />
            <Route path="/standings/audit" element={<StandingsAuditPage />} />
            <Route path="/top-team-players" element={<TopTeamPlayers />} />
            <Route path="/top-tracks" element={<ScopedRedirect path="/tracks" />} />
            <Route path="/tracks" element={<TrackAnalyticsPage />} />
            <Route path="/tracks/:trackId" element={<TrackDashboard />} />
            <Route path="/best-matchups" element={<BestMatchups />} />
            <Route path="/matches" element={<MatchHistory />} />
            <Route path="/players/:playerId" element={<PlayerDashboard />} />
            <Route path="/teams/:teamId" element={<TeamDashboard />} />
            <Route path="/players" element={<PlayerDirectory />} />
            <Route path="/teams" element={<TeamDirectory />} />
            <Route path="/json-editor" element={<MatchJsonEditor />} />
            <Route path="/database-health" element={<DatabaseHealthDashboard />} />
            <Route path="/admin/access" element={<AdminAccessPage />} />
            <Route path="/admin/database" element={<AdminAliasManagementPage />} />
            <Route path="/admin/aliases" element={<ScopedRedirect path="/admin/database" />} />
            <Route path="/admin/review-queue" element={<AdminReviewQueuePage />} />
          </Routes>
        </Suspense>
      </LeagueProvider>
    </BrowserRouter>
  );
}
