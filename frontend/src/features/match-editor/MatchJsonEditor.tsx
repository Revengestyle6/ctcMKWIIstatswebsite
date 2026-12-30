import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  ApiError,
  type DatabaseAddition,
  fetchDatabaseAdditions,
  fetchJson,
  fetchMatchScopes,
  fetchPlayerIdentities,
  fetchPlayerIdentity,
  fetchPlayerTeamMemberships,
  fetchPlayoffSeries,
  fetchTeamScopes,
  type MatchScope,
  type PlayerIdentity,
  type PlayerIdentityResult,
  type PlayerTeamMembership,
  type PlayoffSeriesResponse,
  patchJson,
  postJson,
  searchTracks,
  type TeamRosterPlayer,
  type TeamScope,
  type TrackOption,
} from "../../api";
import { BackToHomeLink } from "../../components/BackToHomeLink";
import { LeagueHeaderControls } from "../../components/LeagueHeaderControls";
import { useLeague } from "../../context/LeagueContext";
import { useAdminSession } from "../../hooks/useAdminSession";
import type { MatchDetail } from "../match-history/matchHistoryViews";
import type { MatchEditorSchedule } from "../schedule/scheduleTypes";
import BulkResultsImageDialog from "./BulkResultsImageDialog";
import {
  defaultTableSettings,
  EditorMatchTable,
  LiveMatchTable,
  MatchTableControls,
} from "./EditorMatchTable";
import ExistingPlayerPicker from "./ExistingPlayerPicker";
import ImageExtractionUploader from "./image-extraction/ImageExtractionUploader";
import { LorenziTableButton } from "./LorenziTableDialog";
import {
  allPlayers,
  blankMatch,
  compileMatch,
  defaultRoleForPosition,
  expectedRoomSize,
  isScrimmageMatch,
  isScrimmageTrackPool,
  type MatchJson,
  type MatchNumbers,
  type MatchPlayerJson,
  normalizeMatchForEditor,
  parseMatchJson,
  type RaceDraft,
  racesFromMatch,
  SCORE_TABLES,
  scoreForPosition,
  scrimmageMatch,
  scrimmageTrackPools,
  type TeamJson,
  teamColor,
  teamTag,
} from "./matchJsonEditorModel";
import { editorInputClass as inputClass } from "./matchJsonEditorStyles";
import {
  type ApprovalDecision,
  type CommitResult,
  clone,
  download,
  type EditSummary,
  findTeamScope,
  type IdentityState,
  type Issue,
  type IssueField,
  isFfa,
  metadataValue,
  type NewEntry,
  newEntryDescription,
  normalized,
  numberValue,
  type PreviewMetadata,
  type PreviewResponse,
  type ReviewSubmissionReceipt,
  type TeamIdentityResolution,
  validation,
  validFriendCode,
} from "./matchJsonEditorValidation";
import PasteRosterPanel from "./PasteRosterPanel";
import RaceTrackField, { type RaceTrackCatalog, TrackSuggestions } from "./RaceTrackField";
import { resultsImageCopy, resultsImportPath, scanResultsImage } from "./raceResultsImage";
import { planExtractedResults, type RecognizedResultRow } from "./raceResultsImport";
import { addPastedRoster } from "./rosterImport";
import TeamRosterPool from "./TeamRosterPool";
import TeamScopePool from "./TeamScopePool";
import { UnaccountedScoreEntry } from "./UnaccountedScoreEntry";
import { hasAggregateScores, resetScoreEntries } from "./unaccountedMatchModel";

const smallLabel = "text-xs font-semibold uppercase text-gray-400";
const disabledMetadataClass = `${inputClass} disabled:cursor-not-allowed disabled:opacity-40`;

function LockIcon(): React.JSX.Element {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      className="h-4 w-4 shrink-0 text-gray-400"
    >
      <rect x="5" y="10" width="14" height="11" rx="2" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3" />
    </svg>
  );
}

function ReadOnlyControl({
  invalid = false,
  label,
  locked = false,
  value,
}: {
  invalid?: boolean;
  label: string;
  locked?: boolean;
  value: string | number;
}): React.JSX.Element {
  return (
    <div className="relative mt-1">
      <input
        type="text"
        readOnly
        value={value}
        aria-invalid={invalid || undefined}
        aria-label={`${label}, ${locked ? "locked" : "assigned automatically"}`}
        className={`w-full cursor-default rounded-md border bg-black/40 px-3 py-2 text-gray-200 outline-none ${invalid ? "border-red-400/70" : "border-white/15"} ${locked ? "pr-10" : ""}`}
      />
      {locked && (
        <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center">
          <LockIcon />
        </span>
      )}
    </div>
  );
}

function mergeAdditionLogs(current: DatabaseAddition[], incoming: DatabaseAddition[]) {
  const byId = new Map(current.map((entry) => [entry.id, entry]));
  for (const entry of incoming) byId.set(entry.id, entry);
  return Array.from(byId.values())
    .sort((left, right) => right.id - left.id)
    .slice(0, 100);
}

function fieldHasError(issues: Issue[], field: IssueField): boolean {
  return issues.some((issue) => issue.field === field && issue.level === "error");
}

function lookupFailure(error: unknown, context: string, level: Issue["level"] = "error"): Issue {
  return { level, message: error instanceof Error ? `${context}: ${error.message}` : context };
}

function FieldIssues({
  field,
  issues,
}: {
  field: IssueField;
  issues: Issue[];
}): React.JSX.Element | null {
  const matchingIssues = issues.filter((issue) => issue.field === field);
  if (matchingIssues.length === 0) return null;
  return (
    <div className="mt-1 space-y-1">
      {matchingIssues.map((issue) => (
        <p
          key={`${issue.level}:${issue.message}`}
          className={`text-xs ${issue.level === "error" ? "text-red-300" : "text-amber-300"}`}
        >
          {issue.message}
        </p>
      ))}
    </div>
  );
}

import { type Fixture, TournamentDraft, TournamentEntry } from "./TournamentEntry";
export default function MatchJsonEditor(): React.JSX.Element {
  const [params] = useSearchParams();
  const { activeSlug: event } = useLeague();
  const host = params.get("league");
  if (event !== null) {
    if (!event || (host !== "ctc" && host !== "gsc") || params.has("edit_match"))
      return <p>Select the tournament and host.</p>;
    return (
      <TournamentEntry
        key={JSON.stringify([host, event])}
        host={host}
        event={event}
        render={(fixture) => <Editor key={fixture.draft} fixture={fixture} />}
      />
    );
  }
  return <Editor />;
}

