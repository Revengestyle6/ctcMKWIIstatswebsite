import { expect, test } from "@playwright/test";
import mediaManifest from "../media-manifest.json" with { type: "json" };
import type { MatchDetail, MatchSummary } from "../src/features/match-history/matchHistoryViews";

const routes = [
  "/",
  "/stats",
  "/standings",
  "/top-team-players",
  "/tracks",
  "/best-matchups",
  "/matches",
  "/players/180",
  "/teams/41",
  "/json-editor",
  "/database-health",
  "/admin/access",
  "/admin/aliases",
  "/admin/review-queue",
];

test("site settings pause the slideshow and remember slideshow and music preferences", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Math.random = () => 0;
    const play = HTMLMediaElement.prototype.play;
    let interacted = false;
    window.addEventListener(
      "pointerdown",
      () => {
        interacted = true;
      },
      { capture: true }
    );
    HTMLMediaElement.prototype.play = function () {
      if (!interacted) {
        document.documentElement.dataset.autoplayBlocked = "true";
        return Promise.reject(new DOMException("Autoplay blocked", "NotAllowedError"));
      }
      return play.call(this);
    };
  });
  await page.clock.install();
  const audioRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/media/audio/")) {
      audioRequests.push(request.url());
    }
  });
  await page.goto("/?league=gsc");

  await expect(page.getByRole("heading", { name: "Thanks for Visiting!" })).toHaveCount(0);
  const settings = page.getByRole("button", { name: "Settings", exact: true });
  const panel = page.getByRole("region", { name: "Site settings" });
  const background = page.locator(".league-page-fallback img");
  const audio = page.locator("audio");
  await expect(panel).toBeHidden();
  await settings.click();
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "Close settings" }).click();
  await expect(panel).toBeHidden();
  await settings.click();

  const volume = panel.getByLabel("Volume");
  await volume.fill("0.6");
  await panel.getByRole("button", { name: "Pause slideshow" }).click();
  const pausedImage = await background.getAttribute("src");
  await panel.getByRole("button", { name: "Previous image" }).click();
  const lastImage = String(mediaManifest.leagues.gsc.backgroundCount).padStart(3, "0");
  await expect(background).toHaveAttribute(
    "src",
    `/media/leagues/gsc/backgrounds/${lastImage}.webp`
  );
  await panel.getByRole("button", { name: "Next image" }).click();
  await expect(background).toHaveAttribute("src", pausedImage ?? "");
  await page.clock.fastForward(20_000);
  expect(await background.getAttribute("src")).toBe(pausedImage);

  await panel.getByRole("button", { name: "Previous song" }).click();
  const lastTrack = String(mediaManifest.sharedAudioTrackCount).padStart(2, "0");
  await expect(audio).toHaveAttribute("src", `/media/audio/shared/track-${lastTrack}.mp3`);
  await expect(audio).toHaveJSProperty("paused", true);
  expect(audioRequests).toHaveLength(0);

  await panel.getByRole("button", { name: "Play music" }).click();
  await expect(audio).toHaveJSProperty("paused", false);
  await panel.getByRole("button", { name: "Next song" }).click();
  await expect(audio).toHaveAttribute("src", "/media/audio/shared/track-01.mp3");
  await expect(audio).toHaveJSProperty("paused", false);
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).currentTime))
    .toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();

  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-autoplay-blocked", "true");
  await settings.click();
  await expect(volume).toHaveValue("0.6");
  await expect(panel.getByRole("button", { name: "Resume slideshow" })).toBeVisible();
  const restoredImage = await background.getAttribute("src");
  await page.clock.fastForward(20_000);
  expect(await background.getAttribute("src")).toBe(restoredImage);
  await panel.getByRole("button", { name: "Resume slideshow" }).click();
  await page.clock.fastForward(16_000);
  await expect(background).not.toHaveAttribute("src", restoredImage ?? "");

  await expect(panel.getByText("Your browser needs a click to resume music.")).toBeVisible();
  await panel.getByRole("button", { name: "Resume music" }).click();
  await expect(audio).toHaveJSProperty("paused", false);
  await panel.getByRole("button", { name: "Pause music" }).click();
  await expect(audio).toHaveJSProperty("paused", true);
});

test("top-bar navigation follows the page hierarchy and opens direct destinations", async ({
  page,
}) => {
  await page.goto("/players/180?league=gsc");

  const backLink = page.getByRole("link", { name: "Back", exact: true });
  await expect(backLink).toHaveAttribute("href", "/players?league=gsc");
  await backLink.click();
  await expect(page).toHaveURL(/\/players\?league=gsc/);
  await expect(page.getByRole("link", { name: "Back", exact: true })).toHaveAttribute(
    "href",
    "/?league=gsc"
  );

  await page.getByRole("button", { name: "Pages" }).click();
  const navigation = page.getByRole("navigation", { name: "Page navigation" });
  await expect(navigation.getByRole("heading", { name: "Competition" })).toBeVisible();
  await navigation.getByRole("link", { name: "Track analytics" }).click();
  await expect(page).toHaveURL(/\/tracks\?league=gsc/);

  await page.goto("/?league=gsc");
  await expect(page.getByRole("button", { name: "Pages" })).toHaveCount(0);
});

test("track analytics supports comparison and per-track drill-down", async ({ page }) => {
  await page.goto("/tracks?league=ctc&season=s3&division=d1");
  const teamFilter = page.locator("label").filter({ hasText: /^Team/ }).locator("select");
  const minimumPlays = page
    .locator("label")
    .filter({ hasText: /^Minimum plays/ })
    .locator("input");

  await expect(page.getByRole("heading", { name: "Frequency vs. race margin" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "All tracks" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "When tracks appear" })).toBeVisible();
  const viewport = page.viewportSize();
  if (viewport && viewport.width >= 1280) {
    const comparisonPanels = await Promise.all(
      ["Frequency vs. race margin", "Team–track strengths", "Team–track struggles"].map(
        async (name) =>
          page.getByRole("heading", { name }).locator("xpath=ancestor::section[1]").boundingBox()
      )
    );
    const panelTops = comparisonPanels.map((box) => box?.y ?? 0);
    expect(Math.max(...panelTops) - Math.min(...panelTops)).toBeLessThan(2);
  }
  await expect(minimumPlays).toHaveValue("2");
  await minimumPlays.fill("3");
  await expect(page).toHaveURL(/min_races=3/);

  await page.getByLabel("Season").selectOption("");
  await expect(page).toHaveURL(/season=all&division=all/);
  await expect(page.getByLabel("Division")).toBeDisabled();
  await expect(teamFilter).toBeDisabled();

  await page.getByLabel("Season").selectOption("s3");
  await expect(page.getByLabel("Division")).toHaveValue("");
  await expect(teamFilter).toBeDisabled();
  await page.getByLabel("Division").selectOption("d1");
  await expect(teamFilter).toBeEnabled();

  const allTracks = page
    .getByRole("heading", { name: "All tracks" })
    .locator("xpath=ancestor::section[1]");
  const trackRows = allTracks.locator("tbody tr");
  await expect(trackRows).toHaveCount(10);
  await expect(trackRows.first().locator("td").first()).toHaveText("1");
  await expect(allTracks.getByText(/Showing 1–10 of \d+/).first()).toBeVisible();
  const nextTrackPage = allTracks.getByRole("button", { name: "Next track rankings page" }).first();
  await expect(nextTrackPage).toBeEnabled();
  await nextTrackPage.click();
  await expect(trackRows.first().locator("td").first()).toHaveText("11");
  await expect(
    allTracks.getByRole("button", { name: "Previous track rankings page" }).first()
  ).toBeEnabled();

  const trackDownloadPromise = page.waitForEvent("download");
  await allTracks.getByRole("button", { name: "Export CSV" }).click();
  const trackDownload = await trackDownloadPromise;
  expect(trackDownload.suggestedFilename()).toMatch(/^track-rankings-.*\.csv$/);

  const timingTable = page
    .getByRole("heading", { name: "When tracks appear" })
    .locator("xpath=ancestor::section[1]");
  await expect(timingTable.locator("tbody tr")).toHaveCount(10);
  await expect(timingTable.getByRole("button", { name: "Export CSV" })).toBeVisible();

  const strengths = page
    .getByRole("heading", { name: "Team–track strengths" })
    .locator("xpath=ancestor::section[1]");
  const struggles = page
    .getByRole("heading", { name: "Team–track struggles" })
    .locator("xpath=ancestor::section[1]");
  await expect(strengths.locator("ol > li")).toHaveCount(6);
  await expect(struggles.locator("ol > li")).toHaveCount(6);
  const strengthLifts = await strengths.locator("ol > li span.font-mono").allTextContents();
  const struggleLifts = await struggles.locator("ol > li span.font-mono").allTextContents();
  expect(strengthLifts.every((value) => Number.parseFloat(value) >= 0)).toBeTruthy();
  expect(struggleLifts.every((value) => Number.parseFloat(value) < 0)).toBeTruthy();
  const nextStrengthPage = strengths.getByRole("button", {
    name: "Next team–track strengths page",
  });
  await expect(nextStrengthPage).toBeEnabled();
  await nextStrengthPage.press("Enter");
  expect(await strengths.locator("ol > li").count()).toBeLessThanOrEqual(6);
  await expect(strengths.getByText(/Page 2 of \d+/)).toBeVisible();

  await trackRows.first().getByRole("link").first().click();

  await expect(page).toHaveURL(/\/tracks\/\d+\?.*league=ctc/);
  await expect(page.getByRole("heading", { name: "Race-slot distribution" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Race margin distribution" })).toBeVisible();
  const playerLeaderboard = page
    .getByRole("heading", { name: "Player leaderboard" })
    .locator("xpath=ancestor::section[1]");
  await expect(playerLeaderboard).toBeVisible();
  await expect(playerLeaderboard.getByRole("columnheader", { name: "Avg score" })).toBeVisible();
  await expect(playerLeaderboard.getByRole("columnheader", { name: "Team wins" })).toBeVisible();
  await expect(
    playerLeaderboard.getByRole("columnheader", { name: "Avg team margin" })
  ).toBeVisible();
  await expect(playerLeaderboard.getByRole("columnheader", { name: "#" })).toBeVisible();
  await expect(playerLeaderboard.getByRole("button", { name: "Export CSV" })).toBeVisible();
  expect(await playerLeaderboard.locator("tbody tr").count()).toBeLessThanOrEqual(10);
  await expect(playerLeaderboard.locator('tbody a[href^="/players/"]').first()).toBeVisible();
  const teamPerformance = page
    .getByRole("heading", { name: "Team performance" })
    .locator("xpath=ancestor::section[1]");
  await expect(teamPerformance).toBeVisible();
  await expect(teamPerformance.getByRole("columnheader", { name: "#" })).toBeVisible();
  await expect(teamPerformance.getByRole("button", { name: "Export CSV" })).toBeVisible();
  expect(await teamPerformance.locator("tbody tr").count()).toBeLessThanOrEqual(10);
  await expect(page.getByRole("heading", { name: "Recent races" })).toBeVisible();
});

test("standings renders the synchronized competition sections", async ({ page }) => {
  await page.goto("/standings?league=ctc&season=s3&division=d1");
  await expect(page.getByRole("heading", { name: "League Table" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Player GP Average" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Head-to-Head Results" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Playoff Bracket" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Eligible players" })).toBeVisible();
  await expect(page.getByRole("button", { name: "All players" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Running points" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Bagging points" })).toBeVisible();
  await expect(page.getByTitle("Player GPs played / team GPs played")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Team Competition Status" })).toHaveCount(0);

  const matchupTable = page
    .getByRole("heading", { name: "Head-to-Head Results" })
    .locator("xpath=ancestor::section[1]")
    .locator("table");
  await expect(matchupTable).toHaveCSS("table-layout", "fixed");
  const diagonalLogo = matchupTable.locator('[data-diagonal-logo="true"]').first();
  await expect(diagonalLogo).toHaveCSS("object-fit", "cover");
  const logoBounds = await diagonalLogo.boundingBox();
  expect(logoBounds?.width).toBe(64);
  expect(logoBounds?.height).toBe(64);

  const matchupColumnWidths = await matchupTable
    .locator("thead th")
    .evaluateAll((headers) =>
      headers.slice(1).map((header) => header.getBoundingClientRect().width)
    );
  expect(Math.max(...matchupColumnWidths) - Math.min(...matchupColumnWidths)).toBeLessThan(1);

  const teamColumnWidth = await matchupTable
    .locator("thead th")
    .first()
    .evaluate((header) => header.getBoundingClientRect().width);
  expect(teamColumnWidth).toBeCloseTo(272, 0);

  const viewport = page.viewportSize();
  if (viewport && viewport.width >= 1024) {
    const horizontalOverflow = await matchupTable
      .locator("xpath=..")
      .evaluate((scroller) => scroller.scrollWidth - scroller.clientWidth);
    expect(horizontalOverflow).toBeLessThanOrEqual(1);
  }

  const teamNames = matchupTable.locator("tbody th:first-child a > span:first-of-type");
  await expect(teamNames.first()).not.toHaveCSS("text-overflow", "ellipsis");
  const clippedTeamNames = await teamNames.evaluateAll((names) =>
    names.filter((name) => name.scrollWidth > name.clientWidth).map((name) => name.textContent)
  );
  expect(clippedTeamNames).toEqual([]);

  const overlappingTeamIdentities = await matchupTable
    .locator("tbody th:first-child")
    .evaluateAll((cells) =>
      cells
        .filter((cell) => {
          const identity = cell.querySelector("a");
          if (!identity) return false;
          return identity.getBoundingClientRect().right > cell.getBoundingClientRect().right - 8;
        })
        .map((cell) => cell.textContent)
    );
  expect(overlappingTeamIdentities).toEqual([]);
});

test("unsupported tournament links keep the league editor closed", async ({ page }) => {
  await page.goto("/json-editor?league=ctc&tournament=ctwc&season=s2&division=d1");
  await expect(page.getByRole("alert")).toContainText("Competition unavailable.");
  await expect(page.getByRole("link", { name: /Return to/ })).toHaveAttribute(
    "href",
    "/?league=ctc"
  );
  await expect(page.getByRole("textbox")).toHaveCount(0);
});

test("match links preserve or recover the match competition scope", async ({ page, request }) => {
  const response = await request.get(
    "/api/matches?league=ctc&season=s2&division=d1&match_set=regular"
  );
  expect(response.ok()).toBeTruthy();
  const matches = (await response.json()) as Array<{ match_id: number }>;
  expect(matches.length).toBeGreaterThan(0);
  const matchId = matches[0].match_id;

  await page.goto("/standings?league=ctc&season=s2&division=d1");
  const standingsMatchLink = page.locator('a[href^="/matches?"]').first();
  const href = await standingsMatchLink.getAttribute("href");
  expect(href).toBeTruthy();
  const standingsTarget = new URL(href ?? "", page.url());
  expect(standingsTarget.searchParams.get("league")).toBe("ctc");
  expect(standingsTarget.searchParams.get("season")).toBe("s2");
  expect(standingsTarget.searchParams.get("division")).toBe("d1");
  expect(standingsTarget.searchParams.get("match")).toBeTruthy();

  await page.goto(`/matches?league=ctc&match=${matchId}`);
  await expect(page).toHaveURL(new RegExp(`season=s2.*division=d1.*match=${matchId}`));
  await expect(page.getByLabel("Match", { exact: true })).toHaveValue(String(matchId));
});

test("signed-in administrators can update a team competition status from standings", async ({
  page,
}) => {
  let submittedStatus = "";
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        authenticated: true,
        admin: { admin_user_id: 1, email: "admin@example.com", role: "admin" },
      }),
    })
  );
  await page.route("**/api/admin/team-season-entries/*/status", async (route) => {
    const payload = route.request().postDataJSON() as { status: string; note: string };
    submittedStatus = payload.status;
    const entryId = Number(
      route
        .request()
        .url()
        .match(/entries\/(\d+)\/status/)?.[1] ?? 0
    );
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        team_season_entry_id: entryId,
        status: payload.status,
        note: payload.note || null,
      }),
    });
  });

  await page.goto("/standings?league=ctc&season=s2&division=d1");
  await expect(page.getByRole("heading", { name: "Team Competition Status" })).toBeVisible();
  const status = page.getByLabel("Status");
  await expect(status.locator("option")).toHaveText(["Active", "Dropped"]);
  await status.selectOption("dropped");
  await page.getByRole("button", { name: "Save status" }).click();
  await expect(page.getByText("Competition status saved")).toBeVisible();
  expect(submittedStatus).toBe("dropped");
});