function Editor({ fixture }: { fixture?: Fixture }): React.JSX.Element {
  const auth = useAdminSession();
  const isEvent = Boolean(fixture);

  const { league: currentLeague, setLeague, leaguePath } = useLeague();
  const league = fixture?.host === "ctc" ? "ctc" : fixture?.host === "gsc" ? "gsc" : currentLeague;
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const editMatchIdValue = fixture ? 0 : Number(searchParams.get("edit_match"));
  const editMatchId =
    Number.isInteger(editMatchIdValue) && editMatchIdValue > 0 ? editMatchIdValue : null;
  const editingId = editMatchId ?? fixture?.correction?.id;
  const [match, setMatch] = useState<MatchJson>(
    () => fixture?.initial ?? { ...clone(blankMatch), league }
  );
  const scrimmage = isScrimmageMatch(match);
  const defaultTrackPool = league === "ctc" ? "custom" : "regular";
  const scrimmageTrackPool = match.scrimmage_track_pool ?? defaultTrackPool;
  const scrimmageLeague = scrimmage ? scrimmageTrackPools[scrimmageTrackPool].league : null;
  const canViewDatabaseLog =
    !scrimmage &&
    auth.session?.authenticated === true &&
    (auth.session.admin?.role === "admin" || auth.session.admin?.role === "owner");
  const [loadedMatchNumbers, setLoadedMatchNumbers] = useState<MatchNumbers>();
  const [races, setRaces] = useState<RaceDraft[]>(() =>
    racesFromMatch(fixture?.initial ?? { ...clone(blankMatch), league })
  );
  const [fileName, setFileName] = useState(
    fixture?.correction
      ? `Editing match ${editingId}: ${fixture.initial.match_label}`
      : "New match JSON"
  );
  const [identityStates, setIdentityStates] = useState<Record<string, IdentityState>>({});
  const [trackOptions, setTrackOptions] = useState<TrackOption[]>([]);
  const [tracksLoaded, setTracksLoaded] = useState(false);
  const [lookupIssues, setLookupIssues] = useState<Record<string, Issue>>({});
  const setLookupIssue = useCallback((key: string, issue: Issue | null) => {
    setLookupIssues((current) => {
      if (!issue && !(key in current)) return current;
      const next = { ...current };
      if (issue) next[key] = issue;
      else delete next[key];
      return next;
    });
  }, []);
  const reportPlayerSearchError = useCallback(
    (message: string | null) => {
      setLookupIssue("player-search", message ? { level: "error", message } : null);
    },
    [setLookupIssue]
  );
  const [matchScopes, setMatchScopes] = useState<MatchScope[]>([]);
  const [scopesLoaded, setScopesLoaded] = useState(false);
  const [playoffContext, setPlayoffContext] = useState<PlayoffSeriesResponse | null>(null);
  const [playoffContextStatus, setPlayoffContextStatus] = useState<
    "idle" | "loading" | "loaded" | "error"
  >("idle");
  const [teamScopes, setTeamScopes] = useState<TeamScope[]>([]);
  const [teamsLoaded, setTeamsLoaded] = useState(false);
  const [raceView, setRaceView] = useState<"one" | "all">("one");
  const [activeRace, setActiveRace] = useState(0);
  const [resultsImport, setResultsImport] = useState<{
    index: number;
    race: RaceDraft;
    open: boolean;
  }>();
  const [bulkOpen, setBulkOpen] = useState(false);
  const [extractionResult, setExtractionResult] = useState<{ race: RaceDraft; added: number }>();
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pastePanelOpen, setPastePanelOpen] = useState(false);
  const [pastedJson, setPastedJson] = useState("");
  const [pasteRosterOpen, setPasteRosterOpen] = useState(false);
  const [draggedPlayer, setDraggedPlayer] = useState<string | null>(null);
  const [tablePreview, setTablePreview] = useState<MatchDetail | null>(null);
  const [previewMetadata, setPreviewMetadata] = useState<PreviewMetadata | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [tableSettings, setTableSettings] = useState(defaultTableSettings);
  const [newEntries, setNewEntries] = useState<NewEntry[]>([]);
  const [approvalDecisions, setApprovalDecisions] = useState<Record<string, ApprovalDecision>>({});
  const [playerIdentityLinks, setPlayerIdentityLinks] = useState<Record<string, number | "create">>(
    {}
  );
  const [teamIdentityResolutions, setTeamIdentityResolutions] = useState<
    Record<string, TeamIdentityResolution>
  >({});
  const [playerTeamMemberships, setPlayerTeamMemberships] = useState<
    Record<number, PlayerTeamMembership["teams"]>
  >({});
  const [membershipStatus, setMembershipStatus] = useState<"idle" | "loading" | "loaded" | "error">(
    "idle"
  );
  const [identityPickerKey, setIdentityPickerKey] = useState<string | null>(null);
  const [identityMappingLoading, setIdentityMappingLoading] = useState(false);
  const [identityMappingError, setIdentityMappingError] = useState<string | null>(null);
  const [approvalModalOpen, setApprovalModalOpen] = useState(false);
  const [commitLoading, setCommitLoading] = useState(false);
  const [commitAction, setCommitAction] = useState<"upload" | "review" | null>(null);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [commitResult, setCommitResult] = useState<CommitResult | null>(null);
  const [sourceFingerprint, setSourceFingerprint] = useState<string | null>(null);
  const [editSummary, setEditSummary] = useState<EditSummary | null>(null);
  const [editSummaryOpen, setEditSummaryOpen] = useState(false);
  const [editReloading, setEditReloading] = useState(false);
  const [submissionReceipt, setSubmissionReceipt] = useState<ReviewSubmissionReceipt | null>(null);
  const [warningsAcknowledged, setWarningsAcknowledged] = useState(false);
  const [reviewSubmissionId, setReviewSubmissionId] = useState<string | null>(null);
  const [correctionReason, setCorrectionReason] = useState("");
  const pendingReview = fixture?.review ?? reviewSubmissionId;
  const publicApi = fixture ? `/api${fixture.path}` : "/api";
  const adminApi = fixture ? `/api/admin${fixture.path}` : "/api/admin";
  const correctionApi = fixture?.correction ? `${adminApi}/matches/${fixture.correction.id}` : null;
  const matchesApi = editMatchId ? `/api/admin/matches/${editMatchId}` : `${publicApi}/matches`;
  const entryApi = `${matchesApi}/new-entries`;
  const sourceHash = fixture?.correction?.fingerprint ?? sourceFingerprint;
  const canSwitchMode = !fixture && !editMatchId && !reviewSubmissionId;
  const modeSwitchDisabled = previewLoading || commitLoading || identityMappingLoading;
  const [additionLogs, setAdditionLogs] = useState<DatabaseAddition[]>([]);
  const [additionStreamStatus, setAdditionStreamStatus] = useState<
    "connecting" | "live" | "reconnecting"
  >("connecting");
  const fileInput = useRef<HTMLInputElement>(null);
  const previewSection = useRef<HTMLElement>(null);
  const scrollToPreviewAfterReview = useRef(false);
  const queriedTrackNames = useRef(new Set<string>());
  const trackCatalog = useRef({ league: "" });
  const editorVersion = useRef(0);
  const warningFingerprint = useRef("");

  const players = useMemo(() => allPlayers(match), [match]);
  const playerMap = useMemo(
    () => new Map(players.map((entry) => [entry.playerKey, entry])),
    [players]
  );
  const duplicateMiiNames = useMemo(() => {
    const counts = new Map<string, number>();
    players.forEach(({ player }) => {
      const key = (player.mii_name || "").trim().toLowerCase();
      if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    });
    return counts;
  }, [players]);
  const compiled = useMemo(() => {
    const document = compileMatch(match, races, loadedMatchNumbers);
    if (fixture) {
      document.tournament = fixture.slot.blocked ? match.tournament : fixture.empty.tournament;
    }
    if (fixture && !fixture.slot.blocked) {
      document.match_label = fixture.empty.match_label;
      document.scheduled_start = fixture.slot.start ?? undefined;
    }
    return document;
  }, [match, races, loadedMatchNumbers, fixture]);
  const unaccounted = match.score_source === "unaccounted";
  const specialResult = match.result_type === "free_win" || match.result_type === "mutual_tie";
  const identityChecksPending =
    !scrimmage &&
    !specialResult &&
    players.some(
      ({ playerKey, friendCode }) =>
        validFriendCode(friendCode) &&
        (!identityStates[playerKey] || identityStates[playerKey].status === "checking")
    );
  const selectedPlayoffSeries = useMemo(
    () =>
      playoffContext?.series.find(
        (series) =>
          series.stage === match.playoff_stage &&
          series.series_number === match.playoff_series_number
      ) ?? null,
    [match.playoff_series_number, match.playoff_stage, playoffContext]
  );
  const deterministicSeriesMatchNumber = selectedPlayoffSeries
    ? (Array.from({ length: selectedPlayoffSeries.best_of }, (_, index) => index + 1).find(
        (number) =>
          !selectedPlayoffSeries.matches.some((entry) => entry.series_match_number === number)
      ) ?? selectedPlayoffSeries.best_of)
    : 1;
  const playoffSeriesNumberLocked =
    match.playoff_stage === "finals" ||
    (match.playoff_stage === "semifinals" && match.playoff_format === "three_team");
  const configuredPlayerIds = useMemo(
    () =>
      Array.from(
        new Set(
          players
            .map(
              (player) =>
                identityStates[player.playerKey]?.identity?.player_id ??
                playerIdentityLinks[player.friendCode]
            )
            .filter((playerId): playerId is number => typeof playerId === "number")
        )
      ),
    [players, identityStates, playerIdentityLinks]
  );
  const configuredPlayerIdsKey = [...configuredPlayerIds].sort((a, b) => a - b).join(",");
  const availableTeams = useMemo(
    () =>
      fixture
        ? fixture.teams
        : teamScopes.filter(
            (scope) =>
              normalized(scope.league) === normalized(match.league) &&
              normalized(scope.season) === normalized(match.season) &&
              normalized(scope.division) === normalized(match.division)
          ),
    [fixture, match.division, match.league, match.season, teamScopes]
  );
  const assignedEntryIds = useMemo(
    () =>
      new Set(
        Object.entries(match.teams ?? {}).flatMap(([teamKey, team]) => {
          const resolved = findTeamScope(availableTeams, teamTag(teamKey, team));
          return resolved ? [resolved.team_season_entry_id] : [];
        })
      ),
    [availableTeams, match.teams]
  );
  const selectedGames = useMemo(
    () =>
      fixture?.games?.filter(
        (game) =>
          assignedEntryIds.size === 2 &&
          game.teams.length === 2 &&
          game.teams.every((id) => assignedEntryIds.has(id))
      ) ?? [],
    [fixture, assignedEntryIds]
  );
  const openGames = selectedGames
    .filter((game) => !game.blocked)
    .sort((a, b) => Number(a.number) - Number(b.number));
  const importedKey = (match.tournament as { key?: string } | undefined)?.key;
  const nextGame =
    fixture?.slot.blocked && importedKey
      ? openGames.find((game) => game.key === importedKey)
      : openGames[0];
  const selectedSlot = fixture && selectedGames.includes(fixture.slot);
  const lastPlacement = useRef<string | null>(null);
  useEffect(() => {
    if (
      !fixture?.choose ||
      !nextGame ||
      selectedSlot ||
      commitResult ||
      submissionReceipt ||
      commitLoading
    )
      return;
    const hasResults =
      specialResult ||
      fileName !== "New match JSON" ||
      players.length > 0 ||
      races.some((r) => r.trackName || r.placements.some(Boolean)) ||
      match.review_notes ||
      match.rxx?.some(Boolean);
    if (hasResults && !fixture.slot.blocked) return;
    if (!importedKey && hasResults && selectedGames.length > 1) return;
    const attempt = JSON.stringify([fixture.draft, nextGame.key, compiled]);
    if (lastPlacement.current === attempt) return;
    lastPlacement.current = attempt;
    fixture.choose(nextGame.key, fixture.slot.blocked && hasResults ? compiled : undefined);
  }, [
    fixture,
    nextGame,
    selectedSlot,
    compiled,
    players,
    races,
    match,
    fileName,
    specialResult,
    selectedGames.length,
    importedKey,
    commitLoading,
    commitResult,
    submissionReceipt,
  ]);
  const selectionMessage =
    fixture?.games && !selectedSlot
      ? assignedEntryIds.size === 2
        ? openGames.length
          ? "Choose the scheduled meeting and game."
          : (selectedGames[0]?.blocked ?? "These teams are not scheduled to play in this round.")
        : "Choose both teams before submitting for review."
      : fixture?.slot.blocked;
  const scheduleLeague = normalized(match.league);
  const scheduleSeason = normalized(match.season);
  const scheduleDivision = normalized(match.division);
  const canLookUpFixtures =
    !isEvent && !scrimmage && match.match_type !== "playoff" && availableTeams.length > 0;
  const fixtureScope = canLookUpFixtures
    ? `${scheduleLeague}:${scheduleSeason}:${scheduleDivision}`
    : "";
  const [publishedSchedule, setPublishedSchedule] = useState<{
    scope: string;
    data: MatchEditorSchedule;
  } | null>(null);
  useEffect(() => {
    if (!fixtureScope || !scheduleLeague || !scheduleSeason || !scheduleDivision) return;
    let active = true;
    fetchJson<MatchEditorSchedule>("/api/schedule", {
      league: scheduleLeague,
      season: scheduleSeason,
      division: scheduleDivision,
      include_match_numbers: 1,
    })
      .then((data) => {
        if (active) setPublishedSchedule({ scope: fixtureScope, data });
      })
      .catch(() => {
        if (active) setPublishedSchedule(null);
      });
    return () => {
      active = false;
    };
  }, [fixtureScope, scheduleLeague, scheduleSeason, scheduleDivision]);
  const fixtureData = fixtureScope === publishedSchedule?.scope ? publishedSchedule.data : null;
  const recordedMatches = (fixtureData?.recorded_matches ?? []).filter(
    (recorded) =>
      recorded.id !== editMatchId && recorded.teams.some((entry) => assignedEntryIds.has(entry))
  );
  const occupiedNumbers = new Set(recordedMatches.map((recorded) => recorded.number));
  const enteredTeams = Object.entries(match.teams ?? {});
  const hasEnteredPair =
    enteredTeams.length === 2 && enteredTeams.every(([key, team]) => teamTag(key, team).trim());
  const fixtureOptions =
    fixtureData?.schedule && hasEnteredPair && assignedEntryIds.size === 2
      ? fixtureData.schedule.weeks.flatMap((week, index) =>
          week.fixtures.flatMap((fixture) => {
            const existing = fixtureData.results[fixture.id];
            if (
              !fixture.teams.every((entry) => assignedEntryIds.has(entry)) ||
              occupiedNumbers.has(fixture.number) ||
              (existing && existing.id !== editMatchId)
            )
              return [];
            const context =
              fixtureData.schedule.format === "single_round_robin" ? "" : ` · Week ${index + 1}`;
            return [{ number: fixture.number, context }];
          })
        )
      : [];
  const suggestedNumber = fixtureOptions.length === 1 ? fixtureOptions[0].number : undefined;
  useEffect(() => {
    if (fixture || suggestedNumber === undefined || editMatchId || reviewSubmissionId) return;
    setMatch((current) =>
      current.match_number == null ? { ...current, match_number: suggestedNumber } : current
    );
  }, [editMatchId, reviewSubmissionId, suggestedNumber, fixture]);
  const enteredNumber = match.match_number ?? 0;
  const occupiedInEnteredNumber = new Set(
    recordedMatches
      .filter(({ number }) => number === enteredNumber)
      .flatMap(({ teams }) => teams.filter((entry) => assignedEntryIds.has(entry)))
  );
  const occupiedTeamTags = availableTeams
    .filter((team) => occupiedInEnteredNumber.has(team.team_season_entry_id))
    .map((team) => team.clan_tag || team.display_name);
  const fixtureMismatch =
    Number.isInteger(enteredNumber) &&
    enteredNumber > 0 &&
    fixtureData?.schedule &&
    teamsLoaded &&
    hasEnteredPair &&
    !fixtureOptions.some(({ number }) => number === enteredNumber);
  const matchNumberError = occupiedTeamTags.length
    ? `M${enteredNumber} already has a result for ${occupiedTeamTags.join(", ")}.`
    : fixtureMismatch
      ? `M${enteredNumber} is unavailable for these teams on the published schedule.`
      : null;

  const unusualTeamIssues = useMemo<Issue[]>(() => {
    if (scrimmage || isEvent) return [];
    if (membershipStatus === "error") {
      return [
        {
          level: "error",
          message:
            "Player team memberships could not be checked. Reload the editor before reviewing this match.",
        },
      ];
    }
    if (membershipStatus !== "loaded") return [];

    const selectedTeamScopes = teamScopes.filter(
      (scope) =>
        normalized(scope.league) === normalized(match.league) &&
        normalized(scope.season) === normalized(match.season) &&
        normalized(scope.division) === normalized(match.division)
    );
    const warnedPlayerIds = new Set<number>();
    return players.flatMap((entry): Issue[] => {
      const playerId =
        identityStates[entry.playerKey]?.identity?.player_id ??
        playerIdentityLinks[entry.friendCode];
      if (typeof playerId !== "number" || warnedPlayerIds.has(playerId)) return [];

      const currentTeam = match.teams?.[entry.teamKey];
      const currentTag = currentTeam ? teamTag(entry.teamKey, currentTeam) : entry.teamKey;
      const currentTeamScope = findTeamScope(selectedTeamScopes, currentTag);
      const recordedTeams = playerTeamMemberships[playerId] ?? [];
      if (
        !currentTeamScope ||
        recordedTeams.length === 0 ||
        recordedTeams.some(
          (team) => team.team_season_entry_id === currentTeamScope.team_season_entry_id
        )
      ) {
        return [];
      }

      warnedPlayerIds.add(playerId);
      const playerName =
        entry.player.lounge_name ||
        entry.player.table_name ||
        entry.player.mii_name ||
        identityStates[entry.playerKey]?.identity?.canonical_name ||
        entry.friendCode;
      const recordedTeamNames = recordedTeams
        .map((team) => team.clan_tag || team.canonical_tag || team.display_name)
        .join(", ");
      const currentTeamName =
        currentTeamScope.clan_tag ||
        currentTeamScope.canonical_tag ||
        currentTeamScope.display_name;
      return [
        {
          level: "warning",
          message: `${playerName} (player ID ${playerId}) is recorded for ${recordedTeamNames} in ${match.league} ${match.season} ${match.division}, but is assigned to ${currentTeamName} in this match. Review and acknowledge this unusual team assignment.`,
        },
      ];
    });
  }, [
    identityStates,
    isEvent,
    match,
    membershipStatus,
    playerIdentityLinks,
    players,
    playerTeamMemberships,
    scrimmage,
    teamScopes,
  ]);
  const issues = useMemo<Issue[]>(
    () => [
      ...validation(
        match,
        races,
        identityStates,
        matchScopes,
        scopesLoaded,
        teamScopes,
        teamsLoaded,
        trackOptions,
        tracksLoaded,
        newEntries,
        approvalDecisions,
        playoffContext,
        playoffContextStatus !== "error",
        compiled,
        fixture && {
          host: fixture.host,
          round: fixture.slot.round,
        }
      ),
      ...(selectionMessage ? [{ level: "error" as const, message: selectionMessage }] : []),
      ...(fixture && !tracksLoaded && !specialResult
        ? [
            {
              level: "error" as const,
              message: "Loading host tracks. Reload the draw if loading fails.",
            },
          ]
        : []),
      ...(correctionApi && !correctionReason.trim()
        ? [{ level: "error" as const, message: "Provide a correction reason before review." }]
        : []),
      ...unusualTeamIssues,
      ...(matchNumberError
        ? [{ level: "error" as const, field: "match_number" as const, message: matchNumberError }]
        : []),
      ...(previewMetadata?.submission_warnings ?? []).map(
        (message): Issue => ({ level: "warning", message })
      ),
    ],
    [
      match,
      races,
      identityStates,
      matchScopes,
      scopesLoaded,
      teamScopes,
      teamsLoaded,
      trackOptions,
      tracksLoaded,
      newEntries,
      approvalDecisions,
      playoffContext,
      playoffContextStatus,
      compiled,
      fixture,
      selectionMessage,
      correctionApi,
      correctionReason,
      specialResult,
      unusualTeamIssues,
      matchNumberError,
      previewMetadata?.submission_warnings,
    ]
  );
  const configuredFriendCodes = useMemo(
    () => players.map((player) => player.friendCode),
    [players]
  );
  // Request failures are visible diagnostics, but must not disable the action
  // that retries them. Match-validation issues continue to gate submission.
  const displayedIssues = useMemo(() => {
    const caughtErrors = (
      scrimmage
        ? [loadError]
        : [loadError, previewError, commitError, identityMappingError, auth.session?.error]
    )
      .filter((message): message is string => Boolean(message))
      .map((message): Issue => ({ level: "error", message }));
    const identityIssues = players.flatMap(({ friendCode, playerKey }): Issue[] => {
      const identity = identityStates[playerKey];
      return identity?.message && (identity.status === "conflict" || identity.status === "new")
        ? [
            {
              level: identity.status === "conflict" ? "error" : "warning",
              message: `${friendCode}: ${identity.message}`,
            },
          ]
        : [];
    });
    const resultWarnings: Issue[] = [];
    if (tablePreview?.review_notes || tablePreview?.import_status === "needs_review") {
      resultWarnings.push({
        level: "warning",
        message:
          tablePreview.review_notes || "The server marked this match for administrator review.",
      });
    }
    if (commitResult?.archive_status === "repair_required") {
      resultWarnings.push({
        level: "warning",
        message: commitResult.message || "Match saved; archive reconciliation is required.",
      });
    }
    return Array.from(
      new Map(
        [
          ...issues,
          ...caughtErrors,
          ...(scrimmage ? [] : Object.values(lookupIssues)),
          ...identityIssues,
          ...resultWarnings,
        ].map((issue) => [`${issue.level}:${issue.message}`, issue])
      ).values()
    );
  }, [
    issues,
    loadError,
    previewError,
    commitError,
    identityMappingError,
    lookupIssues,
    players,
    identityStates,
    auth.session?.error,
    scrimmage,
    tablePreview,
    commitResult,
  ]);
  const duplicatePlayerLabels = useMemo(() => {
    const playersByIdentity = new Map<number, typeof players>();
    players.forEach((player) => {
      const playerId =
        identityStates[player.playerKey]?.identity?.player_id ??
        playerIdentityLinks[player.friendCode];
      if (typeof playerId !== "number") return;
      const group = playersByIdentity.get(playerId) ?? [];
      group.push(player);
      playersByIdentity.set(playerId, group);
    });

    const labels = new Map<string, string>();
    playersByIdentity.forEach((group) => {
      if (group.length < 2) return;
      group.forEach((player) => {
        const other = group.find((candidate) => candidate.playerKey !== player.playerKey);
        if (!other) return;
        labels.set(
          player.playerKey,
          other.player.lounge_name ||
            other.player.table_name ||
            other.player.mii_name ||
            other.friendCode
        );
      });
    });
    return labels;
  }, [players, identityStates, playerIdentityLinks]);

  const discardPreview = useCallback((): void => {
    setTablePreview(null);
    setPreviewMetadata(null);
    setPreviewError(null);
    setCommitError(null);
    setEditSummary(null);
    setEditSummaryOpen(false);
  }, []);
  const reviewInput = JSON.stringify([
    compiled,
    playerIdentityLinks,
    teamIdentityResolutions,
    approvalDecisions,
    correctionReason,
    sourceHash,
  ]);
  const priorInput = useRef(reviewInput);
  useLayoutEffect(() => {
    if (reviewInput === priorInput.current) return;
    priorInput.current = reviewInput;
    editorVersion.current++;
    setPreviewLoading(false);
    setWarningsAcknowledged(false);
    discardPreview();
  }, [reviewInput, discardPreview]);

  useEffect(() => {
    const currentFingerprint = issues
      .filter((issue) => issue.level === "warning")
      .map((issue) => issue.message)
      .sort()
      .join("\n");
    if (warningFingerprint.current === currentFingerprint) return;
    warningFingerprint.current = currentFingerprint;
    setWarningsAcknowledged(false);
  }, [issues]);

  useEffect(() => {
    const scopeExists =
      !scrimmage &&
      scopesLoaded &&
      matchScopes.some(
        (scope) =>
          normalized(scope.league) === normalized(match.league) &&
          normalized(scope.season) === normalized(match.season) &&
          normalized(scope.division) === normalized(match.division)
      );
    if (!scopeExists || (!identityChecksPending && !configuredPlayerIdsKey)) {
      setPlayerTeamMemberships({});
      setMembershipStatus("idle");
      setLookupIssue("memberships", null);
      return;
    }

    if (identityChecksPending) {
      setPlayerTeamMemberships({});
      setMembershipStatus("loading");
      return;
    }
    let cancelled = false;
    setMembershipStatus("loading");
    fetchPlayerTeamMemberships({
      league: match.league ?? "",
      season: match.season ?? "",
      division: match.division ?? "",
      player_ids: configuredPlayerIdsKey.split(",").map(Number),
    })
      .then((memberships) => {
        if (cancelled) return;
        setPlayerTeamMemberships(
          Object.fromEntries(
            memberships.map((membership) => [membership.player_id, membership.teams])
          )
        );
        setMembershipStatus("loaded");
        setLookupIssue("memberships", null);
      })
      .catch((error) => {
        if (cancelled) return;
        setPlayerTeamMemberships({});
        setMembershipStatus("error");
        setLookupIssue(
          "memberships",
          lookupFailure(error, "Player team memberships could not be checked")
        );
      });
    return () => {
      cancelled = true;
    };
  }, [
    configuredPlayerIdsKey,
    identityChecksPending,
    match.division,
    match.league,
    match.season,
    matchScopes,
    scopesLoaded,
    scrimmage,
    setLookupIssue,
  ]);

  useEffect(() => {
    if (fixture) return;
    let storedDraft: string | null;
    try {
      storedDraft = sessionStorage.getItem("ctc-review-draft");
    } catch {
      setLoadError("Session storage unavailable. Download JSON before leaving.");
      return;
    }
    if (storedDraft) {
      try {
        const draft = JSON.parse(storedDraft) as {
          submissionId?: string;
          filename?: string;
          match?: MatchJson;
        };
        if (draft.match && draft.submissionId) {
          const normalizedMatch = normalizeMatchForEditor(draft.match);
          setMatch(normalizedMatch);
          setLoadedMatchNumbers({
            match_number: normalizedMatch.match_number,
            series_match_number: normalizedMatch.series_match_number,
          });
          setRaces(racesFromMatch(normalizedMatch));
          setFileName(draft.filename || "Queued match JSON");
          setReviewSubmissionId(draft.submissionId);
        }
      } catch (error) {
        if (!fixture) {
          try {
            sessionStorage.removeItem("ctc-review-draft");
          } catch {
            setLoadError("Could not discard the damaged review draft.");
            return;
          }
        }
        setLoadError(
          error instanceof Error
            ? `The saved review draft could not be restored: ${error.message}`
            : "The saved review draft could not be restored."
        );
      }
    }
    setTablePreview(null);
    setPreviewMetadata(null);
    setPreviewError(null);
    setCommitError(null);
    setCommitResult(null);
    setNewEntries([]);
    setApprovalModalOpen(false);
  }, [fixture]);

  // resetEditor intentionally is not a dependency: this load is keyed only by the requested
  // match and authenticated session, and resetEditor has no captured server state.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    if (!editMatchId || !auth.session?.authenticated) return;
    let cancelled = false;
    setLoadError(null);
    fetchJson<{
      match: MatchJson;
      source_fingerprint: string;
      manifest: { match: { label: string } };
    }>(`/api/admin/matches/${editMatchId}/management`)
      .then((response) => {
        if (cancelled) return;
        resetEditor(
          response.match,
          `Editing match ${editMatchId}: ${response.manifest.match.label}`
        );
        setSourceFingerprint(response.source_fingerprint);
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setLoadError(
            error instanceof Error ? error.message : "Could not load match for editing."
          );
      });
    return () => {
      cancelled = true;
    };
  }, [auth.session?.authenticated, editMatchId]);

  useEffect(() => {
    if (fixture) return;
    setMatch((current) =>
      isScrimmageMatch(current) || normalized(current.league) === league
        ? current
        : { ...current, league }
    );
  }, [league, fixture]);

  useEffect(() => {
    if (!editMatchId && scrimmageLeague && scrimmageLeague !== league) {
      setLeague(scrimmageLeague, { replace: true });
    }
  }, [editMatchId, league, scrimmageLeague, setLeague]);

  useEffect(() => {
    if (!tablePreview || !scrollToPreviewAfterReview.current) return;
    scrollToPreviewAfterReview.current = false;
    requestAnimationFrame(() =>
      previewSection.current?.scrollIntoView({ behavior: "smooth", block: "start" })
    );
  }, [tablePreview]);

  useEffect(() => {
    if (!canViewDatabaseLog) {
      setLookupIssue("additions", null);
      return;
    }
    let cancelled = false;
    let loading = false;
    const poll = () => {
      if (cancelled || loading || document.visibilityState !== "visible") return;
      loading = true;
      fetchDatabaseAdditions(100, fixture?.path)
        .then((history) => {
          if (!cancelled) {
            setAdditionLogs((current) => mergeAdditionLogs(current, history));
            setAdditionStreamStatus("live");
            setLookupIssue("additions", null);
          }
        })
        .catch((error) => {
          if (!cancelled) {
            setAdditionStreamStatus("reconnecting");
            setLookupIssue(
              "additions",
              lookupFailure(error, "Addition feed is reconnecting", "warning")
            );
          }
        })
        .finally(() => {
          loading = false;
        });
    };
    poll();
    document.addEventListener("visibilitychange", poll);
    const interval = window.setInterval(poll, 15_000);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", poll);
      window.clearInterval(interval);
    };
  }, [canViewDatabaseLog, fixture?.path, setLookupIssue]);

  useEffect(() => {
    let cancelled = false;
    const catalog = { league: "" };
    trackCatalog.current = catalog;
    setTracksLoaded(false);
    setTrackOptions([]);
    queriedTrackNames.current.clear();
    searchTracks(league, "", true)
      .then((tracks) => {
        if (cancelled) return;
        catalog.league = league;
        setTrackOptions(tracks);
        setTracksLoaded(true);
        setLookupIssue("tracks", null);
      })
      .catch((error) => {
        if (cancelled) return;
        setTrackOptions([]);
        setTracksLoaded(false);
        setLookupIssue("tracks", lookupFailure(error, "Track catalog could not be loaded"));
      });
    return () => {
      cancelled = true;
    };
  }, [league, setLookupIssue]);
  useEffect(() => {
    if (!tracksLoaded || trackCatalog.current.league !== league) return;
    const catalog = trackCatalog.current;
    const requestVersion = editorVersion.current;
    const isCurrent = () =>
      trackCatalog.current === catalog && editorVersion.current === requestVersion;
    const knownNames = new Set(
      trackOptions.flatMap((track) => [track.name, ...track.aliases].map(normalized))
    );
    races.forEach((race) => {
      const key = normalized(race.trackName);
      if (!key || knownNames.has(key) || queriedTrackNames.current.has(key)) return;
      queriedTrackNames.current.add(key);
      searchTracks(league, race.trackName, true)
        .then((matches) => {
          if (!isCurrent()) return;
          setLookupIssue(`track-query:${race.trackName}`, null);
          setTrackOptions((current) => {
            const ids = new Set(current.map((track) => track.track_id));
            return [...current, ...matches.filter((track) => !ids.has(track.track_id))];
          });
        })
        .catch((error) => {
          if (!isCurrent()) return;
          setLookupIssue(
            `track-query:${race.trackName}`,
            lookupFailure(error, `Track ${race.trackName} could not be checked`)
          );
        });
    });
  }, [league, races, trackOptions, tracksLoaded, setLookupIssue]);
  useEffect(() => {
    if (isEvent) return;
    fetchMatchScopes()
      .then((scopes) => {
        setMatchScopes(scopes);
        setScopesLoaded(true);
        setLookupIssue("scopes", null);
      })
      .catch((error) => {
        setMatchScopes([]);
        setScopesLoaded(false);
        setLookupIssue("scopes", lookupFailure(error, "Competition scopes could not be loaded"));
      });
  }, [setLookupIssue, isEvent]);
  useEffect(() => {
    if (!match.season || !match.division) {
      setPlayoffContext(null);
      setPlayoffContextStatus("idle");
      setLookupIssue("playoffs", null);
      return;
    }
    let cancelled = false;
    setPlayoffContext(null);
    setPlayoffContextStatus("loading");
    setMatch((current) =>
      current.match_type === "playoff" && current.playoff_format !== undefined
        ? { ...current, playoff_format: undefined }
        : current
    );
    fetchPlayoffSeries(match.league ?? "ctc", match.season, match.division)
      .then((context) => {
        if (cancelled) return;
        const editingContext = editMatchId
          ? {
              ...context,
              series: context.series.map((series) => {
                const matches = series.matches.filter((entry) => entry.match_id !== editMatchId);
                return matches.length === series.matches.length
                  ? series
                  : {
                      ...series,
                      matches,
                      status: "in_progress" as const,
                      winner_team_id: null,
                      winner_team_season_entry_id: null,
                    };
              }),
            }
          : context;
        setPlayoffContext(editingContext);
        setPlayoffContextStatus("loaded");
        setLookupIssue("playoffs", null);
        const lockedFormat = context.format?.code;
        if (lockedFormat) {
          setMatch((current) =>
            current.match_type === "playoff" && current.playoff_format !== lockedFormat
              ? { ...current, playoff_format: lockedFormat }
              : current
          );
        }
      })
      .catch((error) => {
        if (cancelled) return;
        setPlayoffContext(null);
        setPlayoffContextStatus("error");
        setLookupIssue("playoffs", lookupFailure(error, "Playoff context could not be loaded"));
      });
    return () => {
      cancelled = true;
    };
  }, [editMatchId, match.division, match.league, match.season, setLookupIssue]);

  useEffect(() => {
    if (match.match_type !== "playoff" || playoffContextStatus !== "loaded") return;
    const lockedBestOf = selectedPlayoffSeries?.best_of;
    const lockedFormat = playoffContext?.format?.code;
    if (
      match.series_match_number !== deterministicSeriesMatchNumber ||
      (lockedBestOf !== undefined && match.best_of !== lockedBestOf) ||
      (lockedFormat !== undefined && match.playoff_format !== lockedFormat)
    ) {
      setMatch((current) => ({
        ...current,
        series_match_number: deterministicSeriesMatchNumber,
        best_of: lockedBestOf ?? current.best_of ?? 3,
        playoff_format: lockedFormat ?? current.playoff_format,
      }));
    }
  }, [
    deterministicSeriesMatchNumber,
    match.best_of,
    match.match_type,
    match.playoff_format,
    match.series_match_number,
    playoffContextStatus,
    playoffContext,
    selectedPlayoffSeries,
  ]);
  useEffect(() => {
    if (
      match.match_type === "playoff" &&
      playoffSeriesNumberLocked &&
      match.playoff_series_number !== 1
    ) {
      setMatch((current) => ({ ...current, playoff_series_number: 1 }));
    }
  }, [match.match_type, match.playoff_series_number, playoffSeriesNumberLocked]);
  useEffect(() => {
    if (fixture) {
      setTeamScopes(fixture.teams);
      setTeamsLoaded(true);
      return;
    }
    fetchTeamScopes()
      .then((scopes) => {
        setTeamScopes(scopes);
        setTeamsLoaded(true);
        setLookupIssue("teams", null);
      })
      .catch((error) => {
        setTeamScopes([]);
        setTeamsLoaded(false);
        setLookupIssue("teams", lookupFailure(error, "Team catalog could not be loaded"));
      });
  }, [setLookupIssue, fixture]);

  useEffect(() => {
    if (scrimmage) return;
    const pending = players.filter(
      ({ playerKey, friendCode }) => validFriendCode(friendCode) && !identityStates[playerKey]
    );
    if (pending.length === 0) return;

    setIdentityStates((current) => ({
      ...current,
      ...Object.fromEntries(
        pending.map(({ playerKey }) => [playerKey, { status: "checking" as const }])
      ),
    }));

    const requestVersion = editorVersion.current;
    const applyStates = (updates: Record<string, IdentityState>) => {
      if (editorVersion.current !== requestVersion) return;
      setIdentityStates((current) => ({
        ...current,
        ...Object.fromEntries(
          Object.entries(updates).filter(([key]) => current[key]?.status === "checking")
        ),
      }));
    };
    const stateFor = (result: PlayerIdentityResult): IdentityState =>
      result.results.length === 1
        ? { status: "confirmed", identity: result.results[0] }
        : result.results.length === 0
          ? {
              status: "new",
              message:
                result.mkc_lookup?.status === "found"
                  ? `Not found in the database; MKCentral profile: ${result.mkc_lookup.mkc_name}`
                  : result.mkc_lookup?.status === "not_found"
                    ? "Not found in the database or MKCentral"
                    : result.mkc_lookup?.status === "lookup_failed"
                      ? `Not found in the database; ${result.mkc_lookup.error ?? "MKCentral lookup failed"}`
                      : result.mkc_lookup?.status === "ambiguous"
                        ? `Not found in the database; ${result.mkc_lookup.error ?? "MKCentral returned multiple matches"}`
                        : "Not found in database",
            }
          : { status: "conflict", message: "Multiple matches" };
    const failedState = (error: unknown): IdentityState => ({
      status: "conflict",
      message: error instanceof Error ? error.message : "Lookup failed",
    });

    fetchPlayerIdentities(pending.map(({ friendCode }) => friendCode))
      .then(async (results) => {
        if (editorVersion.current !== requestVersion) return;
        const updates: Record<string, IdentityState> = {};
        const unresolved = new Set<string>();
        for (const { playerKey, friendCode } of pending) {
          const result = results[friendCode];
          if (!result) updates[playerKey] = failedState(new Error("Missing identity result"));
          else if (result.results.length) updates[playerKey] = stateFor(result);
          else unresolved.add(friendCode);
        }
        applyStates(updates);
        // Keep existing MKCentral enrichment for unknown codes, with at most two
        // requests in flight. Known players need only the database batch.
        const remaining = Array.from(unresolved);
        const enrich = async () => {
          while (remaining.length && editorVersion.current === requestVersion) {
            const code = remaining.shift();
            if (!code) return;
            let state: IdentityState;
            try {
              state = stateFor(await fetchPlayerIdentity(code));
            } catch (error) {
              state = failedState(error);
            }
            applyStates(
              Object.fromEntries(
                pending
                  .filter(({ friendCode }) => friendCode === code)
                  .map(({ playerKey }) => [playerKey, state])
              )
            );
          }
        };
        await Promise.all([enrich(), enrich()]);
      })
      .catch((error) => {
        applyStates(
          Object.fromEntries(pending.map(({ playerKey }) => [playerKey, failedState(error)]))
        );
      });
  }, [players, identityStates, scrimmage]);

  function updateMatch(patch: Partial<MatchJson>): void {
    if (previewMetadata && "match_number" in patch && patch.match_number !== match.match_number) {
      discardPreview();
    }
    setMatch((current) => ({ ...current, ...patch }));
  }
  function updateTeam(teamKey: string, updater: (team: TeamJson) => TeamJson): void {
    setMatch((current) => ({
      ...current,
      teams: { ...current.teams, [teamKey]: updater(current.teams?.[teamKey] ?? { players: {} }) },
    }));
  }
  function movePlayer(playerKey: string, targetTeamKey: string): void {
    const separator = playerKey.lastIndexOf("::");
    if (separator < 0) return;

    const sourceTeamKey = playerKey.slice(0, separator);
    const friendCode = playerKey.slice(separator + 2);
    if (!friendCode || sourceTeamKey === targetTeamKey) return;

    const sourceTeam = match.teams?.[sourceTeamKey];
    const targetTeam = match.teams?.[targetTeamKey];
    const player = sourceTeam?.players?.[friendCode];
    if (!sourceTeam || !targetTeam || !player) return;
    if (targetTeam.players?.[friendCode]) {
      window.alert(
        `${friendCode} is already configured on ${teamTag(targetTeamKey, targetTeam) || targetTeamKey}.`
      );
      return;
    }

    const nextPlayerKey = `${targetTeamKey}::${friendCode}`;
    setMatch((current) => {
      const currentSource = current.teams?.[sourceTeamKey];
      const currentTarget = current.teams?.[targetTeamKey];
      const currentPlayer = currentSource?.players?.[friendCode];
      if (!currentSource || !currentTarget || !currentPlayer) return current;

      const sourceEntries = Object.entries(currentSource.players ?? {});
      const sourceIndex = sourceEntries.findIndex(([code]) => code === friendCode);
      if (sourceIndex < 0) return current;
      sourceEntries.splice(sourceIndex, 1);

      const targetEntries = Object.entries(currentTarget.players ?? {});
      const targetTag = teamTag(targetTeamKey, currentTarget) || targetTeamKey;
      targetEntries.push([friendCode, { ...currentPlayer, tag: targetTag }]);
      return {
        ...current,
        teams: {
          ...current.teams,
          [sourceTeamKey]: {
            ...currentSource,
            players: Object.fromEntries(sourceEntries),
          },
          [targetTeamKey]: {
            ...currentTarget,
            players: Object.fromEntries(targetEntries),
          },
        },
      };
    });
    setRaces((current) =>
      current.map((race) => ({
        ...race,
        placements: race.placements.map((placement) =>
          placement?.playerKey === playerKey
            ? { ...placement, playerKey: nextPlayerKey }
            : placement
        ),
        unplacedResults: race.unplacedResults.map((result) =>
          result.playerKey === playerKey ? { ...result, playerKey: nextPlayerKey } : result
        ),
      }))
    );
    setIdentityStates((current) => {
      if (!(playerKey in current)) return current;
      const next = { ...current, [nextPlayerKey]: current[playerKey] };
      delete next[playerKey];
      return next;
    });
    setDraggedPlayer(null);
  }
  function removeTeam(teamKey: string): void {
    const team = match.teams?.[teamKey];
    if (!team) return;

    const label = teamTag(teamKey, team) || teamKey;
    const playerCount = Object.keys(team.players ?? {}).length;
    const playerSummary = `${playerCount} player${playerCount === 1 ? "" : "s"}`;
    if (
      !window.confirm(
        `Delete team ${label}? The team, its ${playerSummary}, and its race results will be removed.`
      )
    ) {
      return;
    }

    const playerKeyPrefix = `${teamKey}::`;
    setMatch((current) => {
      const teams = { ...current.teams };
      delete teams[teamKey];
      return { ...current, teams };
    });
    setRaces((current) =>
      current.map((race) => ({
        ...race,
        placements: race.placements.map((placement) =>
          placement?.playerKey.startsWith(playerKeyPrefix) ? null : placement
        ),
        unplacedResults: race.unplacedResults.filter(
          (result) => !result.playerKey.startsWith(playerKeyPrefix)
        ),
        missingPlayerResults: race.missingPlayerResults.filter(
          (result) => result.teamKey !== teamKey
        ),
      }))
    );
    setIdentityStates((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([key]) => !key.startsWith(playerKeyPrefix))
      )
    );
    const removedCodes = new Set(Object.keys(team.players ?? {}));
    setPlayerIdentityLinks((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([friendCode]) => !removedCodes.has(friendCode))
      )
    );
    setDraggedPlayer((current) => (current?.startsWith(playerKeyPrefix) ? null : current));
  }
  function updatePlayer(
    teamKey: string,
    code: string,
    updater: (player: MatchPlayerJson) => MatchPlayerJson
  ): void {
    updateTeam(teamKey, (team) => ({
      ...team,
      players: { ...team.players, [code]: updater(team.players?.[code] ?? {}) },
    }));
  }
  function setRace(index: number, updater: (race: RaceDraft) => RaceDraft): void {
    setRaces((current) =>
      current.map((race, raceIndex) => (raceIndex === index ? updater(race) : race))
    );
  }
  function updateRaceTrack(index: number, trackName: string): void {
    setRace(index, (race) => ({ ...race, trackName }));
  }
  function moveRace(raceIndex: number, raceNumber: number): void {
    const targetIndex = raceNumber - 1;
    if (
      !Number.isInteger(targetIndex) ||
      targetIndex < 0 ||
      targetIndex >= races.length ||
      targetIndex === raceIndex
    ) {
      return;
    }

    setRaces((current) => {
      const reordered = [...current];
      const [movedRace] = reordered.splice(raceIndex, 1);
      reordered.splice(targetIndex, 0, movedRace);
      return reordered.map((race, index) =>
        race.raceNumber === index + 1 ? race : { ...race, raceNumber: index + 1 }
      );
    });
    setActiveRace(targetIndex);
  }
  function resizeRaces(count: number): void {
    const safeCount = Math.max(1, Math.min(99, count));
    setRaces((current) => {
      const highestNumber = Math.max(0, ...current.map((race) => race.raceNumber));
      return Array.from(
        { length: safeCount },
        (_, index) =>
          current[index] ?? {
            raceNumber: highestNumber + index - current.length + 1,
            trackName: "",
            roomSize: expectedRoomSize(match.format),
            placements: Array(expectedRoomSize(match.format)).fill(null),
            unplacedResults: [],
            missingPlayerResults: [],
          }
      );
    });
    updateMatch({ races_played: safeCount });
    setActiveRace((current) => Math.min(current, safeCount - 1));
  }
  function insertRace(raceIndex: number, side: "before" | "after"): void {
    const currentRace = races[raceIndex];
    if (!currentRace) return;
    const raceNumber = currentRace.raceNumber + (side === "after" ? 1 : 0);
    const insertIndex = raceIndex + (side === "after" ? 1 : 0);
    const roomSize = expectedRoomSize(match.format);
    setRaces((current) => {
      const shifted = current.map((race) =>
        race.raceNumber >= raceNumber ? { ...race, raceNumber: race.raceNumber + 1 } : race
      );
      shifted.splice(insertIndex, 0, {
        raceNumber,
        trackName: "",
        roomSize,
        placements: Array(roomSize).fill(null),
        unplacedResults: [],
        missingPlayerResults: [],
      });
      return shifted;
    });
    setMatch((current) => ({
      ...current,
      races_played: races.length + 1,
    }));
    setActiveRace(insertIndex);
  }
  function deleteRace(raceIndex: number): void {
    const race = races[raceIndex];
    if (!race || races.length <= 1) return;
    const hasData = Boolean(
      race.trackName.trim() ||
        race.placements.some(Boolean) ||
        race.unplacedResults.length ||
        race.missingPlayerResults.length
    );
    const message = hasData
      ? `Delete Race ${race.raceNumber}? Its track and all race results will be removed.`
      : `Delete Race ${race.raceNumber}?`;
    if (!window.confirm(message)) return;

    setRaces((current) =>
      current
        .filter((_, index) => index !== raceIndex)
        .map((entry) =>
          entry.raceNumber > race.raceNumber
            ? { ...entry, raceNumber: entry.raceNumber - 1 }
            : entry
        )
    );
    setMatch((current) => ({ ...current, races_played: races.length - 1 }));
    setActiveRace((current) =>
      current > raceIndex ? current - 1 : Math.min(current, races.length - 2)
    );
  }
  function updateRoomCode(index: number, value: string): void {
    const codes = match.rxx?.length ? [...match.rxx] : [""];
    codes[index] = value;
    updateMatch({ rxx: codes });
  }
  function addRoomCode(): void {
    updateMatch({ rxx: [...(match.rxx ?? []), ""] });
  }
  function removeRoomCode(index: number): void {
    const codes = (match.rxx ?? []).filter((_, codeIndex) => codeIndex !== index);
    updateMatch({ rxx: codes.length ? codes : [""] });
  }
  function addPlayer(teamKey: string): void {
    let index = 1;
    let code = `NEW-${index}`;
    const existing = new Set(players.map((player) => player.friendCode));
    while (existing.has(code)) code = `NEW-${++index}`;
    updateTeam(teamKey, (team) => ({
      ...team,
      players: {
        ...team.players,
        [code]: {
          lounge_name: "",
          table_name: "",
          mii_name: "",
          flag: "",
          penalties: 0,
          tag: teamKey,
        },
      },
    }));
  }
  function addRosterPlayer(teamKey: string, rosterPlayer: TeamRosterPlayer): void {
    const friendCode = rosterPlayer.friend_code;
    if (!friendCode) return;
    const duplicate = players.find(
      (entry) =>
        entry.friendCode === friendCode ||
        identityStates[entry.playerKey]?.identity?.player_id === rosterPlayer.player_id
    );
    if (duplicate) {
      window.alert(
        `${rosterPlayer.canonical_name || `Player ${rosterPlayer.player_id}`} is already in this match.`
      );
      return;
    }
    const team = match.teams?.[teamKey];
    const tag = team ? teamTag(teamKey, team) || teamKey : teamKey;
    updateTeam(teamKey, (current) => ({
      ...current,
      players: {
        ...current.players,
        [friendCode]: {
          lounge_name: rosterPlayer.lounge_name || rosterPlayer.canonical_name || "",
          table_name: rosterPlayer.lounge_name || rosterPlayer.canonical_name || "",
          mii_name: rosterPlayer.mii_name || "",
          flag: rosterPlayer.flag || "",
          penalties: 0,
          tag,
        },
      },
    }));
    setIdentityStates((current) => ({
      ...current,
      [`${teamKey}::${friendCode}`]: {
        status: "confirmed",
        identity: {
          player_id: rosterPlayer.player_id,
          canonical_name: rosterPlayer.canonical_name,
          primary_friend_code: friendCode,
          friend_codes: rosterPlayer.friend_codes,
          aliases: [],
        },
      },
    }));
  }
  function renamePlayer(teamKey: string, oldCode: string, newCode: string): void {
    const oldKey = `${teamKey}::${oldCode}`;
    if (!newCode || oldCode === newCode) return;
    const duplicate = players.find(
      (player) => player.friendCode === newCode && player.playerKey !== oldKey
    );
    if (duplicate) {
      const currentPlayer = playerMap.get(oldKey);
      const currentName =
        currentPlayer?.player.lounge_name ||
        currentPlayer?.player.table_name ||
        currentPlayer?.player.mii_name ||
        "this player card";
      const duplicateName =
        duplicate.player.lounge_name ||
        duplicate.player.table_name ||
        duplicate.player.mii_name ||
        "another player card";
      setIdentityStates((current) => ({
        ...current,
        [oldKey]: {
          status: "conflict",
          message: `Friend code ${newCode} is duplicated between ${currentName} and ${duplicateName}.`,
        },
      }));
      return;
    }
    const newKey = `${teamKey}::${newCode}`;
    updateTeam(teamKey, (team) => {
      const renamedPlayers = Object.fromEntries(
        Object.entries(team.players ?? {}).map(([code, player]) => [
          code === oldCode ? newCode : code,
          player,
        ])
      );
      return { ...team, players: renamedPlayers };
    });
    setRaces((current) =>
      current.map((race) => ({
        ...race,
        placements: race.placements.map((placement) =>
          placement?.playerKey === oldKey ? { ...placement, playerKey: newKey } : placement
        ),
        unplacedResults: race.unplacedResults.map((result) =>
          result.playerKey === oldKey ? { ...result, playerKey: newKey } : result
        ),
      }))
    );
    setIdentityStates((current) => {
      const next = { ...current };
      delete next[oldKey];
      return next;
    });
    setPlayerIdentityLinks((current) => {
      if (!(oldCode in current)) return current;
      const next = { ...current, [newCode]: current[oldCode] };
      delete next[oldCode];
      return next;
    });
  }
  function removePlayer(teamKey: string, code: string): void {
    const key = `${teamKey}::${code}`;
    updateTeam(teamKey, (team) => {
      const next = { ...team.players };
      delete next[code];
      return { ...team, players: next };
    });
    setRaces((current) =>
      current.map((race) => ({
        ...race,
        placements: race.placements.map((placement) =>
          placement?.playerKey === key ? null : placement
        ),
        unplacedResults: race.unplacedResults.filter((result) => result.playerKey !== key),
      }))
    );
    setIdentityStates((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
    setPlayerIdentityLinks((current) => {
      if (!(code in current)) return current;
      const next = { ...current };
      delete next[code];
      return next;
    });
  }
  function assignPlayer(raceIndex: number, positionIndex: number, playerKey: string): void {
    if (!playerKey) return;
    setRace(raceIndex, (race) => {
      const next = [...race.placements];
      const prior = next.findIndex((placement) => placement?.playerKey === playerKey);
      const displaced = next[positionIndex];
      if (prior >= 0) next[prior] = displaced;
      next[positionIndex] = {
        playerKey,
        role:
          prior >= 0
            ? (race.placements[prior]?.role ??
              defaultRoleForPosition(match.format, positionIndex + 1))
            : defaultRoleForPosition(match.format, positionIndex + 1),
      };
      return { ...race, placements: next };
    });
  }
  function removePlayerFromRace(raceIndex: number, playerKey: string): void {
    setRace(raceIndex, (race) => ({
      ...race,
      placements: race.placements.map((placement) =>
        placement?.playerKey === playerKey ? null : placement
      ),
    }));
  }
  function releaseUnplacedResult(raceIndex: number, playerKey: string): void {
    setRace(raceIndex, (race) => ({
      ...race,
      unplacedResults: race.unplacedResults.filter((result) => result.playerKey !== playerKey),
    }));
  }
  function addDisconnectedPlayerResult(raceIndex: number, playerKey: string): void {
    if (!playerKey) return;
    setRace(raceIndex, (race) => ({
      ...race,
      placements: race.placements.map((placement) =>
        placement?.playerKey === playerKey ? null : placement
      ),
      unplacedResults: race.unplacedResults.some((result) => result.playerKey === playerKey)
        ? race.unplacedResults
        : [...race.unplacedResults, { playerKey, score: 3, role: null }],
    }));
  }
  function updateDisconnectedPlayerResult(
    raceIndex: number,
    playerKey: string,
    score: number
  ): void {
    setRace(raceIndex, (race) => ({
      ...race,
      unplacedResults: race.unplacedResults.map((result) =>
        result.playerKey === playerKey ? { ...result, score } : result
      ),
    }));
  }
  function addMissingPlayerResult(raceIndex: number): void {
    const teamKey = Object.keys(match.teams ?? {})[0] ?? "";
    setRace(raceIndex, (race) => ({
      ...race,
      missingPlayerResults: [
        ...race.missingPlayerResults,
        { teamKey, score: 0, reason: "short_roster" },
      ],
    }));
  }
  function updateMissingPlayerResult(
    raceIndex: number,
    resultIndex: number,
    patch: Partial<RaceDraft["missingPlayerResults"][number]>
  ): void {
    setRace(raceIndex, (race) => ({
      ...race,
      missingPlayerResults: race.missingPlayerResults.map((result, index) =>
        index === resultIndex ? { ...result, ...patch } : result
      ),
    }));
  }
  function removeMissingPlayerResult(raceIndex: number, resultIndex: number): void {
    setRace(raceIndex, (race) => ({
      ...race,
      missingPlayerResults: race.missingPlayerResults.filter((_, index) => index !== resultIndex),
    }));
  }
  function applyMissingPlayerResult(
    raceIndex: number,
    resultIndex: number,
    scope: "all" | "remaining"
  ): void {
    const source = races[raceIndex]?.missingPlayerResults[resultIndex];
    if (!source) return;
    setRaces((current) =>
      current.map((race, index) => {
        if (scope === "remaining" && index < raceIndex) return race;
        const withoutSameTeam = race.missingPlayerResults.filter(
          (result) => result.teamKey !== source.teamKey
        );
        return { ...race, missingPlayerResults: [...withoutSameTeam, { ...source }] };
      })
    );
  }
  function setRoomSize(raceIndex: number, size: number): void {
    if (!SCORE_TABLES[size]) return;
    setRace(raceIndex, (race) => ({
      ...race,
      roomSize: size,
      placements: Array.from({ length: size }, (_, index) => race.placements[index] ?? null),
    }));
  }
  function displayName(key: string): string {
    const entry = playerMap.get(key);
    if (!entry) return key;
    const mii = entry.player.mii_name || entry.player.lounge_name || entry.friendCode;
    return (duplicateMiiNames.get((entry.player.mii_name || "").trim().toLowerCase()) ?? 0) > 1 &&
      entry.player.lounge_name
      ? `${mii} (${entry.player.lounge_name})`
      : mii;
  }
  function resetEditor(nextMatch: MatchJson, nextFileName: string): void {
    const normalizedMatch = normalizeMatchForEditor(nextMatch);
    setResultsImport(undefined);
    setBulkOpen(false);
    setMatch(normalizedMatch);
    setLoadedMatchNumbers({
      match_number: normalizedMatch.match_number,
      series_match_number: normalizedMatch.series_match_number,
    });
    setRaces(racesFromMatch(normalizedMatch));
    setFileName(nextFileName);
    setIdentityStates({});
    queriedTrackNames.current.clear();
    setLookupIssues((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([key]) =>
          ["tracks", "scopes", "playoffs", "teams", "additions"].includes(key)
        )
      )
    );
    setRaceView("one");
    setActiveRace(0);
    setLoadError(null);
    setPastePanelOpen(false);
    setPastedJson("");
    setPasteRosterOpen(false);
    setDraggedPlayer(null);
    resetReview();
    setReviewSubmissionId(null);
    if (!fixture) {
      try {
        sessionStorage.removeItem("ctc-review-draft");
      } catch {
        setLoadError("Could not clear the previous review draft.");
      }
    }
  }
  function resetReview(): void {
    setTablePreview(null);
    setPreviewMetadata(null);
    setPreviewLoading(false);
    setPreviewError(null);
    setNewEntries([]);
    setApprovalDecisions({});
    setPlayerIdentityLinks({});
    setTeamIdentityResolutions({});
    setPlayerTeamMemberships({});
    setMembershipStatus("idle");
    setIdentityPickerKey(null);
    setIdentityMappingLoading(false);
    setIdentityMappingError(null);
    setApprovalModalOpen(false);
    setCommitLoading(false);
    setCommitAction(null);
    setCommitError(null);
    setCommitResult(null);
    setEditSummary(null);
    setEditSummaryOpen(false);
    setSubmissionReceipt(null);
    setWarningsAcknowledged(false);
    scrollToPreviewAfterReview.current = false;
  }
  function changeEditorMode(nextScrimmage: boolean): void {
    if (!canSwitchMode || modeSwitchDisabled || nextScrimmage === scrimmage) return;
    editorVersion.current += 1;
    resetReview();
    setIdentityStates({});
    setLookupIssue("player-search", null);
    queriedTrackNames.current.clear();
    const nextMatch = nextScrimmage
      ? scrimmageMatch(match, defaultTrackPool)
      : {
          ...match,
          league,
          season: "",
          division: "",
          match_type: undefined,
          scrimmage_track_pool: undefined,
        };
    setMatch(nextMatch);
    if (nextScrimmage && specialResult && !unaccounted && !races.length) {
      setRaces(racesFromMatch(nextMatch));
      setActiveRace(0);
    }
  }
  function loadJsonText(rawJson: string, sourceName: string, requestVersion: number): void {
    if (editorVersion.current !== requestVersion) return;
    try {
      const parsed = parseMatchJson(rawJson);
      if ("tournament" in parsed || fixture) {
        if ("tournament" in parsed && !parsed.tournament)
          throw new Error("Remove the invalid tournament identity.");
        if (parsed.format && parsed.format !== "5v5")
          throw new Error("Tournament JSON must use the published 5v5 format.");
        const identity = parsed.tournament as
          | {
              host: string;
              event: string;
              id: number;
              revision: number;
              round: string;
              key: string;
              number: number;
              pairing_id: number;
            }
          | undefined;
        if (
          !fixture ||
          (identity &&
            (identity.host !== fixture.host ||
              identity.event !== fixture.slug ||
              identity.id !== fixture.eventId ||
              identity.revision !== fixture.revision ||
              identity.round !== fixture.slot.round)) ||
          (identity &&
            fixture.slot.blocked &&
            !fixture.games?.some(
              (game) =>
                game.key === identity.key &&
                game.number === identity.number &&
                game.pairing_id === identity.pairing_id &&
                !game.blocked
            )) ||
          (identity &&
            !fixture.slot.blocked &&
            JSON.stringify(
              parsed.tournament,
              Object.keys(fixture.initial.tournament as object).sort((a, b) => a.localeCompare(b))
            ) !==
              JSON.stringify(
                fixture.initial.tournament,
                Object.keys(fixture.initial.tournament as object).sort((a, b) => a.localeCompare(b))
              )) ||
          [
            "league",
            "season",
            "division",
            "match_type",
            "match_number",
            "score_source",
            "submission_id",
            "review_submission_id",
            "scrimmage_track_pool",
            "league_id",
            "competition",
            "tournament_host",
            "tournament_pairing_id",
            "entry_mode",
            "season_id",
            "division_id",
            "playoff_format",
            "best_of",
            "playoff_series_id",
            "pairing_id",
            "week",
            "playoff_stage",
            "series_match_number",
            "playoff_series_number",
            "tournament_id",
            "tournament_slug",
          ].some((key) => key in parsed) ||
          ("result_type" in parsed &&
            !["played", "free_win", "mutual_tie"].includes(String(parsed.result_type)))
        )
          throw new Error("Open the matching tournament slot first.");
        if (!identity && !fixture.choose)
          throw new Error("Keep the tournament identity for this review or correction.");
        if (!identity && (fixture.slot.blocked || !fixture.slot.key) && !parsed.teams)
          throw new Error("Select a game before importing unassigned race data.");
        if (identity && Object.keys(identity).length !== 8)
          throw new Error("Keep only the published tournament identity fields.");
        if (identity && !fixture.slot.blocked && fixture.slot.key !== identity.key)
          throw new Error("Reload the original scheduled game.");
        if (identity && fixture.slot.blocked) {
          const game = fixture.games?.find((row) => row.key === identity.key);
          const teams = new Set(
            Object.entries(parsed.teams ?? {}).map(
              ([key, side]) =>
                findTeamScope(fixture.teams, teamTag(key, side))?.team_season_entry_id
            )
          );
          if (!game || teams.size !== 2 || !game.teams.every((id) => teams.has(id)))
            throw new Error("The document teams do not match the tournament match.");
        }
        if (
          (parsed.result_type === "free_win" || parsed.result_type === "mutual_tie") &&
          (parsed.tracks?.length ||
            parsed.races_played !== 0 ||
            parsed.rxx?.length ||
            Object.values(parsed.teams ?? {}).some(
              (t) =>
                Object.keys(t.players ?? {}).length ||
                t.penalties ||
                t.missing_player_scores?.length ||
                t.missing_player_results?.length ||
                t.aggregate_awards?.length
            ))
        )
          throw new Error(
            "Remove race facts and penalties from the awarded result before importing."
          );
        if (
          !fixture.slot.blocked &&
          (fixture.restored ||
            !!fixture.review ||
            !!fixture.correction ||
            JSON.stringify(compiled) !==
              JSON.stringify(compileMatch(fixture.empty, racesFromMatch(fixture.empty)))) &&
          !window.confirm(`Replace the open game draft with ${sourceName} and its results?`)
        )
          return;
        resetEditor(
          {
            ...parsed,
            format: "5v5",
            tournament: identity ?? fixture.empty.tournament,
            scheduled_start: fixture.slot.start ?? undefined,
          },
          sourceName
        );
        return;
      }
      const isScrimmageFile = isScrimmageMatch(parsed);
      const pool =
        isScrimmageFile && isScrimmageTrackPool(parsed.scrimmage_track_pool)
          ? parsed.scrimmage_track_pool
          : scrimmageTrackPool;
      const nextMatch =
        scrimmage || isScrimmageFile ? scrimmageMatch(parsed, pool) : { ...parsed, league };
      resetEditor(nextMatch, sourceName);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Could not parse JSON");
    }
  }
  function loadFile(file: File): void {
    if (previewLoading || commitLoading) return;
    const requestVersion = ++editorVersion.current;
    const reader = new FileReader();
    reader.onload = () => {
      loadJsonText(String(reader.result), file.name, requestVersion);
    };
    reader.onerror = () => {
      if (editorVersion.current === requestVersion) setLoadError("Could not read the JSON file.");
    };
    reader.readAsText(file);
  }
  function loadPastedJson(): void {
    if (previewLoading || commitLoading) return;
    if (!pastedJson.trim()) {
      setLoadError("Paste match JSON before loading it.");
      return;
    }
    loadJsonText(pastedJson, "Pasted JSON", ++editorVersion.current);
  }
  function clearEditor(): void {
    if (previewLoading || commitLoading) return;
    if (
      !window.confirm(
        "Clear all current match content? This will reset the editor and cannot be undone."
      )
    ) {
      return;
    }

    editorVersion.current += 1;
    if (fixture) {
      if (fixture.review || fixture.correction) {
        resetEditor(clone(fixture.submitted ?? fixture.empty), "Original match JSON");
        return;
      }
      if (fixture.choose && (fixture.slot.key || fixture.slot.blocked)) {
        try {
          sessionStorage.removeItem(fixture.draft);
        } catch {
          setLoadError("Could not remove this draft. Download JSON before leaving.");
          return;
        }
        if (fixture.slot.key) fixture.choose("");
        else resetEditor(clone(fixture.empty), "New match JSON");
        return;
      }
      resetEditor(clone(fixture.empty), "New match JSON");
      return;
    }
    const empty = { ...clone(blankMatch), league };
    resetEditor(scrimmage ? scrimmageMatch(empty, scrimmageTrackPool) : empty, "New match JSON");
  }
  function exitEditMode(): void {
    if (previewLoading || commitLoading || editReloading) return;
    if (
      !commitResult &&
      !window.confirm("Exit edit mode? Any unsaved changes in the editor will be cleared.")
    ) {
      return;
    }

    if (fixture?.correction) {
      try {
        sessionStorage.removeItem(fixture.draft);
      } catch {
        setLoadError("Could not clear this correction draft.");
        return;
      }
      window.location.replace(leaguePath("/json-editor"));
      return;
    }
    editorVersion.current += 1;
    setSourceFingerprint(null);
    resetEditor({ ...clone(blankMatch), league }, "New match JSON");
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete("edit_match");
    navigate({ pathname: "/json-editor", search: nextParams.toString() }, { replace: true });
  }
  async function reloadEditedMatch(): Promise<void> {
    if (!editMatchId || editReloading) return;
    const requestVersion = ++editorVersion.current;
    setEditReloading(true);
    setLoadError(null);
    try {
      const response = await fetchJson<{
        match: MatchJson;
        source_fingerprint: string;
        manifest: { match: { label: string } };
      }>(`/api/admin/matches/${editMatchId}/management`);
      if (editorVersion.current !== requestVersion) return;
      resetEditor(response.match, `Editing match ${editMatchId}: ${response.manifest.match.label}`);
      setSourceFingerprint(response.source_fingerprint);
    } catch (error) {
      if (editorVersion.current !== requestVersion) return;
      setLoadError(error instanceof Error ? error.message : "Could not reload the edited match.");
    } finally {
      if (editorVersion.current === requestVersion) setEditReloading(false);
    }
  }
  function downloadEditReport(): void {
    if (!editSummary || !editingId) return;
    const report = {
      schema_version: 1,
      report_type: "match_edit_review",
      generated_at: new Date().toISOString(),
      match: {
        match_id: editingId,
        label: compiled.match_label ?? fileName,
        source_name: fileName,
        ...(fixture?.correction && {
          reason: correctionReason,
          accepted_source: fixture.correction.fingerprint,
          original_match_json: fixture.correction.match,
        }),
      },
      operation: {
        description: "Transactionally replace match-owned records while retaining the match ID.",
        shared_entities_preserved:
          "Teams, players, tracks, memberships, and playoff setup are not deleted by the replacement.",
        previous_source_archive: "The previous source is retained in the archive.",
        identifier_policy:
          "Existing record IDs are listed for review. Replacement IDs are assigned only when the edit is saved and are intentionally excluded from this preview report.",
      },
      preview: previewMetadata
        ? {
            fingerprint: previewMetadata.fingerprint,
            archive_path: previewMetadata.archive_path,
            expected_source_fingerprint: previewMetadata.expected_source_fingerprint,
          }
        : null,
      summary: editSummary,
      proposed_match_json: compiled,
    };
    const url = URL.createObjectURL(
      new Blob([`${JSON.stringify(report, null, 2)}\n`], { type: "application/json" })
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `match-${editingId}-edit-review.json`;
    link.click();
    URL.revokeObjectURL(url);
  }
  async function generateTablePreview(
    entries: NewEntry[],
    requestVersion = editorVersion.current
  ): Promise<void> {
    if (scrimmage || editorVersion.current !== requestVersion) return;
    setPreviewLoading(true);
    setPreviewError(null);
    setCommitError(null);
    try {
      const response = await postJson<PreviewResponse>(`${correctionApi ?? matchesApi}/preview`, {
        match: compiled,
        player_identity_links: playerIdentityLinks,
        team_identity_resolutions: teamIdentityResolutions,
        approved_new_entries: entries
          .filter((entry) => approvalDecisions[entry.key] === "approved")
          .map((entry) => entry.key),
        expected_source_fingerprint: sourceHash,
        ...(correctionApi && { reason: correctionReason }),
      });
      if (editorVersion.current !== requestVersion) return;
      setTablePreview(response.match);
      setPreviewMetadata(response.preview);
      if (editingId && response.preview.edit_summary) {
        setEditSummary(response.preview.edit_summary);
        setEditSummaryOpen(true);
      }
    } catch (error) {
      if (editorVersion.current !== requestVersion) return;
      scrollToPreviewAfterReview.current = false;
      setTablePreview(null);
      setPreviewMetadata(null);
      setPreviewError(error instanceof Error ? error.message : "Could not generate table preview.");
    } finally {
      if (editorVersion.current === requestVersion) setPreviewLoading(false);
    }
  }
  function finalSubmissionBlocked(): boolean {
    return (
      scrimmage ||
      !previewMetadata ||
      !!commitResult ||
      !!submissionReceipt ||
      commitLoading ||
      issues.some((issue) => issue.level === "error") ||
      (issues.some((issue) => issue.level === "warning") && !warningsAcknowledged)
    );
  }
  async function submitForReview(): Promise<void> {
    if (finalSubmissionBlocked()) return;
    if (correctionApi || pendingReview) return;
    if (!window.confirm("Confirm that you want to submit this match for administrator review?")) {
      return;
    }
    setCommitLoading(true);
    setCommitAction("review");
    setCommitError(null);
    try {
      const endpoint = `${auth.session?.authenticated ? adminApi : publicApi}/review-submissions`;
      const receipt = await postJson<ReviewSubmissionReceipt>(endpoint, {
        match: compiled,
        expected_preview_fingerprint: previewMetadata?.fingerprint,
        original_filename: fileName,
        warnings_acknowledged: warningsAcknowledged,
      });
      setSubmissionReceipt(receipt);
      setResultsImport(undefined);
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.status === 409 &&
        Array.isArray(error.details.warnings)
      ) {
        const warnings = error.details.warnings.filter(
          (warning): warning is string => typeof warning === "string" && warning.trim().length > 0
        );
        if (warnings.length > 0) {
          setPreviewMetadata((current) =>
            current ? { ...current, submission_warnings: warnings } : current
          );
          setWarningsAcknowledged(false);
        }
      }
      setCommitError(
        error instanceof Error ? error.message : "Could not submit this match for review."
      );
    } finally {
      setCommitLoading(false);
      setCommitAction(null);
    }
  }
  async function confirmUpload(): Promise<void> {
    const previewFingerprint = previewMetadata?.fingerprint;
    if (!previewFingerprint || finalSubmissionBlocked() || auth.session?.authenticated !== true) {
      return;
    }
    if (
      !window.confirm(
        editingId
          ? "Apply the reviewed changes to this match? The match-owned records will be replaced."
          : "Confirm that you want to upload this match?"
      )
    )
      return;
    setCommitLoading(true);
    setCommitAction("upload");
    setCommitError(null);
    try {
      const endpoint =
        correctionApi ??
        (pendingReview
          ? `${adminApi}/review-submissions/${pendingReview}/accept`
          : editMatchId
            ? matchesApi
            : `${fixture ? adminApi : publicApi}/matches/commit`);
      const body = {
        match: compiled,
        player_identity_links: playerIdentityLinks,
        team_identity_resolutions: teamIdentityResolutions,
        warnings_acknowledged: warningsAcknowledged,
        approved_new_entries: newEntries
          .filter((entry) => approvalDecisions[entry.key] === "approved")
          .map((entry) => entry.key),
        expected_preview_fingerprint: previewFingerprint,
        submitted_fingerprint: fixture?.source,
        expected_source_fingerprint: sourceHash,
        ...(correctionApi && { reason: correctionReason }),
      };
      const result = editingId
        ? await patchJson<CommitResult>(endpoint, body)
        : await postJson<CommitResult>(endpoint, body);
      setCommitResult(result);
      setResultsImport(undefined);
      if (reviewSubmissionId && !fixture) {
        try {
          sessionStorage.removeItem("ctc-review-draft");
        } catch {
          setLoadError("Accepted. Could not remove the review draft.");
        }
      }
      if (result.match) setTablePreview(result.match);
      if (canViewDatabaseLog && result.additions?.length) {
        setAdditionLogs((current) => mergeAdditionLogs(current, result.additions));
      }
      if (fixture) return;
      fetchMatchScopes()
        .then((scopes) => {
          setMatchScopes(scopes);
          setScopesLoaded(true);
          setLookupIssue("scopes", null);
        })
        .catch((error) =>
          setLookupIssue(
            "scopes",
            lookupFailure(error, "Competition scopes could not be refreshed")
          )
        );
      fetchTeamScopes()
        .then((scopes) => {
          setTeamScopes(scopes);
          setTeamsLoaded(true);
          setLookupIssue("teams", null);
        })
        .catch((error) =>
          setLookupIssue("teams", lookupFailure(error, "Team catalog could not be refreshed"))
        );
      searchTracks(league, "", true)
        .then((tracks) => {
          setTrackOptions(tracks);
          setTracksLoaded(true);
          setLookupIssue("tracks", null);
        })
        .catch((error) =>
          setLookupIssue("tracks", lookupFailure(error, "Track catalog could not be refreshed"))
        );
    } catch (error) {
      setCommitError(
        error instanceof Error
          ? error.message
          : editingId
            ? "Could not save changes to this match."
            : "Could not upload this match."
      );
    } finally {
      setCommitLoading(false);
      setCommitAction(null);
    }
  }
  async function requestTablePreview(): Promise<void> {
    if (reviewDisabled) return;
    const requestVersion = editorVersion.current;
    scrollToPreviewAfterReview.current = true;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const result = await postJson<{ new_entries: NewEntry[] }>(entryApi, {
        match: compiled,
        player_identity_links: playerIdentityLinks,
        team_identity_resolutions: teamIdentityResolutions,
      });
      if (editorVersion.current !== requestVersion) return;
      setNewEntries(result.new_entries);
      if (
        result.new_entries.some(
          (entry) =>
            approvalDecisions[entry.key] !== "approved" ||
            (entry.kind === "cross_league_team_match" && !teamIdentityResolutions[entry.key])
        )
      ) {
        setApprovalModalOpen(true);
        return;
      }
      await generateTablePreview(result.new_entries, requestVersion);
    } catch (error) {
      if (editorVersion.current !== requestVersion) return;
      scrollToPreviewAfterReview.current = false;
      setPreviewError(
        error instanceof Error ? error.message : "Could not check new database entries."
      );
    } finally {
      if (editorVersion.current === requestVersion) setPreviewLoading(false);
    }
  }
  async function updatePlayerIdentityLink(
    entry: NewEntry,
    player: PlayerIdentity | "create" | null
  ): Promise<void> {
    const friendCode = entry.friend_code;
    if (scrimmage || !friendCode || identityMappingLoading) return;
    const nextLinks = { ...playerIdentityLinks };
    if (player === "create") nextLinks[friendCode] = "create";
    else if (player) nextLinks[friendCode] = player.player_id;
    else delete nextLinks[friendCode];

    setIdentityMappingLoading(true);
    setIdentityMappingError(null);
    const version = editorVersion.current;
    try {
      const result = await postJson<{ new_entries: NewEntry[] }>(entryApi, {
        match: compiled,
        player_identity_links: nextLinks,
        team_identity_resolutions: teamIdentityResolutions,
      });
      if (editorVersion.current !== version) return;
      const replacedKeys = new Set(
        newEntries
          .filter(
            (candidate) => candidate.type === "player" && candidate.friend_code === friendCode
          )
          .map((candidate) => candidate.key)
      );
      setPlayerIdentityLinks(nextLinks);
      setNewEntries(result.new_entries);
      setApprovalDecisions(
        (current) =>
          Object.fromEntries(
            Object.entries(current).filter(([key]) => !replacedKeys.has(key))
          ) as Record<string, ApprovalDecision>
      );
      setIdentityPickerKey(null);
    } catch (caught) {
      setIdentityMappingError(
        caught instanceof Error ? caught.message : "Could not update the player mapping."
      );
    } finally {
      setIdentityMappingLoading(false);
    }
  }

  function chooseTeamIdentityResolution(entry: NewEntry, resolution: TeamIdentityResolution): void {
    setTeamIdentityResolutions((current) => ({ ...current, [entry.key]: resolution }));
    setNewEntries((current) =>
      current.map((candidate) =>
        candidate.key === entry.key ? { ...candidate, resolution } : candidate
      )
    );
    setApprovalDecisions((current) => ({ ...current, [entry.key]: "approved" }));
  }

  const raceIndexes =
    raceView === "all" ? races.map((_, index) => index) : races[activeRace] ? [activeRace] : [];
  const explicitlyOpenedUploader =
    resultsImport?.open &&
    resultsImport.race === races[resultsImport.index] &&
    raceIndexes.includes(resultsImport.index);
  const extractionRoster = players.map(({ playerKey, player }) => ({
    key: playerKey,
    miiName: String(player.mii_name ?? ""),
  }));
  function applyRaceImage(index: number, race: RaceDraft, rows: RecognizedResultRow[]) {
    const plan = planExtractedResults(race, match.format, rows, extractionRoster);
    const added = plan.valid ? plan.changes.length : 0;
    const updated = added ? { ...race, placements: plan.placements } : race;
    setRace(index, (current) => (current === race ? updated : current));
    return { race: updated, added };
  }
  const errorCount = issues.filter((issue) => issue.level === "error").length;
  const displayedErrorCount = displayedIssues.filter((issue) => issue.level === "error").length;
  const eventBlocked =
    isEvent &&
    ((!tracksLoaded && !specialResult) ||
      !!selectionMessage ||
      (!!correctionApi && !correctionReason.trim()));
  const reviewButtonClass = `rounded-md bg-emerald-500 px-4 py-2 font-bold text-black hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40 ${scrimmage ? "disabled:bg-zinc-700 disabled:text-gray-300" : ""}`;
  const reviewDisabled =
    scrimmage ||
    previewLoading ||
    commitLoading ||
    editReloading ||
    (Boolean(editMatchId) && !sourceFingerprint) ||
    identityChecksPending ||
    membershipStatus === "loading" ||
    playoffContextStatus === "loading" ||
    eventBlocked ||
    errorCount > 0 ||
    Boolean(commitResult || submissionReceipt);
  function reviewButtonLabel() {
    if (submissionReceipt) return "Submitted";
    if (commitResult?.status === "duplicate") return "Already uploaded";
    if (commitResult) return editingId ? "Saved" : "Uploaded";
    if (previewLoading) return "Preparing review...";
    return editingId ? "Review Changes" : "Review & Upload";
  }
  const reviewButton = !(editingId && commitResult) && (
    <button
      type="button"
      disabled={reviewDisabled}
      onClick={requestTablePreview}
      className={reviewButtonClass}
    >
      {reviewButtonLabel()}
    </button>
  );
  const leagueValid =
    scopesLoaded &&
    matchScopes.some((scope) => normalized(scope.league) === normalized(match.league));
  const seasonValid =
    scopesLoaded &&
    matchScopes.some(
      (scope) =>
        normalized(scope.league) === normalized(match.league) &&
        normalized(scope.season) === normalized(match.season)
    );
  const divisionValid =
    scopesLoaded &&
    matchScopes.some(
      (scope) =>
        normalized(scope.league) === normalized(match.league) &&
        normalized(scope.season) === normalized(match.season) &&
        normalized(scope.division) === normalized(match.division)
    );
  const isApprovedNewEntry = (type: NewEntry["type"], predicate: (entry: NewEntry) => boolean) =>
    newEntries.some(
      (entry) =>
        entry.type === type && predicate(entry) && approvalDecisions[entry.key] === "approved"
    );
  const trackFieldCatalog: RaceTrackCatalog = {
    league,
    scrimmageTrackPool: scrimmage ? scrimmageTrackPool : undefined,
    options: trackOptions,
    loaded: tracksLoaded,
    isApproved: (name) =>
      isApprovedNewEntry("track", (entry) => normalized(entry.value) === normalized(name)),
  };

  return (
    <main className="relative min-h-screen px-4 py-8 text-white sm:px-6">
      <div className="mx-auto max-w-[92rem]">
        <header className="mb-5 flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <BackToHomeLink className="-ml-2 shrink-0" />
              {canSwitchMode ? (
                <fieldset
                  aria-label="Mode"
                  disabled={modeSwitchDisabled}
                  className="rounded-lg border border-white/15 bg-black/70 p-1 shadow-md backdrop-blur-md"
                >
                  <div className="grid grid-cols-2">
                    {[false, true].map((option) => (
                      <button
                        key={String(option)}
                        type="button"
                        aria-pressed={scrimmage === option}
                        onClick={() => changeEditorMode(option)}
                        className={`rounded-md px-3 py-2 text-xs font-bold transition focus:outline-none league-focus-ring disabled:opacity-40 ${
                          scrimmage === option
                            ? "league-accent-bg text-black"
                            : "text-gray-300 hover:bg-white/10 hover:text-white"
                        }`}
                      >
                        <span className="inline-block scale-[1.15]">
                          {option ? "Scrim" : "League"}
                        </span>
                      </button>
                    ))}
                  </div>
                </fieldset>
              ) : null}
            </div>
            <h1 className="mt-2 text-2xl font-bold sm:text-3xl">
              {editingId ? `Edit Match ${editingId}` : "Match JSON Editor"}
            </h1>
            <p className="text-sm text-gray-300">{fileName}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {scrimmage ? (
              <label className="inline-flex items-center gap-2 text-sm font-semibold text-gray-200">
                Track pool
                <select
                  value={scrimmageTrackPool}
                  onChange={(event) => {
                    const pool = event.target.value;
                    if (isScrimmageTrackPool(pool)) updateMatch({ scrimmage_track_pool: pool });
                  }}
                  className="rounded-md border border-white/20 bg-black/70 px-3 py-2 text-white focus:outline-none league-focus-ring"
                >
                  {Object.entries(scrimmageTrackPools).map(([pool, { label }]) => (
                    <option key={pool} value={pool}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            ) : !editingId ? (
              <LeagueHeaderControls eventBrand={fixture?.brand} className="mr-1" />
            ) : null}
            <input
              ref={fileInput}
              type="file"
              disabled={previewLoading || commitLoading}
              accept=".json,.txt,application/json,text/plain"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) loadFile(file);
                event.currentTarget.value = "";
              }}
            />
            {editingId ? (
              <button
                type="button"
                disabled={previewLoading || commitLoading || editReloading}
                onClick={exitEditMode}
                className="rounded-md border border-amber-300/40 bg-amber-950/30 px-4 py-2 font-semibold text-amber-100 hover:bg-amber-950/50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Exit edit mode
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={previewLoading || commitLoading}
                  onClick={() => fileInput.current?.click()}
                  className="rounded-md border border-white/20 bg-white/10 px-4 py-2 font-semibold disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {scrimmage ? "Open JSON" : "Upload JSON"}
                </button>
                <button
                  type="button"
                  disabled={previewLoading || commitLoading}
                  onClick={() => {
                    setPastePanelOpen((current) => !current);
                    setLoadError(null);
                  }}
                  aria-expanded={pastePanelOpen}
                  aria-controls="paste-json-panel"
                  className="rounded-md border border-white/20 bg-white/10 px-4 py-2 font-semibold disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Paste JSON
                </button>
                <button
                  type="button"
                  disabled={previewLoading || commitLoading}
                  onClick={clearEditor}
                  title={
                    previewLoading || commitLoading
                      ? "Wait for the current preview or upload to finish before clearing."
                      : undefined
                  }
                  className="rounded-md border border-red-400/40 bg-red-950/30 px-4 py-2 font-semibold text-red-100 hover:bg-red-950/50 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Clear
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => download(compiled)}
              className="rounded-md bg-blue-500 px-4 py-2 font-bold hover:bg-blue-400"
            >
              Download JSON
            </button>
            {reviewButton}
          </div>
        </header>
        {pastePanelOpen ? (
          <section
            id="paste-json-panel"
            aria-label="Paste match JSON"
            className="mb-4 rounded-lg border border-blue-300/25 bg-zinc-950/90 p-4 shadow-2xl"
          >
            <label htmlFor="raw-match-json" className="text-sm font-semibold text-gray-200">
              Raw match JSON
            </label>
            <p className="mt-1 text-xs text-gray-400">
              {fixture
                ? `Paste one match for ${fixture.title}. Use the registered team tags. The editor matches them to the selected round.`
                : scrimmage
                  ? "Paste one match object to load it into the editor."
                  : "The pasted value must be one match object. It will receive the same editor validation as an uploaded file before preview or upload."}
            </p>
            <textarea
              id="raw-match-json"
              value={pastedJson}
              onChange={(event) => setPastedJson(event.target.value)}
              disabled={previewLoading || commitLoading}
              spellCheck={false}
              rows={12}
              placeholder={
                fixture
                  ? JSON.stringify(
                      {
                        tournament: fixture.initial.tournament,
                        format: "5v5",
                        teams: Object.fromEntries(
                          Object.keys(fixture.empty.teams ?? {}).map((tag) => [
                            tag,
                            { players: {} },
                          ])
                        ),
                        tracks: [],
                      },
                      null,
                      2
                    )
                  : '{"season":"s3","division":"d1","teams":{},"tracks":[]}'
              }
              className={`${inputClass} resize-y font-mono text-xs`}
            />
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={previewLoading || commitLoading}
                onClick={loadPastedJson}
                className="rounded-md bg-blue-500 px-4 py-2 font-bold hover:bg-blue-400 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Load pasted JSON
              </button>
              <button
                type="button"
                disabled={previewLoading || commitLoading}
                onClick={() => {
                  setPastePanelOpen(false);
                  setLoadError(null);
                }}
                className="rounded-md border border-white/20 px-4 py-2 font-semibold text-gray-200 hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Cancel
              </button>
            </div>
          </section>
        ) : null}
        {loadError && (
          <p className="mb-4 rounded-md border border-red-400/40 bg-red-950/70 p-3 text-red-100">
            {loadError}
          </p>
        )}
        {editSummaryOpen && editSummary ? (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
            <section
              role="dialog"
              aria-modal="true"
              aria-labelledby="edit-summary-title"
              className="max-h-[90vh] w-full max-w-4xl overflow-auto border border-blue-300/35 bg-zinc-950 p-6 shadow-2xl"
            >
              <h2 id="edit-summary-title" className="text-2xl font-bold">
                Review every match change
              </h2>
              {fixture?.correction && (
                <p className="text-sm">
                  Replacement reason: {correctionReason}. Source {fixture.correction.fingerprint}.
                  The report includes draw and seed changes. Existing results with conflicting
                  participants block replacement.
                </p>
              )}
              <p className="mt-2 text-gray-300">
                Saving will transactionally replace this match&apos;s owned rows while retaining
                match ID {editingId}. Shared teams, players, tracks, memberships, and playoff setup
                are preserved.
              </p>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                {Object.keys(editSummary.records_before).map((recordType) => (
                  <div key={recordType} className="border-b border-white/10 py-1 text-sm">
                    <div className="flex justify-between">
                      <span>{recordType.replaceAll("_", " ")}</span>
                      <span>
                        {editSummary.records_before[recordType] ?? 0} →{" "}
                        {editSummary.records_after[recordType] ?? 0}
                      </span>
                    </div>
                    <details className="text-xs text-gray-500">
                      <summary className="cursor-pointer">Existing database record IDs</summary>
                      <p className="break-all">
                        Current:{" "}
                        {(editSummary.record_ids_before[recordType] ?? []).join(", ") || "none"}
                      </p>
                    </details>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-xs text-gray-500">
                Replacement record IDs are assigned only when the edit is saved. Temporary IDs used
                to validate this rolled-back preview are not shown.
              </p>
              <details className="mt-4 border border-white/10 p-3 text-sm">
                <summary className="cursor-pointer font-bold">
                  Provenance and audit references recalculated
                </summary>
                {Object.keys(editSummary.references_before).map((recordType) => (
                  <p key={recordType} className="mt-1 break-all text-xs text-gray-400">
                    {recordType.replaceAll("_", " ")}: before [
                    {(editSummary.references_before[recordType] ?? []).join(", ") || "none"}] ·
                    after [{(editSummary.references_after[recordType] ?? []).join(", ") || "none"}]
                  </p>
                ))}
              </details>
              <h3 className="mt-5 font-bold">
                Field and result changes ({editSummary.changes.length})
              </h3>
              <div className="mt-2 max-h-72 overflow-auto border border-white/10">
                {editSummary.changes.length === 0 ? (
                  <p className="p-3 text-sm text-gray-400">No JSON values changed.</p>
                ) : (
                  editSummary.changes.map((change, index) => (
                    <div
                      key={`${change.path}:${index}`}
                      className="border-b border-white/10 p-3 text-sm last:border-0"
                    >
                      <p className="font-mono text-blue-200">{change.path}</p>
                      <div className="mt-1 grid gap-2 text-xs sm:grid-cols-2">
                        <pre className="overflow-auto whitespace-pre-wrap text-red-200">
                          Before: {JSON.stringify(change.before)}
                        </pre>
                        <pre className="overflow-auto whitespace-pre-wrap text-emerald-200">
                          After: {JSON.stringify(change.after)}
                        </pre>
                      </div>
                    </div>
                  ))
                )}
              </div>
              <p className="mt-4 text-sm text-gray-400">
                {editSummary.new_entries.length} new database entries require the same explicit
                approvals as a new upload. The previous source is retained in the archive.
              </p>
              <div className="mt-5 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={downloadEditReport}
                  className="rounded border border-blue-300/40 bg-blue-950/40 px-4 py-2 font-semibold text-blue-100 hover:bg-blue-900/50"
                >
                  Download review report
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditSummaryOpen(false);
                    discardPreview();
                  }}
                  className="rounded border border-white/20 px-4 py-2"
                >
                  Revise changes
                </button>
                <button
                  type="button"
                  onClick={() => setEditSummaryOpen(false)}
                  className="rounded bg-blue-500 px-4 py-2 font-bold"
                >
                  Continue to final preview
                </button>
              </div>
            </section>
          </div>
        ) : null}
        <section className="mb-5 rounded-lg border border-white/10 bg-zinc-950/85 p-4 shadow-2xl">
          <h2 className="mb-3 text-xl font-bold">Additional Metadata</h2>
          {fixture?.review && fixture.submitted && (
            <div className="mb-4 rounded bg-zinc-900 p-4">
              <strong>
                {fixture.restored ? "Restored administrator draft" : "Submitted JSON"} ·{" "}
                {fixture.source}
              </strong>
              <button
                type="button"
                className="ml-3 underline"
                onClick={() => {
                  if (
                    fixture.submitted &&
                    window.confirm("Discard these edits and reload submitted JSON?")
                  )
                    resetEditor(clone(fixture.submitted), "Submitted JSON");
                }}
              >
                Reload submitted JSON
              </button>
              <details>
                <summary>Compare submitted JSON and current edits</summary>
                <div className="grid gap-3 lg:grid-cols-2">
                  {[fixture.submitted, compiled].map((doc, index) => (
                    <pre className="max-h-96 overflow-auto" key={index}>
                      {JSON.stringify(doc, null, 2)}
                    </pre>
                  ))}
                </div>
              </details>
            </div>
          )}
          {editingId && !commitResult && (
            <button
              type="button"
              disabled={previewLoading || commitLoading || editReloading}
              className="underline"
              onClick={() => {
                if (!window.confirm("Discard changes and reload the saved match?")) return;
                if (!fixture) {
                  void reloadEditedMatch();
                  return;
                }
                try {
                  sessionStorage.removeItem(fixture.draft);
                  window.location.reload();
                } catch {
                  setLoadError("Could not clear this correction draft.");
                }
              }}
            >
              Discard changes and reload saved match
            </button>
          )}
          {selectionMessage &&
            selectionMessage !== "Choose both teams before submitting for review." && (
              <p role="status" className="mb-3 text-sm text-gray-300">
                {selectionMessage}
              </p>
            )}
          <div className="grid gap-3 md:grid-cols-4">
            {fixture ? (
              <>
                <div className="text-sm font-semibold text-gray-200">
                  <span>Host league</span>
                  <ReadOnlyControl label="Host league" locked value={fixture.host.toLowerCase()} />
                </div>
                <div className="text-sm font-semibold text-gray-200">
                  <span>Tournament</span>
                  <ReadOnlyControl label="Tournament" locked value={fixture.title} />
                </div>
                {fixture.controls ?? (
                  <div className="text-sm font-semibold text-gray-200">
                    <span>Round</span>
                    <ReadOnlyControl label="Round" locked value={fixture.roundName} />
                  </div>
                )}
                <div className="text-sm font-semibold text-gray-200">
                  <span>Match number</span>
                  {(openGames.length > 1 || (fixture.slot.blocked && openGames.length > 0)) &&
                  fixture.choose ? (
                    <select
                      aria-label="Match number"
                      className={inputClass}
                      value={fixture.slot.blocked ? "" : fixture.slot.key}
                      onChange={(e) =>
                        fixture.choose?.(
                          e.target.value,
                          fixture.slot.blocked ? compiled : undefined
                        )
                      }
                    >
                      {fixture.slot.blocked && <option value="">Select scheduled game</option>}
                      {openGames.map((game) => (
                        <option key={game.key} value={game.key}>
                          {game.number} · {game.key}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <ReadOnlyControl
                      label="Match number"
                      locked
                      value={fixture.slot.number ?? "Pending"}
                    />
                  )}
                </div>
                <div className="text-sm font-semibold text-gray-200">
                  <span>Scheduled start</span>
                  <ReadOnlyControl
                    label="Scheduled start"
                    locked
                    value={
                      fixture.slot.start
                        ? new Date(fixture.slot.start).toLocaleString()
                        : "Unscheduled"
                    }
                  />
                </div>
                <div className="text-sm font-semibold text-gray-200">
                  <span>Match type</span>
                  <ReadOnlyControl
                    label="Match type"
                    locked
                    value={fixture.slot.round === "round_robin" ? "Group match" : "Playoff"}
                  />
                </div>
              </>
            ) : (
              <>
                {" "}
                <div className="text-sm font-semibold text-gray-200">
                  <span>League</span>
                  {scrimmage ? (
                    <input
                      aria-label="League"
                      disabled
                      value=""
                      className={disabledMetadataClass}
                    />
                  ) : (
                    <>
                      <ReadOnlyControl label="League" locked value={league} />
                      <span
                        className={`mt-1 block text-xs ${leagueValid ? "text-emerald-300" : isApprovedNewEntry("league", (entry) => normalized(entry.value) === league) ? "text-amber-300" : scopesLoaded ? "text-red-300" : "text-gray-400"}`}
                      >
                        {leagueValid
                          ? "Confirmed in database"
                          : isApprovedNewEntry(
                                "league",
                                (entry) => normalized(entry.value) === league
                              )
                            ? "Approved as a new league"
                            : scopesLoaded
                              ? `New ${league.toUpperCase()} league requires approval`
                              : "Checking database..."}
                      </span>
                    </>
                  )}
                </div>
                {(["season", "division"] as const).map((field) => {
                  const missing = !scrimmage && !String(match[field] ?? "").trim();
                  const valid = scrimmage ? null : field === "season" ? seasonValid : divisionValid;
                  const approved =
                    field === "season"
                      ? isApprovedNewEntry(
                          "season",
                          (entry) => normalized(entry.value) === normalized(match.season)
                        )
                      : field === "division"
                        ? isApprovedNewEntry(
                            "division",
                            (entry) => normalized(entry.value) === normalized(match.division)
                          )
                        : false;
                  return (
                    <label key={field} className="text-sm font-semibold capitalize text-gray-200">
                      {field.replace("_", " ")}
                      {missing && (
                        <>
                          <span
                            aria-hidden="true"
                            className="ml-1 text-red-400"
                            data-required-marker="true"
                          >
                            *
                          </span>
                          <span className="sr-only"> required</span>
                        </>
                      )}
                      <input
                        list={`${field}-options`}
                        value={String(match[field] ?? "")}
                        onChange={(e) =>
                          updateMatch({ [field]: metadataValue(field, e.target.value) })
                        }
                        disabled={scrimmage}
                        required={!scrimmage}
                        aria-required={scrimmage ? undefined : true}
                        aria-invalid={missing || undefined}
                        className={`${disabledMetadataClass} ${missing ? "border-red-400/70" : valid === true ? "border-emerald-400/70" : approved ? "border-amber-300/70" : valid === false && scopesLoaded ? "border-red-400/70" : ""}`}
                      />
                      {valid !== null && (
                        <span
                          className={`mt-1 block text-xs ${valid ? "text-emerald-300" : approved ? "text-amber-300" : scopesLoaded ? "text-red-300" : "text-gray-400"}`}
                        >
                          {valid
                            ? "Confirmed in database"
                            : approved
                              ? "Approved as a new database entry"
                              : scopesLoaded
                                ? "No matching database record"
                                : "Checking database..."}
                        </span>
                      )}
                    </label>
                  );
                })}
              </>
            )}{" "}
            <div className="text-sm font-semibold text-gray-200">
              <span>Match label</span>
              <ReadOnlyControl
                label="Match label"
                locked
                value={
                  fixture
                    ? (fixture.empty.match_label ?? "Choose teams")
                    : compiled.match_label || "Waiting for match number and teams"
                }
              />
              {!fixture && (
                <span className="mt-1 block text-xs text-gray-400">
                  {match.match_label?.trim()
                    ? "Uses the loaded label and the current match number"
                    : "Generated automatically from the match number and team tags"}
                </span>
              )}
            </div>
            {!fixture && (
              <>
                {" "}
                <datalist id="season-options">
                  {Array.from(
                    new Set(
                      matchScopes
                        .filter((scope) => normalized(scope.league) === normalized(match.league))
                        .map((scope) => scope.season)
                    )
                  ).map((value) => (
                    <option key={value} value={value} />
                  ))}
                </datalist>
                <datalist id="division-options">
                  {Array.from(
                    new Set(
                      matchScopes
                        .filter(
                          (scope) =>
                            normalized(scope.league) === normalized(match.league) &&
                            normalized(scope.season) === normalized(match.season)
                        )
                        .map((scope) => scope.division)
                    )
                  ).map((value) => (
                    <option key={value} value={value} />
                  ))}
                </datalist>
                <label className="text-sm font-semibold text-gray-200">
                  Match type
                  <select
                    value={scrimmage ? "" : (match.match_type ?? "regular")}
                    disabled={scrimmage}
                    onChange={(event) => {
                      if (event.target.value === "playoff") {
                        updateMatch({
                          match_type: "playoff",
                          result_type: "played",
                          match_number: undefined,
                          playoff_format: playoffContext?.format?.code,
                          playoff_stage: match.playoff_stage ?? "semifinals",
                          playoff_series_number: match.playoff_series_number ?? 1,
                          series_match_number: match.series_match_number ?? 1,
                          best_of: match.best_of ?? 3,
                        });
                      } else {
                        updateMatch({
                          match_type: "regular",
                          playoff_format: undefined,
                          playoff_stage: undefined,
                          playoff_series_number: undefined,
                          series_match_number: undefined,
                          best_of: undefined,
                        });
                      }
                    }}
                    className={disabledMetadataClass}
                  >
                    {scrimmage ? (
                      <option value="" />
                    ) : (
                      <>
                        <option value="regular">Regular season</option>
                        <option value="playoff">Playoff</option>
                      </>
                    )}
                  </select>
                </label>
              </>
            )}
            {!scrimmage && (fixture || (match.match_type ?? "regular") === "regular") ? (
              <label className="text-sm font-semibold text-gray-200">
                Result entry
                <select
                  value={match.result_type ?? "played"}
                  onChange={(event) => {
                    const resultType = event.target.value as "played" | "free_win" | "mutual_tie";
                    const firstTeam = Object.keys(match.teams ?? {})[0];
                    const nextMatch: MatchJson = {
                      ...match,
                      result_type: resultType,
                      free_win_winner:
                        match.free_win_winner ??
                        (resultType === "free_win" ? firstTeam : undefined),
                    };
                    if (resultType === "played" && specialResult) {
                      if (nextMatch.score_source !== "unaccounted") {
                        const nextRaces = races.length
                          ? races
                          : racesFromMatch({ ...nextMatch, races_played: 12 });
                        nextMatch.races_played = nextRaces.length;
                        nextMatch.tracks = nextRaces.map((race) => race.trackName);
                        setRaces(nextRaces);
                        setActiveRace(0);
                      }
                    }
                    setMatch(nextMatch);
                  }}
                  className={inputClass}
                >
                  <option value="played">Played match</option>
                  <option value="free_win">Free win (150–0)</option>
                  <option value="mutual_tie">Mutual tie (0–0)</option>
                </select>
              </label>
            ) : null}
            {match.result_type === "free_win" ? (
              <label className="text-sm font-semibold text-gray-200">
                Free-win recipient
                <select
                  value={match.free_win_winner ?? ""}
                  onChange={(event) => updateMatch({ free_win_winner: event.target.value })}
                  className={inputClass}
                >
                  <option value="">Select a team</option>
                  {Object.entries(match.teams ?? {}).map(([teamKey, team]) => (
                    <option key={teamKey} value={teamKey}>
                      {teamTag(teamKey, team)}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {!fixture &&
              ((match.match_type ?? "regular") === "regular" ? (
                <div className="text-sm font-semibold text-gray-200">
                  <label>
                    Match number
                    {scrimmage ? <span className="text-gray-400"> (optional)</span> : null}
                    {!scrimmage && numberValue(match.match_number) === "" && (
                      <>
                        <span
                          aria-hidden="true"
                          className="ml-1 text-red-400"
                          data-required-marker="true"
                        >
                          *
                        </span>
                        <span className="sr-only"> required</span>
                      </>
                    )}
                    <input
                      type="number"
                      min={1}
                      step={1}
                      value={numberValue(match.match_number)}
                      disabled={previewLoading || commitLoading}
                      onChange={(e) =>
                        updateMatch({
                          match_number: e.target.value ? Number(e.target.value) : undefined,
                        })
                      }
                      required={!scrimmage}
                      aria-required={scrimmage ? undefined : true}
                      aria-invalid={fieldHasError(issues, "match_number") || undefined}
                      className={`${inputClass} ${fieldHasError(issues, "match_number") ? "border-red-400/70" : ""}`}
                    />
                  </label>
                  <FieldIssues field="match_number" issues={issues} />
                  {fixtureOptions.length ? (
                    <div className="mt-1 flex flex-wrap items-center gap-1 text-xs font-normal text-gray-300">
                      {fixtureOptions.map(({ number, context }) => (
                        <button
                          key={number}
                          type="button"
                          disabled={previewLoading || commitLoading}
                          className={`rounded border border-white/20 px-1.5 py-0.5 ${match.match_number === number ? "league-accent-text" : "hover:bg-white/10"}`}
                          aria-pressed={match.match_number === number}
                          onClick={() => updateMatch({ match_number: number })}
                        >
                          M{number}
                          {context}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : (
                <>
                  <div className="text-sm font-semibold text-gray-200">
                    <span>Playoff format</span>
                    {playoffContext?.format ? (
                      <ReadOnlyControl
                        invalid={fieldHasError(issues, "playoff_format")}
                        label="Playoff format"
                        locked
                        value={
                          playoffContext.format.code === "three_team"
                            ? "3 teams (one semifinal)"
                            : "4 teams (two semifinals)"
                        }
                      />
                    ) : playoffContextStatus === "loading" ? (
                      <ReadOnlyControl label="Playoff format" locked value="Loading…" />
                    ) : (
                      <div className="mt-2 rounded border border-amber-400/40 bg-amber-950/25 px-3 py-2 text-sm font-normal text-amber-100">
                        Configure this division’s playoff format in Database Management before
                        adding playoff matches.
                      </div>
                    )}
                    <FieldIssues field="playoff_format" issues={issues} />
                  </div>
                  <div className="text-sm font-semibold text-gray-200">
                    <span>Playoff stage</span>
                    <select
                      aria-label="Playoff stage"
                      value={match.playoff_stage ?? "semifinals"}
                      onChange={(event) =>
                        updateMatch({
                          playoff_stage: event.target.value as "semifinals" | "finals",
                          playoff_series_number:
                            event.target.value === "finals"
                              ? 1
                              : (match.playoff_series_number ?? 1),
                        })
                      }
                      aria-invalid={fieldHasError(issues, "playoff_stage") || undefined}
                      className={`${inputClass} ${fieldHasError(issues, "playoff_stage") ? "border-red-400/70" : ""}`}
                    >
                      <option value="semifinals">Semifinals</option>
                      <option value="finals">Finals</option>
                    </select>
                    <FieldIssues field="playoff_stage" issues={issues} />
                  </div>
                  <div className="text-sm font-semibold text-gray-200">
                    <span>Series number</span>
                    {playoffSeriesNumberLocked ? (
                      <ReadOnlyControl label="Series number" locked value={1} />
                    ) : (
                      <input
                        id="playoff-series-number"
                        aria-label="Series number"
                        type="number"
                        min={1}
                        max={match.playoff_format === "four_team" ? 2 : 1}
                        step={1}
                        value={numberValue(match.playoff_series_number ?? 1)}
                        onChange={(event) =>
                          updateMatch({ playoff_series_number: Number(event.target.value) })
                        }
                        aria-invalid={fieldHasError(issues, "playoff_series_number") || undefined}
                        className={`${inputClass} ${fieldHasError(issues, "playoff_series_number") ? "border-red-400/70" : ""}`}
                      />
                    )}
                    <FieldIssues field="playoff_series_number" issues={issues} />
                  </div>
                  <div className="text-sm font-semibold text-gray-200">
                    <span>Match in series</span>
                    {selectedPlayoffSeries ? (
                      <ReadOnlyControl
                        invalid={fieldHasError(issues, "series_match_number")}
                        label="Match in series"
                        locked
                        value={deterministicSeriesMatchNumber}
                      />
                    ) : (
                      <ReadOnlyControl
                        invalid={fieldHasError(issues, "series_match_number")}
                        label="Match in series"
                        value={1}
                      />
                    )}
                    <FieldIssues field="series_match_number" issues={issues} />
                  </div>
                  <div className="text-sm font-semibold text-gray-200">
                    <span>Best of</span>
                    {selectedPlayoffSeries ? (
                      <ReadOnlyControl
                        invalid={fieldHasError(issues, "best_of")}
                        label="Best of"
                        locked
                        value={selectedPlayoffSeries.best_of}
                      />
                    ) : (
                      <input
                        id="playoff-best-of"
                        aria-label="Best of"
                        type="number"
                        min={1}
                        step={2}
                        value={numberValue(match.best_of ?? 3)}
                        onChange={(event) => updateMatch({ best_of: Number(event.target.value) })}
                        aria-invalid={fieldHasError(issues, "best_of") || undefined}
                        className={`${inputClass} ${fieldHasError(issues, "best_of") ? "border-red-400/70" : ""}`}
                      />
                    )}
                    <FieldIssues field="best_of" issues={issues} />
                  </div>
                </>
              ))}{" "}
            <div className="contents">
              {!specialResult ? (
                <>
                  <div className="text-sm font-semibold text-gray-200">
                    Match data coverage
                    {isEvent ? (
                      <ReadOnlyControl label="Match data coverage" locked value="Full coverage" />
                    ) : (
                      <select
                        aria-label="Match data coverage"
                        value={match.score_source ?? "accounted"}
                        className={inputClass}
                        onChange={(event) => {
                          const source = event.target.value as "accounted" | "unaccounted";
                          if (
                            (hasAggregateScores(match) ||
                              races.some(
                                (race) =>
                                  race.placements.some(Boolean) ||
                                  race.unplacedResults.length ||
                                  race.missingPlayerResults.length
                              )) &&
                            !window.confirm(
                              "Changing match data coverage clears the score entries. Continue?"
                            )
                          )
                            return;
                          const next = resetScoreEntries(match, source);
                          setMatch(next);
                          setRaces(racesFromMatch(next));
                        }}
                      >
                        <option value="accounted">Full coverage</option>
                        <option value="unaccounted">Limited coverage</option>
                      </select>
                    )}
                  </div>
                  {unaccounted ? (
                    <label className="text-sm font-semibold text-gray-200">
                      Point entry
                      <select
                        aria-label="Point entry"
                        value={match.entry_mode ?? "gp"}
                        className={inputClass}
                        onChange={(event) => {
                          const mode = event.target.value as "gp" | "totals";
                          if (
                            hasAggregateScores(match) &&
                            !window.confirm(
                              "Changing point entry clears role scores and missing player points. Continue?"
                            )
                          )
                            return;
                          setMatch(resetScoreEntries(match, "unaccounted", mode));
                        }}
                      >
                        <option value="gp">GP points (default)</option>
                        <option value="totals">Total points (fallback)</option>
                      </select>
                    </label>
                  ) : null}
                </>
              ) : null}
              {!specialResult ? (
                <div className="text-sm font-semibold text-gray-200">
                  Format
                  {isEvent ? (
                    <ReadOnlyControl label="Format" locked value="5v5" />
                  ) : (
                    <select
                      aria-label="Format"
                      value={match.format ?? "5v5"}
                      onChange={(e) => updateMatch({ format: e.target.value })}
                      className={inputClass}
                    >
                      <option>5v5</option>
                      <option>4v4</option>
                      <option>FFA</option>
                    </select>
                  )}
                </div>
              ) : null}
              {!specialResult ? (
                <label className="text-sm font-semibold text-gray-200">
                  Races
                  <input
                    type="number"
                    min={1}
                    value={unaccounted ? (match.races_played ?? 12) : races.length}
                    onChange={(e) =>
                      unaccounted
                        ? updateMatch({ races_played: Number(e.target.value) })
                        : resizeRaces(Number(e.target.value))
                    }
                    className={inputClass}
                  />
                </label>
              ) : null}
              <label className="text-sm font-semibold text-gray-200">
                Review Notes
                <input
                  value={match.review_notes ?? ""}
                  onChange={(e) => updateMatch({ review_notes: e.target.value })}
                  className={inputClass}
                />
              </label>
            </div>
          </div>
          {!specialResult ? (
            <div className="mt-4 border-t border-white/10 pt-4">
              <div className="mb-2 flex items-center justify-between gap-3">
                <h3 className="text-sm font-bold">Room Codes</h3>
                <button
                  type="button"
                  onClick={addRoomCode}
                  className="rounded-md border border-white/15 bg-white/10 px-3 py-1.5 text-sm font-semibold hover:bg-white/15"
                >
                  Add room code
                </button>
              </div>
              <div className="grid gap-3 md:grid-cols-3">
                {(match.rxx?.length ? match.rxx : [""]).map((code, index) => (
                  <div key={index} className="grid grid-cols-[1fr_auto] items-end gap-2">
                    <label className={smallLabel}>
                      Room code {index + 1}
                      <input
                        value={code}
                        onChange={(e) => updateRoomCode(index, e.target.value)}
                        className={inputClass}
                      />
                    </label>
                    <button
                      type="button"
                      title="Remove room code"
                      onClick={() => removeRoomCode(index)}
                      className="mb-0.5 h-10 px-3 text-red-300 hover:bg-red-950/40"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-xs text-gray-400">
                Add a code only when the room resets or changes host. Codes are kept in
                chronological order.
              </p>
            </div>
          ) : (
            <p className="mt-4 rounded-md border border-sky-300/25 bg-sky-950/30 px-4 py-3 text-sm text-sky-100">
              Metadata-only result: standings will use the fixed score, and no players, room codes,
              tracks, or race results will be stored.
            </p>
          )}
        </section>
        <div className="contents">
          <section className="mb-5 rounded-lg border border-white/10 bg-zinc-950/85 p-4 shadow-2xl">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-xl font-bold">Teams And Players</h2>
              {!specialResult && Object.keys(match.teams ?? {}).length > 0 ? (
                <button
                  type="button"
                  aria-expanded={pasteRosterOpen}
                  aria-controls="paste-roster-panel"
                  disabled={
                    previewLoading || commitLoading || editReloading || Boolean(commitResult)
                  }
                  onClick={() => setPasteRosterOpen((open) => !open)}
                  className="rounded-md border border-white/20 px-3 py-2 text-sm font-semibold hover:bg-white/10 disabled:opacity-40"
                >
                  Extract roster
                </button>
              ) : null}
            </div>
            {!specialResult && pasteRosterOpen && Object.keys(match.teams ?? {}).length > 0 ? (
              <PasteRosterPanel
                match={match}
                scrimmage={scrimmage}
                scopeValid={isEvent || divisionValid}
                eventRoster={fixture?.slot.roster}
                seasonTeams={availableTeams}
                disabled={previewLoading || commitLoading || editReloading || Boolean(commitResult)}
                onApply={(assignments, newTags) => {
                  setMatch((current) => addPastedRoster(current, assignments, newTags));
                  setPasteRosterOpen(false);
                }}
                onClose={() => setPasteRosterOpen(false)}
              />
            ) : null}
            <FieldIssues field="teams" issues={issues} />
            <div className="grid gap-5 xl:grid-cols-2">
              {Object.entries(match.teams ?? {}).map(([teamKey, team]) => {
                const currentTag = teamTag(teamKey, team);
                const resolvedTeam = findTeamScope(availableTeams, currentTag);
                const proposedTeamEntry = newEntries.find(
                  (entry) =>
                    entry.type === "team" && normalized(entry.value) === normalized(currentTag)
                );
                const approvedTeam =
                  proposedTeamEntry && approvalDecisions[proposedTeamEntry.key] === "approved";
                return (
                  <article
                    key={teamKey}
                    data-team-key={teamKey}
                    className="border border-white/10 bg-black/25 p-4"
                  >
                    <div className="grid gap-3 sm:grid-cols-[1fr_8rem_8rem_auto]">
                      <label className={smallLabel}>
                        Team name or tag
                        <input
                          readOnly={!!fixture && !fixture.choose}
                          list={scrimmage ? undefined : "team-scope-options"}
                          aria-label="Team name or tag"
                          value={currentTag}
                          onChange={(e) => {
                            const entered = e.target.value;
                            const selected = findTeamScope(availableTeams, entered);
                            updateTeam(teamKey, (current) => ({
                              ...current,
                              table_tag_str: `${selected?.clan_tag ?? entered} ${teamColor(current)}`,
                            }));
                          }}
                          placeholder="Enter a team name or tag"
                          className={`${inputClass} ${scrimmage ? "" : resolvedTeam ? "border-emerald-400/70" : approvedTeam ? "border-amber-300/70" : teamsLoaded ? "border-red-400/70" : ""}`}
                        />
                        {!scrimmage ? (
                          <span
                            className={`mt-1 block text-xs ${resolvedTeam ? "text-emerald-300" : approvedTeam ? "text-amber-300" : teamsLoaded ? "text-red-300" : "text-gray-400"}`}
                          >
                            {resolvedTeam ? (
                              <>
                                Confirmed:{" "}
                                <span className="normal-case">
                                  {resolvedTeam.display_name || resolvedTeam.canonical_name}
                                </span>
                              </>
                            ) : approvedTeam ? (
                              proposedTeamEntry?.kind === "existing_team_new_scope" ? (
                                `Existing team; approved for ${match.season} ${match.division}`
                              ) : (
                                "Approved as a completely new team"
                              )
                            ) : teamsLoaded ? (
                              fixture ? (
                                currentTag ? (
                                  "Not registered in this tournament"
                                ) : (
                                  "Choose a tournament team"
                                )
                              ) : (
                                "Not found in selected league/season/division"
                              )
                            ) : (
                              "Checking database..."
                            )}
                          </span>
                        ) : null}
                      </label>
                      <label className={smallLabel}>
                        Color
                        <input
                          value={teamColor(team)}
                          onChange={(e) =>
                            updateTeam(teamKey, (current) => ({
                              ...current,
                              hex_color: e.target.value.toUpperCase(),
                              table_tag_str: `${teamTag(teamKey, current)} ${e.target.value.toUpperCase()}`,
                            }))
                          }
                          className={`${inputClass} text-center uppercase`}
                        />
                      </label>
                      {!specialResult ? (
                        <label className={smallLabel}>
                          Penalty
                          <input
                            type="number"
                            value={team.penalties ?? 0}
                            onChange={(e) =>
                              updateTeam(teamKey, (current) => ({
                                ...current,
                                penalties: Number(e.target.value) || 0,
                              }))
                            }
                            className={inputClass}
                          />
                        </label>
                      ) : null}
                      <button
                        type="button"
                        title={`Delete team ${currentTag || teamKey}`}
                        disabled={isEvent}
                        onClick={() => removeTeam(teamKey)}
                        className="mt-5 h-10 px-3 text-red-300 hover:bg-red-950/40"
                      >
                        Delete team
                      </button>
                    </div>
                    {availableTeams.length > 0 && (!fixture || fixture.choose) ? (
                      <TeamScopePool
                        tournament={isEvent}
                        teams={availableTeams}
                        selectedEntryId={resolvedTeam?.team_season_entry_id}
                        assignedEntryIds={assignedEntryIds}
                        onSelect={(selected) =>
                          updateTeam(teamKey, (current) => ({
                            ...current,
                            table_tag_str: `${selected.clan_tag} ${teamColor(current)}`,
                          }))
                        }
                      />
                    ) : null}
                    {!specialResult ? (
                      <div className="mt-4 space-y-3">
                        {Object.entries(team.players ?? {}).map(([code, player]) => {
                          const key = `${teamKey}::${code}`;
                          const state = identityStates[key];
                          const proposedPlayerEntry = newEntries.find(
                            (entry) => entry.type === "player" && entry.friend_code === code
                          );
                          const approvedPlayerEntry =
                            proposedPlayerEntry &&
                            approvalDecisions[proposedPlayerEntry.key] === "approved";
                          const duplicatePlayerLabel = duplicatePlayerLabels.get(key);
                          const cardDisplayName =
                            state?.identity?.canonical_name ||
                            (proposedPlayerEntry?.kind === "existing_player_new_friend_code"
                              ? proposedPlayerEntry.proposed_player?.canonical_name
                              : null) ||
                            player.lounge_name ||
                            player.table_name ||
                            player.mii_name ||
                            code;
                          return (
                            <div
                              key={key}
                              data-player-key={key}
                              className="border-t border-white/10 pt-3"
                            >
                              <div className="mb-2">
                                <span className="text-sm font-semibold text-gray-200">
                                  {cardDisplayName}
                                </span>
                              </div>
                              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[11rem_repeat(4,minmax(0,1fr))_auto]">
                                <label className={smallLabel}>
                                  Friend code
                                  {scrimmage ? " (optional)" : null}
                                  <input
                                    defaultValue={code.startsWith("NEW-") ? "" : code}
                                    onBlur={(e) =>
                                      renamePlayer(teamKey, code, e.target.value.trim())
                                    }
                                    className={inputClass}
                                    placeholder="0000-0000-0000"
                                  />
                                </label>
                                {(["lounge_name", "table_name", "mii_name", "flag"] as const).map(
                                  (field) => (
                                    <label key={field} className={smallLabel}>
                                      {field.replace("_", " ")}
                                      <input
                                        value={String(player[field] ?? "")}
                                        onChange={(e) =>
                                          updatePlayer(teamKey, code, (current) => ({
                                            ...current,
                                            [field]: e.target.value,
                                          }))
                                        }
                                        className={inputClass}
                                      />
                                    </label>
                                  )
                                )}
                                <div className="mt-5 grid gap-1 lg:row-span-2">
                                  <button
                                    type="button"
                                    title="Remove player"
                                    onClick={() => removePlayer(teamKey, code)}
                                    className="h-10 px-3 text-red-300 hover:bg-red-950/40"
                                  >
                                    Remove
                                  </button>
                                  <details className="relative">
                                    <summary className="flex h-10 cursor-pointer list-none items-center justify-center px-3 text-blue-300 hover:bg-blue-950/40">
                                      Change Team
                                    </summary>
                                    <div className="absolute right-0 z-20 mt-1 min-w-36 rounded border border-white/15 bg-zinc-950 p-1 shadow-xl">
                                      {Object.entries(match.teams ?? {})
                                        .filter(([targetTeamKey]) => targetTeamKey !== teamKey)
                                        .map(([targetTeamKey, targetTeam]) => (
                                          <button
                                            key={targetTeamKey}
                                            type="button"
                                            onClick={() => movePlayer(key, targetTeamKey)}
                                            className="block w-full rounded px-3 py-2 text-left text-sm text-gray-200 hover:bg-white/10"
                                          >
                                            {teamTag(targetTeamKey, targetTeam)}
                                          </button>
                                        ))}
                                    </div>
                                  </details>
                                </div>
                                <div className="flex flex-wrap items-center gap-3 text-sm sm:col-span-2 lg:col-span-5">
                                  {state?.status === "checking" ? (
                                    <span className="text-gray-400">Checking database…</span>
                                  ) : null}
                                  {duplicatePlayerLabel ? (
                                    <span className="text-red-300">
                                      Duplicate player: this resolves to the same database player as{" "}
                                      {duplicatePlayerLabel}.
                                    </span>
                                  ) : state?.status === "confirmed" ? (
                                    <span className="text-emerald-300">
                                      Confirmed:{" "}
                                      {state.identity?.canonical_name ||
                                        `Player ${state.identity?.player_id}`}
                                    </span>
                                  ) : null}
                                  {state?.status === "new" && (
                                    <span className="text-amber-300">
                                      {approvedPlayerEntry
                                        ? proposedPlayerEntry.kind ===
                                          "existing_player_new_friend_code"
                                          ? `Approved for player ID ${proposedPlayerEntry.proposed_player_id}`
                                          : "Approved as a new player"
                                        : state.message || "New friend code: approval required"}
                                    </span>
                                  )}
                                  {state?.status === "conflict" && (
                                    <span className="text-red-300">{state.message}</span>
                                  )}
                                  {!unaccounted && isFfa(match.format) && (
                                    <label className="flex items-center gap-2">
                                      Player penalty
                                      <input
                                        type="number"
                                        value={player.penalties ?? 0}
                                        onChange={(e) =>
                                          updatePlayer(teamKey, code, (current) => ({
                                            ...current,
                                            penalties: Number(e.target.value) || 0,
                                          }))
                                        }
                                        className="w-20 rounded border border-white/15 bg-black/40 p-1"
                                      />
                                    </label>
                                  )}
                                  {!isFfa(match.format) && (player.penalties ?? 0) !== 0 && (
                                    <span className="text-amber-300">
                                      Legacy player penalty: {player.penalties}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                    {unaccounted ? (
                      <UnaccountedScoreEntry
                        match={match}
                        team={team}
                        updatePlayer={(fc, update) => updatePlayer(teamKey, fc, update)}
                        updateTeam={(update) => updateTeam(teamKey, update)}
                      />
                    ) : null}
                    {!specialResult &&
                    resolvedTeam &&
                    ((fixture && !selectionMessage) ||
                      (leagueValid && seasonValid && divisionValid)) ? (
                      <TeamRosterPool
                        tournamentPlayers={
                          fixture &&
                          (fixture.slot.roster ?? [])
                            .filter((p) => p.entry === resolvedTeam.team_season_entry_id)
                            .map((p) => ({
                              player_id: p.player_id,
                              player_season_entry_id: p.registration_id,
                              canonical_name: p.name,
                              friend_code: p.code,
                              friend_codes: [p.code],
                              lounge_name: null,
                              mii_name: null,
                              flag: null,
                            }))
                        }
                        key={`${match.league}:${match.season}:${match.division}:${resolvedTeam.team_season_entry_id}`}
                        league={match.league ?? ""}
                        season={match.season ?? ""}
                        division={match.division ?? ""}
                        teamId={resolvedTeam.team_id}
                        teamSeasonEntryId={resolvedTeam.team_season_entry_id}
                        currentFriendCodes={configuredFriendCodes}
                        currentPlayerIds={configuredPlayerIds}
                        onAdd={(player) => addRosterPlayer(teamKey, player)}
                        onErrorChange={(message) =>
                          setLookupIssue(
                            `roster:${teamKey}`,
                            message ? { level: "error", message } : null
                          )
                        }
                      />
                    ) : null}
                    {!specialResult ? (
                      <button
                        type="button"
                        onClick={() => addPlayer(teamKey)}
                        className="mt-4 rounded-md border border-white/20 bg-white/10 px-4 py-2 font-semibold"
                      >
                        Add Player
                      </button>
                    ) : null}
                  </article>
                );
              })}
            </div>
            <datalist id="team-scope-options">
              {availableTeams.flatMap((team) => [
                <option key={`${team.team_id}-tag-${team.clan_tag}`} value={team.clan_tag}>
                  {team.display_name || team.canonical_name}
                </option>,
                <option key={`${team.team_id}-name-${team.display_name}`} value={team.display_name}>
                  {team.clan_tag}
                </option>,
              ])}
            </datalist>
          </section>
          {!specialResult && !unaccounted ? (
            <section className="mb-5 rounded-lg border border-white/10 bg-zinc-950/85 p-4 shadow-2xl">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-xl font-bold">Race Entry</h2>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setRaceView("one")}
                    className={`rounded px-3 py-2 ${raceView === "one" ? "bg-blue-500" : "bg-white/10"}`}
                  >
                    One Race
                  </button>
                  <button
                    type="button"
                    onClick={() => setRaceView("all")}
                    className={`rounded px-3 py-2 ${raceView === "all" ? "bg-blue-500" : "bg-white/10"}`}
                  >
                    All Races
                  </button>
                </div>
              </div>
              {raceView === "one" && (
                <div className="mb-4 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] justify-items-center gap-2">
                  <button
                    type="button"
                    disabled={activeRace === 0}
                    onClick={() => setActiveRace((r) => r - 1)}
                    className="justify-self-start rounded bg-white/10 px-3 py-2 disabled:opacity-30"
                  >
                    Previous
                  </button>
                  <select
                    aria-label="Race selection"
                    value={activeRace}
                    onChange={(e) => setActiveRace(Number(e.target.value))}
                    className="rounded border border-white/15 bg-zinc-900 px-4 py-2"
                  >
                    {races.map((race, index) => (
                      <option key={index} value={index}>
                        Race {race.raceNumber}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={activeRace === races.length - 1}
                    onClick={() => setActiveRace((r) => r + 1)}
                    className="justify-self-end rounded bg-white/10 px-3 py-2 disabled:opacity-30"
                  >
                    Next
                  </button>
                </div>
              )}
              <TrackSuggestions id="track-options" catalog={trackFieldCatalog} />
              <div className="space-y-5">
                {raceIndexes.map((raceIndex) => {
                  const race = races[raceIndex];
                  const assigned = new Set([
                    ...race.placements.flatMap((placement) =>
                      placement ? [placement.playerKey] : []
                    ),
                    ...race.unplacedResults.map((result) => result.playerKey),
                  ]);
                  const uploaderPreference =
                    resultsImport?.index === raceIndex && resultsImport.race === race
                      ? resultsImport.open
                      : undefined;
                  const uploaderOpen =
                    !bulkOpen &&
                    Boolean(players.length) &&
                    (uploaderPreference ??
                      (!explicitlyOpenedUploader &&
                        raceIndex === activeRace &&
                        !race.placements.some(Boolean)));
                  const uploaderId = `race-image-extraction-${raceIndex}`;
                  return (
                    <article key={raceIndex} className="border border-white/10 bg-black/25 p-4">
                      <div className="mb-4 grid gap-3 sm:grid-cols-[7rem_minmax(0,1fr)_10rem] lg:grid-cols-[7rem_minmax(12rem,1fr)_10rem_auto]">
                        <label className={smallLabel}>
                          Race number
                          <input
                            key={race.raceNumber}
                            type="number"
                            min={1}
                            max={races.length}
                            step={1}
                            defaultValue={race.raceNumber}
                            onBlur={(event) => {
                              const input = event.currentTarget;
                              const nextNumber = input.valueAsNumber;
                              input.value = String(race.raceNumber);
                              moveRace(raceIndex, nextNumber);
                            }}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") event.currentTarget.blur();
                            }}
                            className={inputClass}
                          />
                        </label>
                        <RaceTrackField
                          raceNumber={race.raceNumber}
                          value={race.trackName}
                          catalog={trackFieldCatalog}
                          listId="track-options"
                          onChange={(value) => updateRaceTrack(raceIndex, value)}
                        />
                        <label className={smallLabel}>
                          Room size
                          <select
                            value={race.roomSize}
                            onChange={(e) => setRoomSize(raceIndex, Number(e.target.value))}
                            className={inputClass}
                          >
                            {Object.keys(SCORE_TABLES).map((size) => (
                              <option key={size}>{size}</option>
                            ))}
                          </select>
                        </label>
                        <div className="flex flex-wrap items-center justify-end gap-3 self-start sm:col-span-3 lg:col-span-1 lg:mt-5">
                          <span className="text-sm text-gray-300">
                            {race.placements.filter(Boolean).length} / {race.roomSize} placed
                            {race.unplacedResults.length
                              ? `; ${race.unplacedResults.length} DC award`
                              : ""}
                            {race.missingPlayerResults.length
                              ? `; ${race.missingPlayerResults.length} team missing`
                              : ""}
                          </span>
                          <button
                            type="button"
                            disabled={!race.placements.some(Boolean)}
                            onClick={() =>
                              setRace(raceIndex, (current) => ({
                                ...current,
                                placements: Array(current.roomSize).fill(null),
                              }))
                            }
                            className="rounded-md border border-red-400/30 bg-red-950/30 px-3 py-2 text-sm font-semibold leading-4 text-red-200 hover:bg-red-950/50 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            Clear all positions
                          </button>
                        </div>
                      </div>
                      <div className="mb-4 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => insertRace(raceIndex, "before")}
                          className="rounded-md border border-white/15 bg-white/10 px-3 py-2 text-sm font-semibold hover:bg-white/15"
                        >
                          Insert race before
                        </button>
                        <button
                          type="button"
                          onClick={() => insertRace(raceIndex, "after")}
                          className="rounded-md border border-white/15 bg-white/10 px-3 py-2 text-sm font-semibold hover:bg-white/15"
                        >
                          Insert race after
                        </button>
                        <button
                          type="button"
                          disabled={races.length <= 1}
                          onClick={() => deleteRace(raceIndex)}
                          className="rounded-md border border-red-400/30 bg-red-950/30 px-3 py-2 text-sm font-semibold text-red-200 hover:bg-red-950/50 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          Delete race
                        </button>
                        <div className="ml-auto flex flex-wrap justify-end gap-2">
                          <button
                            type="button"
                            disabled={previewLoading || commitLoading || !players.length}
                            onClick={() => {
                              setExtractionResult(undefined);
                              setResultsImport(undefined);
                              setBulkOpen(true);
                            }}
                            className="rounded-md border border-blue-300/40 bg-blue-900/40 px-3 py-2 text-sm font-semibold text-blue-100 hover:bg-blue-900/60 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            Bulk Extraction
                          </button>
                          <button
                            type="button"
                            aria-expanded={uploaderOpen}
                            aria-controls={uploaderOpen ? uploaderId : undefined}
                            disabled={
                              !uploaderOpen && (previewLoading || commitLoading || !players.length)
                            }
                            title={
                              !players.length
                                ? "Add players before importing a race image."
                                : undefined
                            }
                            onClick={() => {
                              setExtractionResult(undefined);
                              setResultsImport({ index: raceIndex, race, open: !uploaderOpen });
                            }}
                            className="rounded-md border border-blue-300/40 bg-blue-900/40 px-3 py-2 text-sm font-semibold text-blue-100 hover:bg-blue-900/60 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            {uploaderOpen ? "Hide image uploader" : "Extract from Image"}
                          </button>
                        </div>
                      </div>
                      {uploaderOpen && (
                        <ImageExtractionUploader
                          id={uploaderId}
                          label={`Image extraction for Race ${race.raceNumber}`}
                          {...resultsImageCopy}
                          path={resultsImportPath}
                          focusOnMount={uploaderPreference === true}
                          blocked={previewLoading || commitLoading}
                          scanImage={(file, signal) =>
                            scanResultsImage(file, extractionRoster, race.roomSize, signal)
                          }
                          onExtracted={(rows) => {
                            const result = applyRaceImage(raceIndex, race, rows);
                            setExtractionResult(result);
                            setResultsImport({ index: raceIndex, race: result.race, open: false });
                          }}
                        />
                      )}
                      {extractionResult?.race === race && (
                        <p role="status" className="mb-3 text-sm text-gray-300">
                          {extractionResult.added
                            ? `Added ${extractionResult.added} ${extractionResult.added === 1 ? "placement" : "placements"} from the image.`
                            : "No new placements were added."}
                        </p>
                      )}
                      <div className="mb-4 border border-amber-400/30 bg-amber-950/25 p-3">
                        <div className="mb-2 flex flex-wrap items-end justify-between gap-3">
                          <div>
                            <p className="text-xs font-semibold uppercase text-amber-200">
                              Player Disconnect: Points Without Placement
                            </p>
                            <p className="mt-1 text-xs text-amber-100/80">
                              Use this when a configured player misses the finish but receives
                              disconnection points.
                            </p>
                          </div>
                          <label className={smallLabel}>
                            Add disconnected player
                            <select
                              value=""
                              onChange={(event) =>
                                addDisconnectedPlayerResult(raceIndex, event.target.value)
                              }
                              className={inputClass}
                            >
                              <option value="">Select player</option>
                              {players
                                .filter((player) => !assigned.has(player.playerKey))
                                .map((player) => (
                                  <option key={player.playerKey} value={player.playerKey}>
                                    {displayName(player.playerKey)}
                                  </option>
                                ))}
                            </select>
                          </label>
                        </div>
                        {race.unplacedResults.length > 0 && (
                          <div className="space-y-2">
                            {race.unplacedResults.map((result) => (
                              <div
                                key={result.playerKey}
                                className="grid gap-2 border border-amber-300/20 bg-black/20 px-3 py-2 text-sm sm:grid-cols-[minmax(12rem,1fr)_8rem_auto]"
                              >
                                <span className="self-center">
                                  <strong>{displayName(result.playerKey)}</strong> has no finishing
                                  position.
                                </span>
                                <label className={smallLabel}>
                                  DC points
                                  <input
                                    type="number"
                                    min={0}
                                    max={15}
                                    value={result.score}
                                    onChange={(event) =>
                                      updateDisconnectedPlayerResult(
                                        raceIndex,
                                        result.playerKey,
                                        Number(event.target.value)
                                      )
                                    }
                                    className={inputClass}
                                  />
                                </label>
                                <button
                                  type="button"
                                  onClick={() => releaseUnplacedResult(raceIndex, result.playerKey)}
                                  className="self-end rounded-md border border-amber-300/30 px-3 py-2 text-xs font-semibold text-amber-100 hover:bg-amber-900/30"
                                >
                                  Release to player pool
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="mb-4 border border-white/10 bg-black/20 p-3">
                        <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <p className="text-xs font-semibold uppercase text-gray-300">
                              Team Missing Player
                            </p>
                            <p className="mt-1 text-xs text-gray-400">
                              Use this when a team starts short or continues short after an
                              unreplaced disconnect. This result does not occupy a finishing
                              position.
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => addMissingPlayerResult(raceIndex)}
                            className="rounded-md border border-white/15 bg-white/10 px-3 py-2 text-sm font-semibold hover:bg-white/15"
                          >
                            Add missing player points
                          </button>
                        </div>
                        {race.missingPlayerResults.length > 0 && (
                          <div className="space-y-2">
                            {race.missingPlayerResults.map((result, resultIndex) => (
                              <div
                                key={resultIndex}
                                className="grid gap-2 border border-white/10 bg-zinc-900/60 p-2 sm:grid-cols-[minmax(10rem,1fr)_minmax(13rem,1fr)_8rem_auto]"
                              >
                                <label className={smallLabel}>
                                  Team
                                  <select
                                    value={result.teamKey}
                                    onChange={(event) =>
                                      updateMissingPlayerResult(raceIndex, resultIndex, {
                                        teamKey: event.target.value,
                                      })
                                    }
                                    className={inputClass}
                                  >
                                    {Object.entries(match.teams ?? {}).map(([teamKey, team]) => (
                                      <option key={teamKey} value={teamKey}>
                                        {teamTag(teamKey, team)}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                <label className={smallLabel}>
                                  Reason
                                  <select
                                    value={result.reason}
                                    onChange={(event) =>
                                      updateMissingPlayerResult(raceIndex, resultIndex, {
                                        reason: event.target
                                          .value as RaceDraft["missingPlayerResults"][number]["reason"],
                                      })
                                    }
                                    className={inputClass}
                                  >
                                    <option value="short_roster">Started with four players</option>
                                    <option value="unreplaced_disconnect">
                                      Disconnect/sub not replaced
                                    </option>
                                    <option value="unknown">Unknown / legacy source</option>
                                  </select>
                                </label>
                                <label className={smallLabel}>
                                  Points
                                  <input
                                    type="number"
                                    min={0}
                                    value={result.score}
                                    onChange={(event) =>
                                      updateMissingPlayerResult(raceIndex, resultIndex, {
                                        score: Number(event.target.value),
                                      })
                                    }
                                    className={inputClass}
                                  />
                                </label>
                                <div className="flex flex-wrap items-end gap-1 sm:col-span-4">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      applyMissingPlayerResult(raceIndex, resultIndex, "all")
                                    }
                                    className="rounded border border-white/15 bg-white/5 px-3 py-2 text-xs font-semibold hover:bg-white/10"
                                  >
                                    Apply to all races
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      applyMissingPlayerResult(raceIndex, resultIndex, "remaining")
                                    }
                                    className="rounded border border-white/15 bg-white/5 px-3 py-2 text-xs font-semibold hover:bg-white/10"
                                  >
                                    Apply from this race onward
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      removeMissingPlayerResult(raceIndex, resultIndex)
                                    }
                                    className="ml-auto px-3 py-2 text-sm text-red-300 hover:bg-red-950/40"
                                  >
                                    Remove
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                      <div
                        onDragOver={(event) => event.preventDefault()}
                        onDrop={() => {
                          if (draggedPlayer) removePlayerFromRace(raceIndex, draggedPlayer);
                          setDraggedPlayer(null);
                        }}
                        className="mb-4 min-h-[6rem] border border-dashed border-white/20 bg-black/20 p-3"
                      >
                        <p className="mb-2 text-xs font-semibold uppercase text-gray-400">
                          Player Pool
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {players
                            .filter((player) => !assigned.has(player.playerKey))
                            .map(({ playerKey, teamKey }) => (
                              <button
                                key={playerKey}
                                type="button"
                                draggable
                                onDragStart={() => setDraggedPlayer(playerKey)}
                                onDragEnd={() => setDraggedPlayer(null)}
                                onClick={() => {
                                  const empty = race.placements.findIndex((slot) => !slot);
                                  if (empty >= 0) assignPlayer(raceIndex, empty, playerKey);
                                }}
                                style={{ borderColor: teamColor(match.teams?.[teamKey] ?? {}) }}
                                className="min-w-[8rem] cursor-grab rounded border-2 bg-zinc-900 px-3 py-2 text-center text-sm active:cursor-grabbing"
                              >
                                {displayName(playerKey)}
                              </button>
                            ))}
                        </div>
                      </div>
                      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                        {race.placements.map((placement, positionIndex) => (
                          <div
                            key={positionIndex}
                            draggable={Boolean(placement)}
                            onDragStart={() => {
                              if (placement) setDraggedPlayer(placement.playerKey);
                            }}
                            onDragEnd={() => setDraggedPlayer(null)}
                            onDragOver={(e) => e.preventDefault()}
                            onDrop={() => {
                              if (draggedPlayer)
                                assignPlayer(raceIndex, positionIndex, draggedPlayer);
                              setDraggedPlayer(null);
                            }}
                            className={`grid min-h-[7.5rem] grid-cols-[3rem_1fr] border border-white/10 bg-zinc-900/70 ${placement ? "cursor-grab active:cursor-grabbing" : ""}`}
                          >
                            <div className="flex flex-col items-center justify-center border-r border-white/10">
                              <strong>{positionIndex + 1}</strong>
                              <span className="text-sm text-blue-300">
                                {scoreForPosition(positionIndex + 1, race.roomSize)} pts
                              </span>
                            </div>
                            <div
                              className={`flex flex-col gap-2 p-2 ${placement ? "justify-evenly" : ""}`}
                            >
                              <select
                                aria-label={`Player in position ${positionIndex + 1}`}
                                value={placement?.playerKey ?? ""}
                                onChange={(e) =>
                                  e.target.value
                                    ? assignPlayer(raceIndex, positionIndex, e.target.value)
                                    : setRace(raceIndex, (current) => ({
                                        ...current,
                                        placements: current.placements.map((slot, index) =>
                                          index === positionIndex ? null : slot
                                        ),
                                      }))
                                }
                                className="w-full rounded border border-white/15 bg-black/40 p-2 text-sm"
                              >
                                <option value="">Select player</option>
                                {players
                                  .filter(
                                    (player) =>
                                      !assigned.has(player.playerKey) ||
                                      player.playerKey === placement?.playerKey
                                  )
                                  .map((player) => (
                                    <option key={player.playerKey} value={player.playerKey}>
                                      {displayName(player.playerKey)}
                                    </option>
                                  ))}
                              </select>
                              {placement && (
                                <div className="grid grid-cols-[1fr_1fr_auto] items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setRace(raceIndex, (current) => ({
                                        ...current,
                                        placements: current.placements.map((slot, index) =>
                                          index === positionIndex && slot
                                            ? { ...slot, role: "runner" }
                                            : slot
                                        ),
                                      }))
                                    }
                                    className={`rounded px-2 py-1 text-xs ${placement.role === "runner" ? "bg-blue-500" : "bg-white/10"}`}
                                  >
                                    Runner
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setRace(raceIndex, (current) => ({
                                        ...current,
                                        placements: current.placements.map((slot, index) =>
                                          index === positionIndex && slot
                                            ? { ...slot, role: "bagger" }
                                            : slot
                                        ),
                                      }))
                                    }
                                    className={`rounded px-2 py-1 text-xs ${placement.role === "bagger" ? "bg-amber-500 text-black" : "bg-white/10"}`}
                                  >
                                    Bagger
                                  </button>
                                  <button
                                    type="button"
                                    title="Clear position"
                                    onClick={() =>
                                      setRace(raceIndex, (current) => ({
                                        ...current,
                                        placements: current.placements.map((slot, index) =>
                                          index === positionIndex ? null : slot
                                        ),
                                      }))
                                    }
                                    className="px-2 text-red-300"
                                  >
                                    Clear
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          ) : null}
          {!specialResult && (!unaccounted || scrimmage) && <LiveMatchTable compiled={compiled} />}
          <section className="grid gap-5 lg:grid-cols-2">
            <section
              aria-label="Validation"
              className="rounded-lg border border-white/10 bg-zinc-950/85 p-4"
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold">Validation</h2>
                  <p className="mt-1 text-sm text-gray-300">
                    {displayedErrorCount} errors / {displayedIssues.length - displayedErrorCount}{" "}
                    warnings
                  </p>
                </div>
                {reviewButton}
              </div>
              {scrimmage ? (
                <p className="mb-3 text-sm text-gray-300">
                  Scrimmage tables are available in the Live Match Table. Review and upload are
                  disabled.
                </p>
              ) : errorCount > 0 ? (
                <p className="mb-3 text-sm font-semibold text-red-300">
                  Resolve all errors before reviewing this match for upload.
                </p>
              ) : null}
              <div className="max-h-96 space-y-2 overflow-auto">
                {displayedIssues.length === 0 ? (
                  <p className="text-emerald-300">
                    {scrimmage || commitResult || submissionReceipt
                      ? "No validation issues."
                      : editingId
                        ? "Ready to review changes."
                        : "Ready to review and upload."}
                  </p>
                ) : (
                  displayedIssues.map((issue, index) => (
                    <p
                      key={index}
                      className={`border p-2 text-sm ${issue.level === "error" ? "border-red-500/30 bg-red-950/30 text-red-200" : "border-amber-500/30 bg-amber-950/30 text-amber-200"}`}
                    >
                      <strong className="uppercase">{issue.level}</strong> {issue.message}
                    </p>
                  ))
                )}
              </div>
            </section>
            <details className="rounded-lg border border-white/10 bg-zinc-950/85 p-4">
              <summary className="cursor-pointer text-xl font-bold">Generated JSON Preview</summary>
              <pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap text-xs text-gray-300">
                {JSON.stringify(compiled, null, 2)}
              </pre>
            </details>
          </section>
          {fixture && !selectionMessage && (
            <TournamentDraft
              fixture={fixture}
              match={compiled}
              done={!!commitResult || !!submissionReceipt}
              reason={correctionReason}
              onReasonChange={(value) => {
                editorVersion.current += 1;
                setPreviewLoading(false);
                discardPreview();
                setCorrectionReason(value);
              }}
            />
          )}
          {!scrimmage && (tablePreview || previewError) && (
            <section
              ref={previewSection}
              className="mt-5 scroll-mt-4 rounded-lg border border-white/10 bg-zinc-950/85 p-4 shadow-2xl"
            >
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold">Match Table Preview</h2>
                  {!commitResult && tablePreview?.review_notes && (
                    <p className="mt-1 text-sm text-amber-300">{tablePreview.review_notes}</p>
                  )}
                  {previewMetadata && !commitResult && (
                    <p className="mt-1 break-all text-sm text-gray-300">
                      Archive destination:{" "}
                      <strong className="text-white">{previewMetadata.archive_path}</strong>
                    </p>
                  )}
                </div>
                {tablePreview && (
                  <div className="flex flex-wrap gap-2">
                    {tablePreview.score_source !== "unaccounted" && (
                      <MatchTableControls settings={tableSettings} setSettings={setTableSettings} />
                    )}
                    <LorenziTableButton
                      source={{
                        match: tablePreview,
                        title: tablePreview.label,
                        resultType: tablePreview.result_type,
                      }}
                    />
                  </div>
                )}
              </div>
              {previewError && (
                <p className="border border-red-500/30 bg-red-950/30 p-3 text-red-200">
                  {previewError}
                </p>
              )}
              {commitError && (
                <p className="mb-4 border border-red-500/30 bg-red-950/30 p-3 text-red-200">
                  {commitError}
                </p>
              )}
              {commitResult && (
                <div
                  role="status"
                  aria-label="Saved match"
                  className={
                    commitResult.archive_status === "repair_required"
                      ? "mb-4 border border-amber-400/35 bg-amber-950/25 p-3 text-amber-100"
                      : "mb-4 border border-emerald-400/35 bg-emerald-950/25 p-3 text-emerald-100"
                  }
                >
                  <p className="font-bold">{commitResult.message}</p>
                  <p className="mt-1 break-all text-sm">
                    Match ID {commitResult.match_id}
                    {commitResult.archive_path && <> · {commitResult.archive_path}</>}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {editMatchId ? (
                      <button
                        type="button"
                        disabled={editReloading}
                        onClick={() => void reloadEditedMatch()}
                        className="rounded bg-emerald-500 px-4 py-2 font-bold text-black hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {editReloading ? "Reloading…" : "Edit this match again"}
                      </button>
                    ) : commitResult.archive_status === "complete" ? (
                      <a
                        href={leaguePath(
                          `/json-editor?${fixture ? "correct_result" : "edit_match"}=${commitResult.match_id}`
                        )}
                        className="rounded bg-emerald-500 px-4 py-2 font-bold text-black hover:bg-emerald-400"
                      >
                        Edit this match again
                      </a>
                    ) : null}
                    {fixture && !editingId && (
                      <a
                        className="rounded border border-white/20 px-4 py-2 font-semibold text-white hover:bg-white/10"
                        href={leaguePath("/json-editor")}
                      >
                        Select next game
                      </a>
                    )}
                    <Link
                      to={leaguePath("/admin/database")}
                      className="rounded border border-white/20 px-4 py-2 font-semibold text-white hover:bg-white/10"
                    >
                      Return to Database Management
                    </Link>
                    {canViewDatabaseLog && (
                      <a
                        href="#database-activity"
                        className="rounded border border-white/20 px-4 py-2 font-semibold text-white hover:bg-white/10"
                      >
                        View database activity
                      </a>
                    )}
                  </div>
                </div>
              )}
              {submissionReceipt && (
                <div className="mb-4 border border-blue-400/35 bg-blue-950/35 p-3 text-blue-100">
                  <p className="font-bold">Submitted for administrator review.</p>
                  <p className="mt-1 text-sm">
                    Save receipt <strong>{submissionReceipt.receipt}</strong> to check its status.
                    {fixture && (
                      <a className="mt-2 block underline" href={leaguePath("/json-editor")}>
                        Select next game
                      </a>
                    )}
                  </p>
                </div>
              )}
              {tablePreview && previewMetadata && !commitResult && !submissionReceipt && (
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-y border-white/10 py-3">
                  <div>
                    <p className="font-semibold">
                      Preview complete; its database transaction has been rolled back.
                    </p>
                    <p className="text-sm text-gray-400">
                      {auth.session?.authenticated
                        ? editingId
                          ? "Saving validates the changes again, keeps the match ID and retains the previous source in the archive."
                          : pendingReview
                            ? "Confirming reruns validation and commits the database before promoting the accepted archive object."
                            : "Upload this match now, or submit it to the review queue without changing analytics."
                        : "You can submit this cleaned JSON to the administrator review queue; it will not change analytics yet."}
                    </p>
                  </div>
                  {issues.length > errorCount ? (
                    <label className="w-full rounded border border-amber-300/25 bg-amber-950/25 p-3 text-sm text-amber-100">
                      <input
                        type="checkbox"
                        checked={warningsAcknowledged}
                        onChange={(event) => setWarningsAcknowledged(event.target.checked)}
                        className="mr-2"
                      />
                      I reviewed and acknowledge the validation warnings above.
                    </label>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={discardPreview}
                      className="rounded border border-white/15 px-4 py-2 font-semibold hover:bg-white/10"
                    >
                      Discard preview
                    </button>
                    {auth.session?.authenticated && !pendingReview && !editingId ? (
                      <button
                        type="button"
                        disabled={
                          commitLoading ||
                          errorCount > 0 ||
                          (issues.length > errorCount && !warningsAcknowledged)
                        }
                        onClick={submitForReview}
                        className="rounded border border-blue-300/40 bg-blue-950/60 px-4 py-2 font-bold text-blue-100 hover:bg-blue-900/70 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {commitAction === "review" ? "Submitting..." : "Submit to review queue"}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      disabled={
                        commitLoading ||
                        errorCount > 0 ||
                        (issues.length > errorCount && !warningsAcknowledged)
                      }
                      onClick={
                        auth.session?.authenticated === true ? confirmUpload : submitForReview
                      }
                      className="rounded bg-emerald-500 px-4 py-2 font-bold text-black hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {commitAction === "upload" ||
                      (commitAction === "review" && !auth.session?.authenticated)
                        ? commitAction === "review"
                          ? "Submitting..."
                          : editingId
                            ? "Saving..."
                            : "Uploading..."
                        : auth.session?.authenticated
                          ? editingId
                            ? "Save match changes"
                            : pendingReview
                              ? "Accept reviewed match"
                              : "Confirm upload"
                          : "Submit for admin review"}
                    </button>
                  </div>
                  {errorCount > 0 && (
                    <p className="w-full text-sm text-red-300">
                      Resolve all validation errors before uploading.
                    </p>
                  )}
                </div>
              )}
              {tablePreview && <EditorMatchTable match={tablePreview} settings={tableSettings} />}
            </section>
          )}
          {canViewDatabaseLog ? (
            <section
              id="database-activity"
              aria-label="Database Addition Log"
              className="mt-5 border border-white/10 bg-zinc-950/85 p-4 shadow-2xl"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold">Database Addition Log</h2>
                  <p className="mt-1 text-sm text-gray-400">
                    {fixture
                      ? `Recent additions and match edits for ${fixture.title}.`
                      : "Recent league additions and match edits."}
                  </p>
                </div>
                <span
                  className={`text-sm font-semibold ${additionStreamStatus === "live" ? "text-emerald-300" : "text-amber-300"}`}
                >
                  {additionStreamStatus === "live"
                    ? "Live"
                    : additionStreamStatus === "connecting"
                      ? "Connecting"
                      : "Reconnecting"}
                </span>
              </div>
              <div
                role="log"
                aria-label="Database activity"
                className="mt-4 max-h-80 overflow-auto border-t border-white/10"
              >
                {additionLogs.length === 0 ? (
                  <p className="py-4 text-sm text-gray-400">No committed activity yet.</p>
                ) : (
                  additionLogs.map((entry) => (
                    <div
                      key={entry.id}
                      className="grid gap-1 border-b border-white/10 py-2 text-sm [overflow-wrap:anywhere] lg:grid-cols-[6rem_10rem_minmax(0,1fr)_15rem_auto] lg:items-center"
                    >
                      <span
                        className={`w-fit rounded px-2 py-0.5 text-xs font-bold uppercase ${entry.operation_type === "edit" ? "bg-amber-500/15 text-amber-300" : "bg-emerald-500/15 text-emerald-300"}`}
                      >
                        {entry.operation_type}
                      </span>
                      <span className="font-semibold text-blue-300">
                        {entry.entity_type.replaceAll("_", " ")}
                      </span>
                      <span>{entry.summary}</span>
                      <span
                        className="truncate text-xs text-gray-400"
                        title={entry.admin_email ?? ""}
                      >
                        {entry.admin_email ?? "Legacy import (email unavailable)"}
                      </span>
                      <span className="text-xs text-gray-500">
                        {entry.created_at
                          ? new Date(entry.created_at).toLocaleString()
                          : `#${entry.id}`}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </section>
          ) : !scrimmage && !auth.session?.authenticated ? (
            <section className="mt-5 border border-white/10 bg-zinc-950/85 p-4 text-sm text-gray-300">
              Public submissions enter the review queue only. Administrator sign-in is required to
              import matches or view database addition details.{" "}
              <Link to={leaguePath("/admin/access")} className="text-blue-300">
                Administrator sign-in
              </Link>
            </section>
          ) : null}
        </div>
        {bulkOpen && !specialResult && !unaccounted && (
          <BulkResultsImageDialog
            races={races}
            roster={extractionRoster}
            trackCatalog={trackFieldCatalog}
            onTrackChange={updateRaceTrack}
            onClose={() => setBulkOpen(false)}
            onExtracted={(index, rows) => applyRaceImage(index, races[index], rows).added}
          />
        )}
        {!scrimmage && approvalModalOpen && (
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="new-entry-title"
          >
            <div className="max-h-[85vh] w-full max-w-2xl overflow-auto rounded-md border border-white/15 bg-zinc-950 p-5 shadow-2xl">
              <h2 id="new-entry-title" className="text-xl font-bold">
                Review New Database Entries
              </h2>
              <p className="mt-2 text-sm text-gray-300">
                Every new entry must be approved before this match can proceed to database preview
                or final upload.
              </p>
              {identityMappingError ? (
                <p className="mt-3 border border-red-400/30 bg-red-950/30 p-3 text-sm text-red-200">
                  {identityMappingError}
                </p>
              ) : null}
              <div className="mt-4 space-y-3">
                {newEntries.map((entry) => {
                  const decision = approvalDecisions[entry.key];
                  const description = newEntryDescription(entry);
                  const identityConflict = entry.kind === "player_identity_conflict";
                  const crossLeagueTeam = entry.kind === "cross_league_team_match";
                  const teamResolution = teamIdentityResolutions[entry.key];
                  const playerIdentityEntry = entry.type === "player" && Boolean(entry.friend_code);
                  const explicitlyMapped = Boolean(
                    entry.friend_code && typeof playerIdentityLinks[entry.friend_code] === "number"
                  );
                  const creatingPlayer = Boolean(
                    entry.friend_code && playerIdentityLinks[entry.friend_code] === "create"
                  );
                  const approveLabel =
                    entry.kind === "new_league"
                      ? "Create league"
                      : entry.kind === "existing_player_new_friend_code"
                        ? "Approve link"
                        : entry.kind === "new_player_identity"
                          ? "Create player"
                          : "Approve";
                  return (
                    <div
                      key={entry.key}
                      className={`border p-3 ${identityConflict ? "border-red-400/40 bg-red-950/20" : decision === "approved" ? "border-emerald-400/40 bg-emerald-950/20" : decision === "rejected" ? "border-red-400/40 bg-red-950/20" : "border-white/15 bg-black/30"}`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-semibold">{description.heading}</p>
                        <span className="rounded bg-white/10 px-2 py-0.5 text-xs font-semibold uppercase text-gray-300">
                          {entry.type}
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-gray-300">{description.detail}</p>
                      {description.caution && (
                        <p className="mt-2 text-sm font-semibold text-amber-300">
                          {description.caution}
                        </p>
                      )}
                      <div className="mt-3 flex flex-wrap gap-2">
                        {!identityConflict && !crossLeagueTeam && (
                          <button
                            type="button"
                            onClick={() =>
                              setApprovalDecisions((current) => ({
                                ...current,
                                [entry.key]: "approved",
                              }))
                            }
                            className={`rounded px-3 py-1.5 text-sm font-semibold ${decision === "approved" ? "bg-emerald-500 text-black" : "border border-emerald-400/40 text-emerald-200 hover:bg-emerald-950/40"}`}
                          >
                            {approveLabel}
                          </button>
                        )}
                        {crossLeagueTeam
                          ? (entry.team_candidates ?? []).map((candidate) => {
                              const selected =
                                teamResolution?.action === "link" &&
                                teamResolution.team_id === candidate.team_id;
                              return (
                                <button
                                  key={candidate.team_id}
                                  type="button"
                                  onClick={() =>
                                    chooseTeamIdentityResolution(entry, {
                                      action: "link",
                                      team_id: candidate.team_id,
                                    })
                                  }
                                  className={`rounded px-3 py-1.5 text-sm font-semibold ${selected ? "bg-emerald-500 text-black" : "border border-emerald-400/40 text-emerald-200 hover:bg-emerald-950/40"}`}
                                >
                                  Merge with {candidate.canonical_name} (ID {candidate.team_id})
                                </button>
                              );
                            })
                          : null}
                        {crossLeagueTeam ? (
                          <button
                            type="button"
                            onClick={() =>
                              chooseTeamIdentityResolution(entry, { action: "create" })
                            }
                            className={`rounded px-3 py-1.5 text-sm font-semibold ${teamResolution?.action === "create" ? "bg-amber-400 text-black" : "border border-amber-400/40 text-amber-200 hover:bg-amber-950/40"}`}
                          >
                            Create entirely new team
                          </button>
                        ) : null}
                        {auth.session?.authenticated && playerIdentityEntry ? (
                          <button
                            type="button"
                            disabled={identityMappingLoading}
                            onClick={() =>
                              setIdentityPickerKey((current) =>
                                current === entry.key ? null : entry.key
                              )
                            }
                            className="rounded border border-blue-400/40 px-3 py-1.5 text-sm font-semibold text-blue-200 hover:bg-blue-950/40 disabled:opacity-40"
                          >
                            {explicitlyMapped || entry.kind === "existing_player_new_friend_code"
                              ? "Map to different player"
                              : "Map to existing player"}
                          </button>
                        ) : null}
                        {auth.session?.authenticated &&
                        !creatingPlayer &&
                        (explicitlyMapped || entry.kind === "existing_player_new_friend_code") ? (
                          <button
                            type="button"
                            disabled={identityMappingLoading}
                            onClick={() => void updatePlayerIdentityLink(entry, "create")}
                            className="rounded border border-amber-400/40 px-3 py-1.5 text-sm font-semibold text-amber-200 hover:bg-amber-950/40 disabled:opacity-40"
                          >
                            Create new player instead
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() =>
                            setApprovalDecisions((current) => ({
                              ...current,
                              [entry.key]: "rejected",
                            }))
                          }
                          className={`rounded px-3 py-1.5 text-sm font-semibold ${decision === "rejected" ? "bg-red-500 text-white" : "border border-red-400/40 text-red-200 hover:bg-red-950/40"}`}
                        >
                          Reject
                        </button>
                      </div>
                      {identityPickerKey === entry.key ? (
                        <ExistingPlayerPicker
                          initialQuery={entry.lounge_name ?? ""}
                          onSelect={(player) => void updatePlayerIdentityLink(entry, player)}
                          onErrorChange={reportPlayerSearchError}
                        />
                      ) : null}
                    </div>
                  );
                })}
              </div>
              <div className="mt-5 flex flex-wrap justify-end gap-2 border-t border-white/10 pt-4">
                <button
                  type="button"
                  onClick={() => {
                    scrollToPreviewAfterReview.current = false;
                    setApprovalModalOpen(false);
                  }}
                  className="rounded border border-white/15 px-4 py-2 font-semibold hover:bg-white/10"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={
                    previewLoading ||
                    identityMappingLoading ||
                    newEntries.length === 0 ||
                    newEntries.some(
                      (entry) =>
                        entry.kind === "player_identity_conflict" ||
                        approvalDecisions[entry.key] !== "approved" ||
                        (entry.kind === "cross_league_team_match" &&
                          !teamIdentityResolutions[entry.key])
                    )
                  }
                  onClick={async () => {
                    setApprovalModalOpen(false);
                    await generateTablePreview(newEntries);
                  }}
                  className="rounded bg-blue-500 px-4 py-2 font-bold hover:bg-blue-400 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {previewLoading ? "Generating preview..." : "Continue to preview"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