test("alias manager updates a selected team season entry through the shared status control", async ({
  page,
}) => {
  let submittedStatus = "";
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        authenticated: true,
        admin: { admin_user_id: 1, email: "admin@example.com", role: "admin" },
      }),
    })
  );
  await page.route("**/api/admin/aliases/tracks*", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" })
  );
  await page.route("**/api/admin/aliases/teams*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([{ id: 1, label: "TT — Test Team", secondary: "TT", alias_count: 0 }]),
    })
  );
  await page.route("**/api/admin/aliases/teams/1", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: 1,
        label: "TT — Test Team",
        canonical_name: null,
        secondary: "TT",
        alias_types: ["alias"],
        aliases: [],
        friend_codes: [],
        season_entries: [],
      }),
    })
  );
  await page.route("**/api/admin/teams/1/identity", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        team: {
          id: 1,
          canonical_name: "Test Team",
          canonical_tag: "TT",
          canonical_identity_override: false,
          canonical_league_preference: null,
        },
        league_identities: [],
        season_entries: [
          {
            id: 12,
            season: {
              id: 3,
              league: "gsc",
              code: "s3",
              name: "Season 3",
              season_number: 3,
            },
            division: { id: 4, code: "d1", name: "Division 1" },
            display_name: "Test Team",
            clan_tag: "TT",
            competition_status: "active",
            competition_status_note: null,
          },
        ],
      }),
    })
  );
  await page.route("**/api/admin/team-season-entries/12/status", async (route) => {
    const payload = route.request().postDataJSON() as { status: string; note: string };
    submittedStatus = payload.status;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        team_season_entry_id: 12,
        status: payload.status,
        note: payload.note || null,
      }),
    });
  });

  await page.goto("/admin/aliases?league=gsc");
  const managerTabs = page.getByRole("tablist", { name: "Database management sections" });
  await expect(managerTabs.getByRole("tab", { name: "Competition Setup" })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  const aliasWorkspace = page.getByRole("region", { name: "Alias management workspace" });
  await expect(page.getByRole("heading", { name: "Competition Setup" })).toBeVisible();
  await expect(aliasWorkspace).toBeHidden();
  await managerTabs.getByRole("tab", { name: "Match Data Management" }).click();
  await expect(page.getByRole("heading", { name: "Match Data Management" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Competition Setup" })).toHaveCount(0);
  await expect(aliasWorkspace).toBeHidden();
  await managerTabs.getByRole("tab", { name: "Alias Management" }).click();
  await expect(page.getByRole("heading", { name: "Alias Management" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Match Data Management" })).toHaveCount(0);
  await expect(aliasWorkspace).toBeVisible();
  await page.getByRole("tab", { name: "Teams" }).click();
  await page.getByRole("button", { name: /TT — Test Team/ }).click();
  const statusPanel = page
    .getByRole("heading", { name: "Team Competition Status", exact: true })
    .locator("xpath=ancestor::section[1]");
  await expect(statusPanel).toBeVisible();
  const statusSelects = statusPanel.locator("select");
  await expect(statusSelects.first().locator("option:checked")).toHaveText(/GSC S3 D1/);
  await expect(statusSelects.nth(1).locator("option")).toHaveText(["Active", "Dropped"]);
  await statusSelects.nth(1).selectOption("dropped");
  await statusPanel.getByRole("button", { name: "Save status" }).click();
  await expect(page.getByText("Competition status saved")).toBeVisible();
  expect(submittedStatus).toBe("dropped");
});

test("competition setup keeps actions independent and browses registered teams by division", async ({
  page,
}) => {
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        authenticated: true,
        admin: { admin_user_id: 1, email: "admin@example.com", role: "admin" },
      }),
    })
  );
  await page.route("**/api/admin/competition-setup?*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        league: "gsc",
        seasons: [
          {
            id: 3,
            league: "gsc",
            code: "s3",
            number: 3,
            name: "GSC Season 3",
            status: "active",
            starts_on: "2026-09-01",
            ends_on: "2026-12-01",
            divisions: [
              {
                id: 4,
                code: "d1",
                name: "Division 1",
                is_conference_based: false,
                conferences: [],
                playoff_team_count: 3,
              },
              {
                id: 5,
                code: "d2",
                name: "Division 2",
                is_conference_based: true,
                conferences: [
                  { id: 31, code: "a", name: "Gold Conference", sort_order: 1 },
                  { id: 32, code: "b", name: "Silver Conference", sort_order: 2 },
                ],
                playoff_team_count: 4,
              },
            ],
          },
        ],
        teams: [
          {
            id: 1,
            canonical_name: "Test Team",
            canonical_tag: "TT",
            league_identities: [{ league: "gsc", tag: "TT" }],
          },
        ],
        entries: [
          {
            id: 12,
            team: {
              id: 1,
              canonical_name: "Test Team",
              canonical_tag: "TT",
              league_identities: [],
            },
            season: { id: 3, code: "s3", name: "GSC Season 3" },
            division: { id: 5, code: "d2", name: "Division 2" },
            display_name: "Test Team",
            clan_tag: "TT",
            hex_color: "#3366CC",
            competition_status: "active",
            conference: { id: 31, code: "a", name: "Gold Conference", sort_order: 1 },
          },
        ],
      }),
    })
  );
  await page.route("**/api/admin/teams/1/logos", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        team: { id: 1, canonical_name: "Test Team", canonical_tag: "TT" },
        seasons: [],
        logos: [
          {
            id: 9,
            season: null,
            alt_text: "Test Team career logo",
            priority: 0,
            is_active: true,
            source: "upload",
            url: "/api/team-logos/9/content",
            created_at: null,
          },
        ],
      }),
    })
  );

  await page.goto("/admin/aliases?league=gsc");
  await expect(page.getByRole("heading", { name: "Create a season" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Create a division" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Create a canonical team" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Register a team for a division" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Edit a season" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Edit a division" })).toBeVisible();
  await expect(page.getByText(/^Step [1-5]$/)).toHaveCount(0);

  const divisionForm = page
    .getByRole("heading", { name: "Create a division" })
    .locator("xpath=ancestor::form[1]");
  const registrationForm = page
    .getByRole("heading", { name: "Register a team for a division" })
    .locator("xpath=ancestor::form[1]");
  await divisionForm.getByRole("combobox", { name: "Season", exact: true }).selectOption("3");
  await expect(divisionForm.getByLabel(/^Playoff qualifiers/)).toHaveValue("3");
  await divisionForm.getByLabel(/^Playoff qualifiers/).selectOption("4");
  await expect(divisionForm.getByLabel(/^Playoff qualifiers/)).toHaveValue("4");
  await expect(registrationForm.getByLabel(/^Division/)).toBeDisabled();
  await registrationForm.getByRole("combobox", { name: "Season", exact: true }).selectOption("3");
  await expect(registrationForm.getByLabel(/^Division/)).toBeEnabled();
  await registrationForm.getByLabel(/^Division/).selectOption("5");
  await registrationForm
    .getByRole("combobox", { name: "Conference", exact: true })
    .selectOption("31");
  await registrationForm.getByRole("combobox", { name: "Team", exact: true }).selectOption("1");
  await expect(registrationForm.getByLabel(/^Season display name/)).toHaveValue("Test Team");
  await expect(
    registrationForm.getByText(/only for the moment a team is initially added/)
  ).toBeVisible();
  await registrationForm.getByLabel(/^Logo choice/).selectOption("existing");
  await registrationForm.getByLabel(/^Existing logo/).selectOption("9");
  await expect(registrationForm.getByLabel(/^Logo scope/)).toHaveValue("season");
  await expect(registrationForm.getByRole("img", { name: "Test Team career logo" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Manage a team logo" })).toHaveCount(0);
  const registerButton = registrationForm.getByRole("button", { name: "Register team" });
  await expect(registerButton).toBeDisabled();
  await expect(
    registrationForm.getByRole("combobox", { name: "Team", exact: true }).locator("option:checked")
  ).toContainText("already registered in this division");

  await registrationForm.getByLabel(/^Division/).selectOption("4");
  await expect(registrationForm.getByText(/D2 as Test Team \(TT\)/)).toBeVisible();
  await expect(registerButton).toBeDisabled();
  await registrationForm.getByLabel(/^Season tag/).fill("TT2");
  await expect(registerButton).toBeEnabled();

  const seasonEditor = page
    .getByRole("heading", { name: "Edit a season" })
    .locator("xpath=ancestor::form[1]");
  await seasonEditor.getByLabel(/^Existing season/).selectOption("3");
  await expect(seasonEditor.getByLabel(/^Display name/)).toHaveValue("GSC Season 3");
  await expect(seasonEditor.getByLabel(/^Status/)).toHaveValue("active");
  await expect(seasonEditor.getByLabel(/^Start date/)).toHaveValue("2026-09-01");

  const divisionEditor = page
    .getByRole("heading", { name: "Edit a division" })
    .locator("xpath=ancestor::form[1]");
  await expect(divisionEditor.getByLabel(/^Existing division/)).toBeDisabled();
  await divisionEditor.getByLabel(/^Existing season/).selectOption("3");
  await expect(divisionEditor.getByLabel(/^Existing division/)).toBeEnabled();
  await divisionEditor.getByLabel(/^Existing division/).selectOption("4");
  await expect(divisionEditor.getByLabel(/^Playoff qualifiers/)).toHaveValue("3");
  await divisionEditor.getByLabel(/^Playoff qualifiers/).selectOption("4");
  await divisionEditor.getByLabel(/^Existing division/).selectOption("5");
  await expect(divisionEditor.getByLabel(/^Display name/)).toHaveValue("Division 2");
  await expect(divisionEditor.getByLabel(/^Conference-based division/)).toBeChecked();
  await expect(divisionEditor.getByLabel(/TT — Test Team/)).toHaveValue("a");

  const directory = page
    .getByRole("heading", { name: "Teams by division" })
    .locator("xpath=ancestor::section[1]");
  await expect(directory.getByLabel(/^Division/)).toBeDisabled();
  await directory.getByLabel(/^Season/).selectOption("3");
  await expect(directory.getByLabel(/^Division/)).toBeEnabled();
  await directory.getByLabel(/^Division/).selectOption("5");
  await expect(directory.getByText("TT", { exact: true })).toBeVisible();
  await expect(directory.getByText("Canonical team: Test Team")).toBeVisible();
  await expect(directory.getByText(/0 matches|0 points/)).toHaveCount(0);
  const rosterPath = "/api/admin/competition-setup/team-season-entries/12/roster";
  const scope = { league: "gsc", season: "s3", division: "d2" };
  const member = { player_id: 3, friend_code: "0123-4567-8901" };
  const player = {
    ...member,
    canonical_name: "June",
    active: true,
    registered: true,
    appearances: 0,
  };
  await page.route(`**${rosterPath}**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET") {
      expect(Object.fromEntries(url.searchParams)).toEqual(scope);
      return route.fulfill({ json: { players: [] } });
    }
    const body = request.postDataJSON();
    if (url.pathname.endsWith("/preview")) {
      expect(body).toEqual({ ...scope, codes: "012345678901 222222222222 888888888888" });
      return route.fulfill({
        json: {
          rows: [
            { ...member, name: "June", input: "012345678901", status: "add" },
            {
              ...member,
              friend_code: "2222-2222-2222",
              name: "June",
              input: "222222222222",
              status: "duplicate",
            },
            {
              name: null,
              player_id: null,
              friend_code: "8888-8888-8888",
              input: "888888888888",
              status: "unknown",
            },
          ],
        },
      });
    }
    if (body.action === "remove") {
      expect(body).toEqual({ ...scope, action: "remove", members: [{ player_id: 3 }] });
      return route.fulfill({ json: { changed: [3], unchanged: [], rejected: [], players: [] } });
    }
    expect(body).toEqual({ ...scope, action: "add", members: [member] });
    return route.fulfill({
      json: { changed: [3], unchanged: [], rejected: [], players: [player] },
    });
  });
  await directory.getByRole("button", { name: "Manage roster" }).click();
  const roster = directory.getByRole("region", { name: "Team roster" });
  await roster
    .getByLabel("Bulk register by friend code")
    .fill("012345678901 222222222222 888888888888");
  await roster.getByRole("button", { name: "Preview codes" }).click();
  await expect(roster.getByText("Duplicate player")).toBeVisible();
  await expect(roster.getByRole("button", { name: "Register new player" })).toBeVisible();
  await roster.getByRole("button", { name: "Add selected (1)" }).click();
  await expect(roster.getByText(/Awaiting debut/)).toBeVisible();
  await expect(roster.getByRole("status")).toContainText("1 added");
  page.once("dialog", (dialog) => dialog.accept());
  await roster.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(roster.getByRole("status")).toContainText("1 removed");
  await expect(roster.getByText(/Awaiting debut/)).toHaveCount(0);
  await directory.getByLabel(/^Division/).selectOption("4");
  await expect(roster).toHaveCount(0);
});

test("competition setup suggests the next season for the selected league", async ({ page }) => {
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        authenticated: true,
        admin: { admin_user_id: 1, email: "admin@example.com", role: "admin" },
      }),
    })
  );
  await page.route("**/api/admin/competition-setup?*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        league: "ctc",
        seasons: [
          {
            id: 3,
            league: "ctc",
            code: "s3",
            number: 3,
            name: "CTC Season 3",
            status: "active",
            starts_on: null,
            ends_on: null,
            divisions: [],
          },
        ],
        teams: [],
        entries: [],
      }),
    })
  );

  await page.goto("/admin/aliases?league=ctc");
  const seasonForm = page
    .getByRole("heading", { name: "Create a season" })
    .locator("xpath=ancestor::form[1]");
  await expect(seasonForm.getByLabel(/^Season code/)).toHaveAttribute("placeholder", "s4");
  await expect(seasonForm.getByLabel(/^Display name/)).toHaveAttribute(
    "placeholder",
    "CTC Season 4"
  );
});

test("review queue uses the match label instead of the uploaded filename", async ({ page }) => {
  const submission = {
    submission_id: "submission-1",
    status: "pending",
    original_filename: "uploaded-table.json",
    match_label: "M7 Alpha vs Beta",
    submitted_at: "2026-08-30T12:00:00Z",
    warnings: [],
    claimed_by_admin_user_id: null,
    decision_note: null,
    accepted_match_id: null,
  };
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        authenticated: true,
        admin: { admin_user_id: 1, email: "admin@example.com", role: "admin" },
      }),
    })
  );
  await page.route("**/api/admin/review-submissions/submission-1", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ...submission,
        match: { league: "gsc", match_label: submission.match_label },
      }),
    })
  );
  await page.route("**/api/admin/review-submissions", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([submission]),
    })
  );

  await page.goto("/admin/review-queue?league=gsc");
  await expect(page.getByText("uploaded-table.json")).toHaveCount(0);
  await page.getByRole("button", { name: /M7 Alpha vs Beta/ }).click();
  await expect(page.getByRole("heading", { name: "M7 Alpha vs Beta" })).toBeVisible();
  await expect(page.getByText("uploaded-table.json")).toHaveCount(0);
});

test("json editor creates a metadata-only free win", async ({ page }) => {
  await page.route("**/api/team-scopes", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        {
          league: "gsc",
          season: "s15",
          division: "d1",
          team_id: 11,
          canonical_name: "Eleven Stars",
          canonical_tag: "XI",
          display_name: "Eleven Stars",
          clan_tag: "XI",
          team_season_entry_id: 111,
          competition_status: "active",
          competition_status_note: null,
        },
        {
          league: "gsc",
          season: "s15",
          division: "d1",
          team_id: 12,
          canonical_name: "Yellow Star League",
          canonical_tag: "YSL",
          display_name: "Yellow Star League",
          clan_tag: "YSL",
          team_season_entry_id: 112,
          competition_status: "active",
          competition_status_note: null,
        },
        {
          league: "gsc",
          season: "s15",
          division: "d1",
          team_id: 13,
          canonical_name: "Nova Racing",
          canonical_tag: "NR",
          display_name: "Nova Racing",
          clan_tag: "NR",
          team_season_entry_id: 113,
          competition_status: "active",
          competition_status_note: null,
        },
      ]),
    })
  );
  await page.goto("/json-editor?league=gsc");
  const match = {
    league: "gsc",
    season: "s15",
    division: "d1",
    match_type: "regular",
    result_type: "free_win",
    free_win_winner: "XI",
    match_number: 99,
    races_played: 0,
    tracks: [],
    teams: {
      XI: {
        table_tag_str: "XI #ffffff",
        table_penalty_str: "Penalty -10",
        hex_color: "#ffffff",
        penalties: 10,
        players: {},
      },
      YSL: { table_tag_str: "YSL #eeee00", hex_color: "#eeee00", players: {} },
    },
  };
  await page.locator('input[type="file"]').setInputFiles({
    name: "free-win.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(match)),
  });
  await expect(page.getByLabel("Result entry")).toHaveValue("free_win");
  await expect(page.getByRole("heading", { name: "Race Entry" })).toHaveCount(0);
  await expect(page.getByLabel("Penalty", { exact: true })).toHaveCount(0);
  const xiTeam = page.locator('[data-team-key="XI"]');
  const xiTeamIdentity = xiTeam.locator('input[list="team-scope-options"]');
  await xiTeamIdentity.fill("Eleven Stars");
  await expect(xiTeamIdentity).toHaveValue("XI");
  const yslTeam = page.locator('[data-team-key="YSL"]');
  await yslTeam.getByRole("button", { name: "Season team pool" }).click();
  await yslTeam
    .locator('[data-team-scope-id="113"]')
    .getByRole("button", { name: "Use team" })
    .click();
  await expect(yslTeam.locator('input[list="team-scope-options"]')).toHaveValue("NR");
  await xiTeam.getByRole("button", { name: "Season team pool" }).click();
  await expect(
    xiTeam.locator('[data-team-scope-id="113"]').getByRole("button", { name: "In match" })
  ).toBeDisabled();
  await page.getByText("Generated JSON Preview").click();
  const compiled = JSON.parse((await page.locator("details pre").textContent()) ?? "{}");
  expect(compiled.races_played).toBe(0);
  expect(compiled.tracks).toEqual([]);
  expect(compiled.teams.XI.total_score).toBe(150);
  expect(compiled.teams.XI.penalties).toBe(0);
  expect(compiled.teams.XI.table_penalty_str).toBeUndefined();
  expect(compiled.teams.NR.total_score).toBe(0);
  expect(compiled.teams.XI.players).toEqual({});
});

test("json editor validates and loads pasted raw JSON", async ({ page }) => {
  await page.goto("/json-editor?league=ctc");

  await page.getByRole("button", { name: "Paste JSON", exact: true }).click();
  const pastedJson = page.getByLabel("Raw match JSON");
  await pastedJson.fill("[]");
  await page.getByRole("button", { name: "Load pasted JSON" }).click();
  await expect(
    page.getByText("Match JSON must be a single JSON object.", { exact: true })
  ).toBeVisible();
  await expect(page.getByText("New match JSON", { exact: true })).toBeVisible();

  await pastedJson.fill(
    JSON.stringify({
      league: "ctc",
      season: "s3",
      division: "",
      match_type: "regular",
      result_type: "played",
      races_played: 2,
      tracks: ["Luigi Circuit", "Moo Moo Meadows"],
      teams: {},
    })
  );
  await page.getByRole("button", { name: "Load pasted JSON" }).click();

  await expect(page.getByText("Pasted JSON", { exact: true })).toBeVisible();
  await expect(page.getByText("Division is missing.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Review & Upload" }).first()).toBeDisabled();
});

test("json editor imports a Wiimmfi roster and adds a substitute from Table Bot VR", async ({
  page,
}) => {
  await page.goto("/json-editor?league=ctc");
  const extractRoster = page.getByRole("button", { name: "Extract roster", exact: true });
  const rosterText = page.getByRole("textbox", { name: "Roster text" });
  const readRoster = page.getByRole("button", { name: "Read roster" });
  const names = [
    "LeMSun",
    "[ωZ]Kιng MS",
    "MSdraggy",
    "[ωZ]→Knee»",
    "MS Jαggγ",
    "ωZ Calvin",
    "MS Malware",
    "[ωZ]TK",
    "MS colin",
    "[ωZ]Nathan",
  ];
  const rows = names.map(
    (name, index) =>
      `| [0001-0000-00${index}0](https://wiimmfi.de/stats/mkw/list/p600000001) | ${index + 1}. guest | — | ${name} |`
  );
  await extractRoster.click();
  await rosterText.fill(
    [
      "| friend code | role | versus<br>points | Mii name |",
      "| --- | --- | --- | --- |",
      ...rows,
    ].join("\n")
  );
  await readRoster.click();
  const firstTag = page.getByRole("textbox", { name: "TeamA tag" });
  const secondTag = page.getByRole("textbox", { name: "TeamB tag" });
  await expect(firstTag).toHaveValue("TeamA");
  await expect(secondTag).toHaveValue("TeamB");
  await expect(page.getByRole("button", { name: "Add 0 players" })).toBeDisabled();
  await firstTag.fill("ms");
  await expect(page.getByRole("combobox", { name: /Team for LeMSun/ })).toHaveValue("");
  await expect(page.getByRole("combobox", { name: /Team for MSdraggy/ })).toHaveValue("");
  await expect(page.getByRole("button", { name: "Add 0 players" })).toBeDisabled();
  await firstTag.fill("M");
  await secondTag.fill("MS");
  const prefixMatch = page.getByRole("listitem").filter({ hasText: "LeMSun" });
  await expect(prefixMatch.getByRole("combobox")).toHaveValue("TeamB");
  await expect(
    prefixMatch.getByText("Multiple tags in this Mii name. Review the assignment.")
  ).toBeVisible();
  await firstTag.fill("MS");
  await secondTag.fill("ms");
  await expect(page.getByText("Enter a different tag for each team.")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Add \d+ players?$/ })).toBeDisabled();
  await secondTag.fill("ω");
  await expect(page.getByRole("combobox", { name: /Team for \[ωZ\]Kιng MS/ })).toHaveValue("TeamB");
  await secondTag.fill("ωZ");
  await expect(page.getByRole("combobox", { name: /Team for LeMSun/ })).toHaveValue("TeamA");
  await expect(page.getByRole("combobox", { name: /Team for \[ωZ\]Kιng MS/ })).toHaveValue("TeamB");
  await expect(
    page.getByText("Multiple tags in this Mii name. Review the assignment.")
  ).toBeVisible();
  await expect(page.getByRole("combobox", { name: /Team for MSdraggy/ })).toHaveValue("TeamA");
  await expect(page.getByRole("combobox", { name: /Team for ωZ Calvin/ })).toHaveValue("TeamB");
  await page.getByRole("button", { name: "Add 10 players", exact: true }).click();
  await expect(rosterText).toHaveCount(0);
  const firstTeam = page.locator('[data-team-key="TeamA"]');
  const secondTeam = page.locator('[data-team-key="TeamB"]');
  await expect(firstTeam.getByLabel("Team name or tag")).toHaveValue("MS");
  await expect(secondTeam.getByLabel("Team name or tag")).toHaveValue("ωZ");
  await expect(secondTeam.locator("[data-player-key]")).toHaveCount(5);

  await extractRoster.click();
  await rosterText.fill(
    [
      "- Room GY80: No Race Started Yet -",
      "#.    Lounge Name       Mii Name    FC",
      "----  ----------------  ----------  --------------",
      "1.    An existing name  LeMSun      0001-0000-0000",
      "2.    cheese stick      5 not V     0001-0000-0011",
    ].join("\n")
  );
  await readRoster.click();
  await expect(page.getByText("Already in this match (1)", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add 0 players" })).toBeDisabled();
  await page.getByRole("combobox", { name: /Team for 5 not V/ }).selectOption("TeamB");
  await page.getByRole("button", { name: "Add 1 player", exact: true }).click();

  const substitute = secondTeam.locator('[data-player-key="TeamB::0001-0000-0011"]');
  await expect(substitute.getByLabel(/^mii name$/i)).toHaveValue("5 not V");
  await expect(substitute.getByLabel(/^lounge name$/i)).toHaveValue("cheese stick");
  const existing = firstTeam.locator('[data-player-key="TeamA::0001-0000-0000"]');
  await expect(existing.getByLabel(/^lounge name$/i)).toHaveValue("");
});

test("json editor adds season roster suggestions after metadata is set", async ({ page }) => {
  const scope = { league: "ctc", season: "s3", division: "d1" };
  const seasonTeams = ["MS", "[ωZ]"].map((tag, index) => ({
    ...scope,
    team_id: 800 + index,
    team_season_entry_id: 900 + index,
    clan_tag: tag,
    canonical_tag: tag,
    display_name: tag,
    canonical_name: tag,
    competition_status: "active",
    competition_status_note: null,
  }));
  const names = ["Nox", "MS Mika", "Rune", "[ωZ]Ari", "MS Visitor", "[ωZ]Tag Only", "Unsure"];
  const codes = names.map((_, index) => `0002-0000-000${index}`);
  await page.route("**/api/match-scopes", (route) => route.fulfill({ json: [scope] }));
  await page.route("**/api/team-scopes", (route) => route.fulfill({ json: seasonTeams }));
  await page.route("**/api/player-identities/batch?*", (route) =>
    route.fulfill({
      json: Object.fromEntries(
        codes.map((code, index) => [
          code,
          {
            reason: "friend_code",
            results:
              index === 5 ? [] : [{ player_id: 810 + index, friend_codes: [code], aliases: [] }],
          },
        ])
      ),
    })
  );
  const membershipGate = Promise.withResolvers<void>();
  await page.route("**/api/player-team-memberships?*", async (route) => {
    await membershipGate.promise;
    await route.fulfill({
      json: [0, 0, 1, 1, 1, null, null].flatMap((teamIndex, index) =>
        teamIndex === null && index === 5
          ? []
          : [
              {
                player_id: 810 + index,
                teams: teamIndex === null ? seasonTeams : [seasonTeams[teamIndex]],
              },
            ]
      ),
    });
  });
  await page.goto("/json-editor?league=ctc");
  await page.getByRole("button", { name: "Extract roster", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Roster text" })
    .fill(
      [
        "friend code\trole\tMii name",
        ...names.map((name, index) => `${codes[index]}\t${index + 1}. guest\t${name}`),
      ].join("\n")
    );
  await page.getByRole("button", { name: "Read roster" }).click();
  const playerTeam = (name: string) => page.getByRole("combobox", { name: `Team for ${name}` });
  await expect(playerTeam("Nox")).toHaveValue("");

  await page.getByRole("combobox", { name: /^season required/i }).fill("s3");
  await page.getByRole("combobox", { name: /^division required/i }).fill("d1");
  await expect(page.getByText("Checking season rosters…")).toBeVisible();
  await expect(playerTeam("Nox")).toBeEnabled();
  await expect(playerTeam("[ωZ]Tag Only")).toHaveValue("TeamB");
  await playerTeam("Rune").selectOption("TeamA");
  membershipGate.resolve();
  await expect(playerTeam("Nox")).toHaveValue("TeamA");
  await expect(playerTeam("Rune")).toHaveValue("TeamA");
  await expect(playerTeam("[ωZ]Tag Only")).toHaveValue("TeamB");
  await expect(playerTeam("MS Visitor")).toHaveValue("");
  await expect(playerTeam("Unsure")).toHaveValue("");
  await expect(page.getByText("Season roster · [ωZ]", { exact: true })).toBeVisible();
  await expect(page.getByText("Season roster · MS, [ωZ]", { exact: true })).toBeVisible();
  await playerTeam("MS Visitor").selectOption("TeamA");
  await page.getByRole("button", { name: "Add 6 players", exact: true }).click();

  await expect(page.locator('[data-team-key="TeamA"]').getByLabel("Team name or tag")).toHaveValue(
    "MS"
  );
  await expect(page.locator('[data-team-key="TeamB"]').getByLabel("Team name or tag")).toHaveValue(
    "[ωZ]"
  );
  await expect(page.locator('[data-player-key="TeamA::0002-0000-0004"]')).toBeVisible();
  await expect(page.locator('[data-player-key="TeamA::0002-0000-0002"]')).toBeVisible();
});

test("json editor updates a loaded match label when its match number changes", async ({ page }) => {
  await page.goto("/json-editor?league=ctc");
  await page.getByRole("button", { name: "Paste JSON", exact: true }).click();
  await page.getByLabel("Raw match JSON").fill(
    JSON.stringify({
      league: "ctc",
      season: "s3",
      division: "d1",
      week: 4,
      match_label: "[M4] A vs B",
      teams: {},
    })
  );
  await page.getByRole("button", { name: "Load pasted JSON" }).click();

  const label = page.getByLabel("Match label, locked");
  const number = page.getByRole("spinbutton", { name: /^match number/i });
  await expect(label).toHaveValue("[M4] A vs B");
  await number.fill("7");
  await expect(label).toHaveValue("M7 A vs B");
  await number.fill("4");
  await expect(label).toHaveValue("[M4] A vs B");
});

test("moving a race keeps navigation and exported results in race order", async ({ page }) => {
  await page.goto("/json-editor?league=ctc");
  await page.getByRole("button", { name: "Paste JSON", exact: true }).click();
  const tracks = Array.from({ length: 7 }, (_, index) => `Track ${index + 1}`);
  const friendCode = "1111-2222-3333";
  await page.getByLabel("Raw match JSON").fill(
    JSON.stringify({
      league: "ctc",
      season: "s3",
      division: "d1",
      match_number: 4,
      races_played: 7,
      tracks,
      teams: {
        A: {
          players: {
            [friendCode]: {
              mii_name: "Player A",
              race_positions: [1, 2, null, null, null, null, null],
              race_scores: [15, 12, null, null, null, null, null],
            },
          },
          missing_player_results: [{ race_number: 1, score: 3, reason: "short_roster" }],
        },
        B: { players: {} },
      },
    })
  );
  await page.getByRole("button", { name: "Load pasted JSON" }).click();

  const raceNumber = page.getByRole("spinbutton", { name: "Race number", exact: true });
  await raceNumber.fill("7");
  await raceNumber.press("Enter");
  await expect(page.getByLabel("Race 7 track")).toHaveValue("Track 1");
  const navigation = page.getByRole("button", { name: "Previous", exact: true }).locator("..");
  const raceSelect = navigation.getByRole("combobox");
  await expect(raceSelect.getByRole("option")).toHaveText(
    tracks.map((_, index) => `Race ${index + 1}`)
  );
  await expect(raceSelect.locator("option:checked")).toHaveText("Race 7");
  await navigation.getByRole("button", { name: "Previous", exact: true }).click();
  await expect(page.getByLabel("Race 6 track")).toHaveValue("Track 7");
  await navigation.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByLabel("Race 7 track")).toHaveValue("Track 1");

  await page.getByRole("button", { name: "All Races", exact: true }).click();
  await expect(page.getByLabel("Race 1 track")).toHaveValue("Track 2");
  await page.getByText("Generated JSON Preview", { exact: true }).click();
  const exported = JSON.parse((await page.locator("details pre").textContent()) ?? "{}");
  expect(exported.tracks).toEqual([...tracks.slice(1), tracks[0]]);
  expect(exported.teams.A.players[friendCode].race_positions).toEqual([
    2,
    null,
    null,
    null,
    null,
    null,
    1,
  ]);
  expect(exported.teams.A.players[friendCode].race_scores).toEqual([
    12,
    null,
    null,
    null,
    null,
    null,
    15,
  ]);
  expect(exported.teams.A.missing_player_results).toEqual([
    { race_number: 7, score: 3, reason: "short_roster" },
  ]);

  await page.getByRole("button", { name: "One Race", exact: true }).click();
  await raceNumber.fill("1");
  await raceNumber.press("Tab");
  await expect(page.getByLabel("Race 1 track")).toHaveValue("Track 1");
  await expect(raceSelect.locator("option:checked")).toHaveText("Race 1");
});

test("GSC receives the correct favicon before React boots", async ({ page }) => {
  await page.route("**/src/index.tsx", (route) => route.abort());
  await page.goto("/?league=gsc");

  const favicon = page.locator("#league-favicon");
  await expect(favicon).toHaveAttribute("data-league", "gsc");
  await expect(favicon).toHaveAttribute("type", "image/png");
  await expect(favicon).toHaveAttribute("href", /\/media\/leagues\/gsc\/branding\/favicon\.png$/);
});

test("a new visit defaults to GSC", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.clear());
  await page.goto("/");

  await expect(page).toHaveURL(/\?league=gsc$/);
  const selector = page.getByRole("group", { name: "Select league" });
  await expect(selector.locator("button").first()).toHaveAttribute("aria-label", "GSC");
  await expect(page.getByRole("button", { name: "GSC", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
});

test("league switch replaces the browser-tab icon", async ({ page }) => {
  await page.goto("/?league=ctc");
  const ctcSelector = page.getByRole("button", { name: "CTC", exact: true });
  const gscSelector = page.getByRole("button", { name: "GSC", exact: true });
  await expect(
    page.getByRole("group", { name: "Select league" }).locator("button").first()
  ).toHaveAttribute("aria-label", "GSC");
  await expect(ctcSelector.getByRole("img")).toHaveAttribute(
    "src",
    "/media/leagues/ctc/branding/logo.webp"
  );
  await expect(gscSelector.getByRole("img")).toHaveAttribute(
    "src",
    "/media/leagues/gsc/branding/logo.webp"
  );
  await expect(ctcSelector).toHaveClass(/opacity-100/);
  await expect(gscSelector).toHaveClass(/opacity-35/);

  const ctcFavicon = page.locator("#league-favicon");
  await expect(ctcFavicon).toHaveAttribute("data-league", "ctc");
  await expect(ctcFavicon).toHaveAttribute("href", /\/media\/leagues\/ctc\/branding\/logo\.webp$/);

  await gscSelector.click();
  await expect(ctcSelector).toHaveClass(/opacity-35/);
  await expect(gscSelector).toHaveClass(/opacity-100/);
  const gscFavicon = page.locator("#league-favicon");
  await expect(gscFavicon).toHaveAttribute("data-league", "gsc");
  await expect(gscFavicon).toHaveAttribute(
    "href",
    /\/media\/leagues\/gsc\/branding\/favicon\.png$/
  );
  await expect(gscFavicon).toHaveAttribute("type", "image/png");

  await ctcSelector.click();
  await expect(page.locator("#league-favicon")).toHaveAttribute("data-league", "ctc");
});

test("inner-page league switch is placed beside the active league logo", async ({ page }) => {
  await page.goto("/matches?league=ctc&season=s3&division=d1");

  const switcher = page.getByRole("group", { name: "League", exact: true });
  await expect(switcher).toBeVisible();
  await expect(switcher).not.toHaveClass(/fixed/);
  await expect(switcher.locator("..").getByRole("link", { name: "CTC home" })).toBeVisible();
});

test("administrator access has a league-themed Back link", async ({ page }) => {
  await page.goto("/admin/access?league=gsc");

  const backLink = page.getByRole("link", { name: "Back", exact: true });
  await expect(backLink).toBeVisible();
  await expect(backLink).toHaveAttribute("href", "/?league=gsc");
  await expect(backLink).toHaveClass(/league-accent-text/);
  await expect(backLink).toHaveCSS("color", "rgb(251, 191, 36)");
});

for (const route of routes) {
  test(`${route} loads`, async ({ page }) => {
    const response = await page.goto(route);
    expect(response?.ok(), `${route} should return a successful document`).toBeTruthy();
    await expect(page.locator("body")).toBeVisible();
    await expect(page.locator("#root")).not.toBeEmpty();
  });
}

test("team track minimum-races control stays interactive while results refresh", async ({
  page,
}) => {
  let markRefreshStarted: () => void = () => {};
  const refreshStarted = new Promise<void>((resolve) => {
    markRefreshStarted = resolve;
  });

  const catalog = await page.request.get("/api/team-scopes");
  const team = (await catalog.json()).find((entry: { league: string }) => entry.league === "ctc");
  expect(team).toBeTruthy();
  await page.route(`**/api/teams/${team.team_id}/overview**`, async (route) => {
    const minimumRaces = new URL(route.request().url()).searchParams.get("min_races");
    if (minimumRaces === "3") {
      markRefreshStarted();
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    await route.continue();
  });

  await page.goto(`/teams/${team.team_id}?league=ctc&tab=tracks`);
  const minimumRaces = page.getByLabel("Minimum races");
  await expect(minimumRaces).toHaveValue("2");

  await minimumRaces.press("ArrowUp");
  await refreshStarted;

  await expect(minimumRaces).toHaveValue("3");
  await expect(minimumRaces).toBeEnabled();
});

test("authorized JSON editor users can upload directly or submit to the review queue", async ({
  page,
}) => {
  let reviewSubmissionPath = "";
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        authenticated: true,
        admin: { admin_user_id: 1, email: "owner@example.com", role: "owner" },
      }),
    })
  );
  await page.route(/\/api\/(?:admin\/)?review-submissions$/, (route) => {
    reviewSubmissionPath = new URL(route.request().url()).pathname;
    return route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({
        receipt: "admin-queued-receipt",
        status: "pending",
        submitted_at: "2026-08-09T12:00:00Z",
        updated_at: "2026-08-09T12:00:00Z",
        expires_at: "2026-09-08T12:00:00Z",
      }),
    });
  });
  await page.goto("/json-editor?league=ctc");
  await expect(page.getByRole("heading", { name: "Team Competition Status" })).toHaveCount(0);
  await page
    .locator('input[type="file"]')
    .setInputFiles("../backend/JSON/ctc/s3/d2/W11 [M11] sts 366 - 356 CS.json");
  // The imported archive already contains M11. Preview a new match for this pair.
  await page.getByRole("spinbutton", { name: "Match number" }).fill("99");

  await page.getByRole("button", { name: "Review & Upload", exact: true }).first().click();

  await expect(page.getByRole("button", { name: "Submit to review queue" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Confirm upload" })).toBeEnabled();
  await expect(
    page.getByText(
      "Upload this match now, or submit it to the review queue without changing analytics."
    )
  ).toBeVisible();

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Submit to review queue" }).click();
  await expect(page.getByText("Submitted for administrator review.")).toBeVisible();
  expect(reviewSubmissionPath).toBe("/api/admin/review-submissions");
});

test("match history loads regular-season data directly after all matches", async ({ page }) => {
  await page.goto("/matches?league=ctc&season=s3&division=d1&match_set=all");

  const matchSelection = page.getByLabel("Match", { exact: true });
  await expect(matchSelection).toBeEnabled();
  const firstRegularMatch = matchSelection
    .locator("option")
    .filter({ hasText: /^M\d+ - / })
    .first();
  const firstRegularMatchId = await firstRegularMatch.getAttribute("value");
  expect(firstRegularMatchId).not.toBeNull();
  await matchSelection.selectOption(firstRegularMatchId ?? "");
  await expect(page.getByText(/S3 \/ D1 \/ Match \d+/)).toBeVisible();

  await page.getByRole("button", { name: "Regular season", exact: true }).click();

  await expect(page).not.toHaveURL(/match_set=/);
  await expect(matchSelection).toBeEnabled();
  await expect(matchSelection.locator("option:checked")).toHaveText(/^M\d+ - /);
  await expect(page.getByText(/S3 \/ D1 \/ Match \d+/)).toBeVisible();
});

test("json editor changes a misplaced player's team and deletes the accidental team", async ({
  page,
}) => {
  await page.goto("/json-editor");
  const match = {
    title_str: "#title 2 races\n",
    format: "5v5",
    races_played: 2,
    league: "ctc",
    season: "s3",
    division: "d2",
    match_number: 1,
    match_label: "Team deletion test",
    rxx: ["r12345678"],
    tracks: ["Luigi Circuit", "Moo Moo Meadows"],
    teams: Object.fromEntries(
      ["Alpha", "Beta", "Extra"].map((tag, index) => [
        tag,
        {
          table_tag_str: `${tag} #${["4F8CFF", "F45D8C", "22C55E"][index]}`,
          hex_color: `#${["4F8CFF", "F45D8C", "22C55E"][index]}`,
          penalties: 0,
          players: {
            [`0000-0000-000${index}`]: {
              lounge_name: `${tag} player`,
              table_name: `${tag} player`,
              mii_name: `${tag} Mii`,
              tag,
              race_positions: index === 2 ? [3, null] : [index + 1, index + 1],
              race_scores: index === 2 ? [10, 3] : [15 - index * 3, 15 - index * 3],
              race_roles: index === 2 ? ["runner", "bagger"] : ["runner", "runner"],
            },
          },
        },
      ])
    ),
  };

  await page.locator('input[type="file"]').setInputFiles({
    name: "three-team-match.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(match)),
  });

  const teamsSection = page.locator("section").filter({ hasText: "Teams And Players" });
  await expect(teamsSection.locator("article")).toHaveCount(3);
  await expect(
    page.getByText("5v5 matches cannot have more than 2 teams (found 3).")
  ).toBeVisible();
  await expect(
    page.getByText("This match contains 2 races instead of the usual 12.")
  ).toBeVisible();

  const alphaTeam = page.locator('[data-team-key="Alpha"]');
  const extraTeam = page.locator('[data-team-key="Extra"]');
  const extraPlayer = page.locator('[data-player-key="Extra::0000-0000-0002"]');

  await extraPlayer.getByText("Change Team", { exact: true }).click();
  await extraPlayer.getByRole("button", { name: "Alpha", exact: true }).click();
  await expect(alphaTeam).toContainText("Extra player");
  await expect(extraTeam).not.toContainText("Extra player");

  await page.getByText("Generated JSON Preview").click();
  const generatedJson = page.locator("details pre");
  const movedMatch = JSON.parse((await generatedJson.textContent()) ?? "{}");
  expect(movedMatch.teams.Alpha.players["0000-0000-0002"].race_positions).toEqual([3, null]);
  expect(movedMatch.teams.Alpha.players["0000-0000-0002"].race_scores).toEqual([10, 3]);
  expect(movedMatch.teams.Alpha.players["0000-0000-0002"].race_roles).toEqual(["runner", "bagger"]);

  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toContain("Delete team Extra?");
    expect(dialog.message()).toContain("0 players");
    await dialog.accept();
  });
  await page.getByTitle("Delete team Extra").click();
  await expect(teamsSection.locator("article")).toHaveCount(2);
  await expect(
    page.getByText("5v5 matches cannot have more than 2 teams (found 3).")
  ).not.toBeVisible();

  await expect(generatedJson).toContainText('"Alpha"');
  await expect(generatedJson).toContainText('"Beta"');
  await expect(generatedJson).not.toContainText('"Extra"');
});

test("json editor flags missing required metadata before review", async ({ page }) => {
  await page.goto("/json-editor?league=ctc");
  const match = {
    title_str: "#title 2 races\n",
    format: "5v5",
    races_played: 2,
    league: "",
    season: "",
    division: "",
    match_label: "",
    rxx: ["r12345678"],
    tracks: ["Luigi Circuit", "Moo Moo Meadows"],
    teams: {},
  };

  await page.locator('input[type="file"]').setInputFiles({
    name: "missing-metadata.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(match)),
  });

  await expect(page.getByText("Season is missing.")).toBeVisible();
  await expect(page.getByText("Division is missing.")).toBeVisible();
  await expect(
    page.getByText("Match number is required and must be a positive whole number.", { exact: true })
  ).toBeVisible();
  await expect(
    page.getByText("This match contains 2 races instead of the usual 12.")
  ).toBeVisible();
  await expect(page.locator('[data-required-marker="true"]')).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Review & Upload" }).first()).toBeDisabled();

  const metadata = page.locator("section").filter({ hasText: "Additional Metadata" });
  await metadata.getByRole("combobox", { name: /^season required/i }).fill("s3");
  await metadata.getByRole("combobox", { name: /^division required/i }).fill("d2");
  await metadata.getByRole("spinbutton", { name: /^match number required/i }).fill("1");

  await expect(metadata.getByLabel("Match label")).toHaveValue("M1");
  await expect(page.locator('[data-required-marker="true"]')).toHaveCount(0);
  await expect(
    page.getByText("This match contains 2 races instead of the usual 12.")
  ).toBeVisible();
});

test("json editor ignores positionless substitution artifacts when every racer finished", async ({
  page,
}) => {
  await page.goto("/json-editor?league=ctc");

  const scoreByPosition = [15, 12, 10, 8, 6, 4, 3, 2, 1, 0];
  const player = (name: string, positions: Array<number | null>, scores: number[]) => ({
    table_str: name,
    mii_name: name,
    lounge_name: name,
    table_name: name,
    tag: name.startsWith("Beta") ? "Beta" : "Alpha",
    total_score: scores.reduce((total, score) => total + score, 0),
    had_penalties: false,
    penalties: 0,
    subbed_out: positions[0] !== null && positions[1] === null,
    race_scores: scores,
    race_positions: positions,
  });
  const alphaPlayers = {
    "0000-0000-0001": player("Outgoing", [1, null], [15, 3]),
    "0000-0000-0002": {
      ...player("Incoming", [null, 1], [15, 15]),
      table_name: "Outgoing(1)/Incoming(1)",
    },
    ...Object.fromEntries(
      [2, 3, 4, 5].map((position) => [
        `0000-0000-${String(position + 1).padStart(4, "0")}`,
        player(
          `Alpha ${position}`,
          [position, position],
          [scoreByPosition[position - 1], scoreByPosition[position - 1]]
        ),
      ])
    ),
  };
  const betaPlayers = Object.fromEntries(
    [6, 7, 8, 9, 10].map((position) => [
      `0000-0000-${String(position + 1).padStart(4, "0")}`,
      player(
        `Beta ${position}`,
        [position, position],
        [scoreByPosition[position - 1], scoreByPosition[position - 1]]
      ),
    ])
  );
  const match = {
    title_str: "#title 2 races\n",
    format: "5v5",
    races_played: 2,
    league: "ctc",
    season: "s3",
    division: "d2",
    match_number: 1,
    match_label: "Substitution artifact test",
    rxx: ["r12345678"],
    tracks: ["Substitution Test 1", "Substitution Test 2"],
    teams: {
      Alpha: {
        table_tag_str: "Alpha #4F8CFF",
        hex_color: "#4F8CFF",
        penalties: 0,
        players: alphaPlayers,
      },
      Beta: {
        table_tag_str: "Beta #F45D8C",
        hex_color: "#F45D8C",
        penalties: 0,
        players: betaPlayers,
      },
    },
  };

  await page.locator('input[type="file"]').setInputFiles({
    name: "substitution-artifacts.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(match)),
  });

  await expect(page.getByText(/gives Incoming .* disconnection points/)).not.toBeVisible();
  await expect(page.getByText(/gives Outgoing .* disconnection points/)).not.toBeVisible();

  await page.getByText("Generated JSON Preview").click();
  const generated = JSON.parse((await page.locator("details pre").textContent()) ?? "{}");
  expect(generated.teams.Alpha.players["0000-0000-0001"].race_scores).toEqual([15, null]);
  expect(generated.teams.Alpha.players["0000-0000-0002"].race_scores).toEqual([null, 15]);
});

test("json editor detects every positionless DC award in reduced rooms", async ({ page }) => {
  await page.goto("/json-editor?league=ctc");

  const scoresByRoomSize = {
    8: [15, 11, 8, 6, 4, 2, 1, 0],
    9: [15, 11, 8, 6, 4, 3, 2, 1, 0],
  };
  const players = Object.fromEntries(
    Array.from({ length: 10 }, (_, index) => {
      const position = index + 1;
      const positions = [position <= 9 ? position : null, position <= 8 ? position : null];
      const scores = [
        position <= 9 ? scoresByRoomSize[9][index] : 3,
        position <= 8 ? scoresByRoomSize[8][index] : 3,
      ];
      return [
        `0000-0000-${String(position).padStart(4, "0")}`,
        {
          table_str: `Player ${position}`,
          mii_name: `Player ${position}`,
          lounge_name: `Player ${position}`,
          table_name: `Player ${position}`,
          tag: position <= 5 ? "Alpha" : "Beta",
          total_score: scores.reduce((total, score) => total + score, 0),
          had_penalties: false,
          penalties: 0,
          subbed_out: positions[1] === null,
          race_scores: scores,
          race_positions: positions,
        },
      ];
    })
  );
  const match = {
    title_str: "#title 2 races\n",
    format: "5v5",
    races_played: 2,
    league: "ctc",
    season: "s3",
    division: "d2",
    match_number: 1,
    match_label: "Reduced-room DC test",
    rxx: ["r12345678"],
    tracks: ["Reduced Room 1", "Reduced Room 2"],
    teams: {
      Alpha: {
        table_tag_str: "Alpha #4F8CFF",
        hex_color: "#4F8CFF",
        penalties: 0,
        players: Object.fromEntries(Object.entries(players).slice(0, 5)),
      },
      Beta: {
        table_tag_str: "Beta #F45D8C",
        hex_color: "#F45D8C",
        penalties: 0,
        players: Object.fromEntries(Object.entries(players).slice(5)),
      },
    },
  };

  await page.locator('input[type="file"]').setInputFiles({
    name: "reduced-room-disconnections.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(match)),
  });

  await expect(page.getByText("9 / 9 placed; 1 DC award")).toBeVisible();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText("8 / 8 placed; 2 DC award")).toBeVisible();

  await page.getByText("Generated JSON Preview").click();
  const generated = JSON.parse((await page.locator("details pre").textContent()) ?? "{}");
  expect(generated.teams.Beta.players["0000-0000-0009"].race_scores).toEqual([0, 3]);
  expect(generated.teams.Beta.players["0000-0000-0010"].race_scores).toEqual([3, 3]);
  expect(generated.teams.Beta.players["0000-0000-0009"].race_positions).toEqual([9, null]);
  expect(generated.teams.Beta.players["0000-0000-0010"].race_positions).toEqual([null, null]);
});

test("json editor locks a three-team semifinal to Series 1", async ({ page }) => {
  await page.route("**/api/playoff-series?*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        season: "s-test",
        division: "d-test",
        format: {
          code: "three_team",
          playoff_team_count: 3,
          semifinal_series_count: 1,
          finals_bye_count: 1,
        },
        series: [],
      }),
    })
  );
  await page.goto("/json-editor?league=ctc");

  const match = {
    title_str: "#title 1 races\n",
    format: "5v5",
    races_played: 1,
    league: "ctc",
    season: "s-test",
    division: "d-test",
    match_type: "playoff",
    playoff_format: "three_team",
    playoff_stage: "semifinals",
    playoff_series_number: 2,
    series_match_number: 1,
    best_of: 3,
    match_label: "Three-team semifinal lock test",
    rxx: ["r12345678"],
    tracks: ["Semifinal Test"],
    teams: {
      Alpha: {
        table_tag_str: "Alpha #4F8CFF",
        hex_color: "#4F8CFF",
        penalties: 0,
        players: {
          "0000-0000-0001": {
            lounge_name: "Alpha player",
            table_name: "Alpha player",
            mii_name: "Alpha player",
            tag: "Alpha",
            penalties: 0,
            race_positions: [1],
            race_scores: [15],
          },
        },
      },
      Beta: {
        table_tag_str: "Beta #F45D8C",
        hex_color: "#F45D8C",
        penalties: 0,
        players: {
          "0000-0000-0002": {
            lounge_name: "Beta player",
            table_name: "Beta player",
            mii_name: "Beta player",
            tag: "Beta",
            penalties: 0,
            race_positions: [2],
            race_scores: [12],
          },
        },
      },
    },
  };

  await page.locator('input[type="file"]').setInputFiles({
    name: "three-team-semifinal.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(match)),
  });

  const seriesNumber = page.getByLabel("Series number, locked");
  await expect(seriesNumber).toBeVisible();
  await expect(seriesNumber).toHaveValue("1");
  await expect(page.getByLabel("Playoff format, locked")).toHaveValue("3 teams (one semifinal)");
  await expect(page.locator("#playoff-format")).toHaveCount(0);
  await expect(page.locator("#playoff-series-number")).toHaveCount(0);
  await expect(page.getByText("Each playoff team must have a numeric total score.")).toHaveCount(0);

  const teamsSection = page.locator("section").filter({ hasText: "Teams And Players" });
  const alphaTeam = page.locator('[data-team-key="Alpha"]');
  await alphaTeam.getByLabel("Penalty", { exact: true }).fill("3");
  await expect(
    teamsSection.getByText(
      "Playoff teams Alpha and Beta are tied at 12; a playoff match must have a winner."
    )
  ).toBeVisible();
  await alphaTeam.getByLabel("Penalty", { exact: true }).fill("0");

  await page.getByText("Generated JSON Preview").click();
  const generated = JSON.parse((await page.locator("details pre").textContent()) ?? "{}");
  expect(generated.playoff_series_number).toBe(1);
  expect(generated.teams.Alpha.total_score).toBe(15);
  expect(generated.teams.Beta.total_score).toBe(12);
});

test("json editor supports unaccounted GP scores, collapsible entries, missing player points, and total fallback", async ({
  page,
}) => {
  await page.goto("/json-editor?league=ctc");
  await page
    .getByLabel("Match data coverage", { exact: true })
    .selectOption({ label: "Limited coverage" });
  await expect(page.getByLabel("Point entry", { exact: true })).toHaveValue("gp");
  await expect(page.getByRole("heading", { name: "Race Entry", exact: true })).toHaveCount(0);

  const document = {
    league: "ctc",
    season: "s3",
    division: "d1",
    match_number: 12,
    format: "5v5",
    result_type: "played",
    score_source: "unaccounted",
    entry_mode: "gp",
    races_played: 12,
    tracks: [],
    teams: {
      OriginalA: {
        table_tag_str: "A #4F8CFF",
        penalties: 10,
        players: {
          "1111-2222-3330": {
            lounge_name: "Aggregate Player",
            aggregate_scores: [
              { gp_number: 1, role: "runner", points: 40, races: 4, disconnection_points: 3 },
              { gp_number: 2, role: "runner", points: 30, races: 4, disconnection_points: 0 },
              { gp_number: 3, role: "runner", points: 15, races: 3, disconnection_points: 0 },
              { gp_number: 3, role: "bagger", points: 5, races: 1, disconnection_points: 0 },
            ],
          },
        },
        aggregate_awards: [{ gp_number: 1, points: 6, reason: "short_roster" }],
      },
      B: {
        table_tag_str: "B #F45D8C",
        penalties: 0,
        players: {
          "1111-2222-3331": {
            lounge_name: "Other Player",
            aggregate_scores: [
              { gp_number: 1, role: "bagger", points: 1, races: 4, disconnection_points: 0 },
            ],
          },
        },
      },
    },
  };
  await page.getByRole("button", { name: "Paste JSON", exact: true }).click();
  await page.getByLabel("Raw match JSON").fill(JSON.stringify(document));
  await page.getByRole("button", { name: "Load pasted JSON" }).click();
  await expect(page.getByLabel("1111-2222-3330 GP 1 runner points", { exact: true })).toHaveValue(
    "40"
  );
  const playerEntry = page.getByRole("group", { name: "Aggregate Player points", exact: true });
  const playerHeader = playerEntry.locator(":scope > summary");
  const dcPoints = page.getByLabel("1111-2222-3330 GP 1 runner disconnection_points", {
    exact: true,
  });
  await expect(page.getByLabel("1111-2222-3330 GP 1 runner points", { exact: true })).toBeHidden();
  await expect(playerHeader).toContainText("Total 90");
  await expect(playerHeader).toContainText("Run 85 pts · 11 races");
  await expect(playerHeader).toContainText("Bag 5 pts · 1 race");
  const gpThreeSummary = playerHeader.getByText("GP 3 · 20", { exact: true }).locator("..");
  await expect(gpThreeSummary).toContainText("Run 15");
  await expect(gpThreeSummary).toContainText("Bag 5");
  await playerHeader.press("Enter");
  await expect(page.getByLabel("1111-2222-3330 GP 1 runner points", { exact: true })).toBeVisible();
  await expect(page.getByText("Player penalty", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Penalty", { exact: true }).first()).toHaveValue("10");
  await expect(dcPoints).toBeHidden();
  await expect(playerEntry.getByText("DC points (optional)")).toContainText("3 included");
  const entryBounds = await playerEntry.boundingBox();
  expect(entryBounds?.height).toBeLessThan(380);
  const pointsTable = playerEntry.locator("table").first();
  expect(await pointsTable.evaluate((table) => table.scrollWidth <= table.clientWidth)).toBe(true);
  await page.getByLabel("1111-2222-3330 GP 2 runner points", { exact: true }).fill("35");
  await expect(page.getByText("Final team score: 91", { exact: true })).toBeVisible();
  await playerHeader.press("Enter");
  await expect(page.getByLabel("1111-2222-3330 GP 2 runner points", { exact: true })).toBeHidden();
  await expect(playerHeader).toContainText("Total 95");
  await expect(playerHeader).toContainText("Run 90 pts · 11 races");
  await expect(playerHeader.getByText("GP 2 · 35", { exact: true })).toBeVisible();
  const otherPlayerHeader = page
    .getByRole("group", { name: "Other Player points", exact: true })
    .locator(":scope > summary");
  await otherPlayerHeader.click();
  await expect(page.getByLabel("1111-2222-3331 GP 1 bagger points", { exact: true })).toBeVisible();
  await page.getByLabel("1111-2222-3331 GP 1 bagger points", { exact: true }).fill("2");
  await expect(page.getByLabel("1111-2222-3330 GP 2 runner points", { exact: true })).toBeHidden();
  await playerHeader.press("Space");
  await expect(page.getByLabel("1111-2222-3330 GP 2 runner points", { exact: true })).toHaveValue(
    "35"
  );
  await page.getByText("Generated JSON Preview", { exact: true }).click();
  const generated = page.locator("pre").filter({ hasText: '"score_source": "unaccounted"' });
  const compiled = JSON.parse(await generated.innerText());
  expect(compiled.tracks).toEqual([]);
  expect(compiled.races_played).toBe(12);
  expect(compiled.teams.A.total_score).toBe(91);
  expect(compiled.teams.A.players["1111-2222-3330"].total_score).toBe(95);
  expect(compiled.teams.A.players["1111-2222-3330"].race_scores).toBeUndefined();
  expect(compiled.teams.A.players["1111-2222-3330"].aggregate_scores[0].disconnection_points).toBe(
    3
  );
  const missingPoints = page
    .getByRole("heading", { name: "Missing player points", exact: true })
    .first()
    .locator("..");
  await missingPoints.getByRole("button", { name: "Add missing player points" }).click();
  await missingPoints.getByLabel("Points", { exact: true }).last().fill("2");
  await expect(page.getByText("Final team score: 93", { exact: true })).toBeVisible();
  await missingPoints.getByRole("button", { name: "Remove points" }).last().click();
  await expect(page.getByText("Final team score: 91", { exact: true })).toBeVisible();
  await playerEntry.getByText("DC points (optional)").click();
  await expect(dcPoints).toHaveValue("3");
  await dcPoints.fill("4");
  await expect(page.getByText("Final team score: 91", { exact: true })).toBeVisible();
  await playerHeader.click();
  await expect(dcPoints).toBeHidden();
  await playerHeader.click();
  await expect(dcPoints).toHaveValue("4");
  await dcPoints.fill("");
  await playerEntry.getByText("DC points (optional)").click();
  await expect(dcPoints).toBeHidden();
  const withoutDc = JSON.parse(await generated.innerText());
  expect(withoutDc.teams.A.players["1111-2222-3330"].aggregate_scores).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ gp_number: 1, role: "runner", disconnection_points: 0 }),
    ])
  );
  expect(withoutDc.teams.A.total_score).toBe(91);

  await page.getByRole("button", { name: "Add Player", exact: true }).first().click();
  const newPlayerEntry = page.getByRole("group", { name: "NEW-1 points", exact: true });
  const newPlayerHeader = newPlayerEntry.locator(":scope > summary");
  await expect(page.getByLabel("NEW-1 GP 1 runner points", { exact: true })).toBeHidden();
  await expect(newPlayerHeader).toContainText("Total 0");
  await expect(newPlayerHeader).toContainText("Run 0 pts · 0 races");
  await expect(newPlayerHeader).toContainText("Bag 0 pts · 0 races");
  for (const gp of [1, 2, 3]) {
    await expect(newPlayerHeader.getByText(`GP ${gp} · 0`, { exact: true })).toBeVisible();
  }
  await newPlayerHeader.click();
  await page.getByLabel("NEW-1 GP 1 runner races", { exact: true }).fill("1");
  await page.getByLabel("NEW-1 GP 1 runner points", { exact: true }).fill("10");
  await newPlayerHeader.click();
  await expect(newPlayerHeader).toContainText("Total 10");
  await expect(newPlayerHeader).toContainText("Run 10 pts · 1 race");
  await expect(newPlayerHeader.getByText("GP 1 · 10", { exact: true })).toBeVisible();
  await expect(page.getByLabel("NEW-1 GP 1 runner points", { exact: true })).toBeHidden();

  page.on("dialog", (dialog) => dialog.accept());
  await page.getByLabel("Point entry", { exact: true }).selectOption("totals");
  await page.getByLabel("1111-2222-3330 total runner races", { exact: true }).fill("12");
  await page.getByLabel("1111-2222-3330 total runner points", { exact: true }).fill("100");
  await expect(playerHeader).toContainText("Total 100");
  await expect(playerHeader).toContainText("Run 100 pts · 12 races");
  await expect(playerHeader).toContainText("Bag 0 pts · 0 races");
  await expect(playerHeader.getByText(/^GP \d/)).toHaveCount(0);
  await expect(
    page.getByLabel("1111-2222-3330 total runner disconnection_points", { exact: true })
  ).toBeHidden();
  const withoutTotalsDc = JSON.parse(await generated.innerText());
  expect(
    withoutTotalsDc.teams.A.players["1111-2222-3330"].aggregate_scores[0].disconnection_points
  ).toBe(0);
  await playerEntry.getByText("DC points (optional)").click();
  await page
    .getByLabel("1111-2222-3330 total runner disconnection_points", { exact: true })
    .fill("3");
  await playerEntry.getByText("DC points (optional)").click();
  await expect(page.getByText("Final team score: 90", { exact: true })).toBeVisible();
  const totals = JSON.parse(await generated.innerText());
  expect(totals.entry_mode).toBe("totals");
  expect(totals.teams.A.aggregate_awards).toEqual([]);
  expect(totals.teams.A.players["1111-2222-3330"].aggregate_scores[0].gp_number).toBe(0);
  expect(totals.teams.A.players["1111-2222-3330"].aggregate_scores[0].disconnection_points).toBe(3);
});

test("unaccounted analytics inclusion is opt-in and survives navigation", async ({ page }) => {
  await page.goto("/stats?league=ctc&season=s3&division=d1");
  const toggle = page.getByRole("checkbox", { name: /include matches without race level data/i });
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(page).toHaveURL(/include_unaccounted=true/);
  await page.reload();
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(page).not.toHaveURL(/include_unaccounted=/);
});

test("unaccounted match history shows GP or total scores without race charts", async ({ page }) => {
  const response = await page.request.get("/api/matches?league=ctc&season=s3&division=d1");
  const summaries: MatchSummary[] = await response.json();
  const sourceResponse = await page.request.get(`/api/matches/${summaries[0].match_id}`);
  const source: MatchDetail = await sourceResponse.json();
  const details: MatchDetail[] = (["gp", "totals"] as const).map((mode, index) => ({
    ...source,
    match_id: 900001 + index,
    score_source: "unaccounted",
    entry_mode: mode,
    races_played: 12,
    tracks: [],
    differential: [],
    teams: source.teams.map((team) => ({
      ...team,
      team_penalties: 0,
      final_score: mode === "gp" ? 126 : 106,
      aggregate_awards: [{ gp_number: mode === "gp" ? 1 : 0, points: 6, reason: "short_roster" }],
      players: [
        {
          ...team.players[0],
          total: mode === "gp" ? 120 : 100,
          penalties: 0,
          scores: [],
          positions: [],
          roles: [],
          aggregate_scores: (mode === "gp" ? [1, 2, 3] : [0]).map((gp) => ({
            gp_number: gp,
            role: "runner",
            points: gp ? 40 : 100,
            races: gp ? 4 : 12,
            disconnection_points: 3,
          })),
        },
      ],
    })),
  }));
  await page.route("**/api/matches?**", (route) =>
    route.fulfill({
      json: details.map((detail) => ({
        ...summaries[0],
        match_id: detail.match_id,
        score_source: "unaccounted",
        entry_mode: detail.entry_mode,
      })),
    })
  );
  await page.route(/\/api\/matches\/90000[12](?:\?.*)?$/, (route) => {
    const matchId = Number(new URL(route.request().url()).pathname.split("/").at(-1));
    return route.fulfill({ json: details.find((detail) => detail.match_id === matchId) });
  });
  await page.goto("/matches?league=ctc&season=s3&division=d1&match=900001");
  await expect(page.getByText(/Unaccounted match · GP scores/)).toBeVisible();
  for (const gp of [1, 2, 3])
    await expect(page.getByRole("columnheader", { name: `GP ${gp}`, exact: true })).toBeVisible();
  await expect(page.getByText("DC 3", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Missing player points", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Display configuration", { exact: true })).not.toBeVisible();
  await expect(page.getByLabel(/match score differential chart/i)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Tracks", exact: true })).toHaveCount(0);
  await page.getByLabel("Match", { exact: true }).selectOption("900002");
  await expect(page.getByText(/Unaccounted match · Total scores only/)).toBeVisible();
  await expect(page.getByRole("columnheader", { name: /^GP / })).toHaveCount(0);
  await expect(page.getByRole("columnheader", { name: "Run total", exact: true })).toBeVisible();
});
