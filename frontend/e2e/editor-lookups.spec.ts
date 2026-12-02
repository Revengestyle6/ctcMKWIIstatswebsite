import { expect, type Page, test } from "@playwright/test";

const codes = Array.from(
  { length: 10 },
  (_, index) => `1000-2000-${String(index).padStart(4, "0")}`
);
const tracks = Array.from({ length: 12 }, (_, index) => `Track ${index + 1}`);
const lorenziPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC",
  "base64"
);
const match = {
  league: "gsc",
  season: "s16",
  division: "d10",
  match_number: 4,
  format: "5v5",
  races_played: 12,
  tracks,
  teams: Object.fromEntries(
    ["A", "B"].map((tag, teamIndex) => [
      tag,
      {
        table_tag_str: tag,
        players: Object.fromEntries(
          codes.slice(teamIndex * 5, teamIndex * 5 + 5).map((code, index) => [
            code,
            {
              mii_name: code,
              race_positions: Array(12).fill(teamIndex * 5 + index + 1),
              race_scores: Array(12).fill([15, 12, 10, 8, 6, 4, 3, 2, 1, 0][teamIndex * 5 + index]),
            },
          ])
        ),
      },
    ])
  ),
};

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function upload(page: Page, document: object = match) {
  await page.locator('input[type="file"]').setInputFiles({
    name: "match.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(document)),
  });
}

async function prepare(
  page: Page,
  options: {
    catalog?: Promise<void>;
    batch?: (index: number) => Promise<void>;
    unknown?: string[];
    enrichment?: Promise<void>;
    staleFirstBatch?: boolean;
    firstTrackLeague?: string;
  } = {}
) {
  const counts = { batches: 0, trackFallbacks: 0, enrichments: 0 };
  const memberships: string[] = [];
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    let json: unknown = [];
    switch (url.pathname) {
      case "/api/auth/session":
        json = { authenticated: false };
        break;
      case "/api/match-scopes":
        json = [{ league: "gsc", season: "s16", division: "d10" }];
        break;
      case "/api/team-scopes":
        json = ["A", "B"].map((tag, index) => ({
          league: "gsc",
          season: "s16",
          division: "d10",
          team_id: index + 1,
          team_season_entry_id: index + 1,
          canonical_tag: tag,
          canonical_name: tag,
          clan_tag: tag,
          display_name: tag,
        }));
        break;
      case "/api/playoff-series":
        json = { series: [], format: null };
        break;
      case "/api/track-search":
        if (url.searchParams.get("query")) counts.trackFallbacks++;
        else await options.catalog;
        json = tracks.map((name, index) => ({
          track_id: index + 1,
          name,
          league: index === 0 ? (options.firstTrackLeague ?? "gsc") : "gsc",
          aliases: [],
        }));
        break;
      case "/api/player-identities/batch": {
        const index = ++counts.batches;
        await options.batch?.(index);
        json = Object.fromEntries(
          (url.searchParams.get("friend_codes") ?? "").split(",").map((code) => [
            code,
            {
              reason: "exact_friend_code",
              results: options.unknown?.includes(code)
                ? []
                : [
                    {
                      player_id:
                        Number(code.slice(-4)) +
                        1 +
                        (options.staleFirstBatch && index === 1 ? 100 : 0),
                      canonical_name: `Player ${code}`,
                      primary_friend_code: code,
                      friend_codes: [code],
                      aliases: [],
                    },
                  ],
            },
          ])
        );
        break;
      }
      case "/api/player-identities":
        counts.enrichments++;
        await options.enrichment;
        json = { reason: "none", results: [], mkc_lookup: { status: "not_found" } };
        break;
      case "/api/player-team-memberships":
        memberships.push(url.searchParams.get("player_ids") ?? "");
        break;
    }
    await route.fulfill({ json });
  });
  await page.goto("/json-editor?league=gsc");
  return { counts, memberships };
}

test("the live match table follows race entry without running review", async ({ page }) => {
  const reviewRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") reviewRequests.push(new URL(request.url()).pathname);
  });
  await prepare(page);
  const draft = structuredClone(match);
  draft.tracks.fill("");
  for (const team of Object.values(draft.teams)) {
    for (const player of Object.values(team.players)) {
      player.race_positions = [];
      player.race_scores = [];
    }
  }
  await upload(page, draft);

  const live = page.locator("details").filter({ hasText: "Live Match Table" });
  await live.getByText("Live Match Table", { exact: true }).click();
  await expect(
    live.getByText("This table shows match JSON data only, without database enrichment.")
  ).toBeVisible();
  await expect(live.getByText("Enter a race to see it here.")).toBeVisible();
  await page.getByLabel("Player in position 1", { exact: true }).selectOption(`A::${codes[0]}`);
  const playerRow = live.getByRole("row").filter({ hasText: codes[0] });
  await expect(playerRow.getByRole("cell").nth(1)).toHaveText("15");
  await expect(playerRow.getByText(codes[0], { exact: true })).not.toHaveClass(/hover:/);
  await expect(live.getByRole("columnheader", { name: "GP1 (1-1)" })).toBeVisible();
  await expect(live.getByText("Track pending", { exact: true })).toBeVisible();
  await expect(live.getByRole("link")).toHaveCount(0);
  await page.getByLabel("Race 1 track", { exact: true }).fill(tracks[0]);

  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByLabel("Player in position 2", { exact: true }).selectOption(`A::${codes[0]}`);
  await page.getByLabel("Race 2 track", { exact: true }).fill(tracks[1]);
  await expect(playerRow.getByRole("cell").nth(1)).toHaveText("27");
  await expect(live.getByRole("columnheader", { name: "GP1 (1-2)" })).toBeVisible();
  await expect(live.getByText("Final +27", { exact: true })).toBeVisible();
  await page.getByLabel("Add disconnected player").selectOption(`A::${codes[1]}`);
  await page.getByRole("button", { name: "Add missing player points" }).click();
  await page.getByLabel("Points", { exact: true }).fill("6");
  await page.getByLabel("Penalty", { exact: true }).first().fill("2");
  await expect(live.getByRole("row").filter({ hasText: "Missing player" })).toContainText("6");
  await expect(live.getByText("Final +34", { exact: true })).toBeVisible();
  await live.getByRole("button", { name: "Vertical", exact: true }).click();
  const raceTwo = live.getByRole("row").filter({ hasText: tracks[1] });
  await expect(raceTwo.getByText("12", { exact: true })).toBeVisible();
  await expect(raceTwo.getByText("DC 3", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Submit for admin review" })).toHaveCount(0);
  expect(reviewRequests).toEqual([]);
});

test("Lorenzi defaults to Legacy and generates a downloadable V2 table with custom settings", async ({
  page,
}) => {
  const renders: string[] = [];
  await prepare(page);
  await page.route("**/api/matches/lorenzi-table", async (route) => {
    renders.push(route.request().postData() ?? "");
    await route.fulfill({ body: lorenziPng, contentType: "image/png" });
  });
  const draft = structuredClone(match);
  Object.assign(draft.teams.A.players[codes[0]], { mii_name: "Fable", flag: "us", penalties: 2 });
  await upload(page, draft);
  const live = page.locator("details").filter({ hasText: "Live Match Table" });
  await live.getByText("Live Match Table", { exact: true }).click();
  await live.getByRole("button", { name: "Lorenzi Table" }).click();
  const dialog = page.getByRole("dialog", { name: "Lorenzi Table" });
  await expect(dialog.getByLabel("Renderer")).toHaveValue("legacy");
  await expect(dialog.getByLabel("Score columns")).toHaveValue("gp");
  await expect(dialog.getByLabel("Background image")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Generate table" }).click();
  const download = dialog.getByRole("link", { name: "Download PNG" });
  await expect(download).toBeVisible();
  expect(renders[0]).toContain("Fable [us] 60|60|60-2");
  expect(renders[0]).not.toContain(codes[0]);

  await dialog.getByLabel("Renderer").selectOption("v2");
  await expect(download).toHaveCount(0);
  await dialog.getByLabel("Score columns").selectOption("race");
  await dialog.getByLabel("Title", { exact: true }).fill("Cup final");
  await dialog.getByLabel("Font").selectOption("Roboto");
  await dialog.getByLabel("Resolution").selectOption("2");
  await dialog.getByLabel("Background image", { exact: true }).setInputFiles({
    name: "backdrop.png",
    mimeType: "image/png",
    buffer: lorenziPng,
  });
  await dialog.getByRole("button", { name: "Generate table" }).click();
  const preview = dialog.getByRole("img", { name: "Generated Lorenzi match table" });
  await expect(preview).toBeVisible();
  await expect(preview).toHaveJSProperty("naturalWidth", 1);
  await expect(download).toHaveAttribute("download", "Cup-final.png");
  expect(renders[1]).toContain('"renderer":"v2"');
  expect(renders[1]).toContain("#title Cup final");
  expect(renders[1]).toContain(`Fable [us] ${Array(12).fill(15).join("|")} (-2)`);
  expect(renders[1]).toContain('"font":"Roboto"');
  expect(renders[1]).toContain('"resolutionScale":2');
  expect(renders[1]).toContain('filename="backdrop.png"');
  const downloadEvent = page.waitForEvent("download");
  await download.click();
  expect((await downloadEvent).suggestedFilename()).toBe("Cup-final.png");
});

test("scrimmages keep race validation and table exports without entering upload review", async ({
  page,
}) => {
  const posts: string[] = [];
  let renderedTable = "";
  page.on("request", (request) => {
    if (request.method() === "POST") posts.push(new URL(request.url()).pathname);
  });
  const { counts, memberships } = await prepare(page, { firstTrackLeague: "ctc" });
  await page.route("**/api/matches/lorenzi-table", (route) => {
    renderedTable = route.request().postData() ?? "";
    return route.fulfill({ body: lorenziPng, contentType: "image/png" });
  });

  const mode = page.getByRole("group", { name: "Mode", exact: true });
  const leagueMode = mode.getByRole("button", { name: "League", exact: true });
  const scrimmageMode = mode.getByRole("button", { name: "Scrim", exact: true });
  await expect(leagueMode).toHaveAttribute("aria-pressed", "true");
  const backBounds = await page.getByRole("link", { name: "Back", exact: true }).boundingBox();
  const pagesBounds = await page.getByRole("button", { name: "Pages", exact: true }).boundingBox();
  const modeBounds = await mode.boundingBox();
  if (!backBounds || !pagesBounds || !modeBounds)
    throw new Error("Expected Back, Pages, and the switch to be visible.");
  expect(modeBounds.x).toBeGreaterThan(pagesBounds.x + pagesBounds.width);
  expect(modeBounds.y + modeBounds.height / 2).toBeCloseTo(pagesBounds.y + pagesBounds.height / 2);
  expect(modeBounds.y + modeBounds.height / 2).toBeCloseTo(backBounds.y + backBounds.height / 2);
  expect(modeBounds.height).toBe(42);
  const leagueBounds = await leagueMode.boundingBox();
  if (!leagueBounds) throw new Error("Expected the League button to be visible.");
  expect(leagueBounds.width).toBe((await scrimmageMode.boundingBox())?.width);
  await expect(leagueMode.getByText("League", { exact: true })).toHaveCSS(
    "transform",
    "matrix(1.15, 0, 0, 1.15, 0, 0)"
  );
  await expect(page.getByText("Mode", { exact: true })).toHaveCount(0);
  await expect(leagueMode).toHaveCSS("background-color", "rgb(251, 191, 36)");
  await scrimmageMode.click();
  const pool = page.getByRole("combobox", { name: "Track pool", exact: true });
  await expect(pool).toHaveValue("regular");
  const draft = structuredClone(match);
  draft.teams.A.table_tag_str = "Weekend Crew";
  draft.teams.A.players["NEW-1"] = { ...draft.teams.A.players[codes[0]], mii_name: "Guest" };
  delete draft.teams.A.players[codes[0]];
  await upload(page, { ...draft, match_number: undefined, match_type: "regular" });
  await expect(page.getByText("match.json", { exact: true })).toBeVisible();

  for (const label of [/^league$/i, /^season$/i, /^division$/i, /^match type$/i]) {
    const field = page.getByLabel(label, { exact: true });
    await expect(field).toBeDisabled();
    await expect(field).toHaveValue("");
  }
  await expect(page.getByLabel("Match number (optional)")).toBeEditable();
  await expect(page.getByLabel("Match number (optional)")).toHaveValue("");
  const validation = page.getByRole("region", { name: "Validation" });
  const suggestedTracks = page.locator("#track-options option");
  await expect(
    validation.getByText(/Race 1 track Track 1 is outside.*Regular tracks/)
  ).toBeVisible();
  await expect(suggestedTracks).toHaveCount(11);
  await expect(suggestedTracks.first()).toHaveAttribute("value", tracks[1]);

  await pool.selectOption("custom");
  await expect(page.locator("html")).toHaveAttribute("data-league", "ctc");
  await expect(scrimmageMode).toHaveCSS("background-color", "rgb(96, 165, 250)");
  await expect(
    validation.getByText(/Race 2 track Track 2 is outside.*Custom tracks/)
  ).toBeVisible();
  await expect(suggestedTracks).toHaveCount(1);
  await expect(suggestedTracks.first()).toHaveAttribute("value", tracks[0]);

  await pool.selectOption("regular");
  await expect(page.locator("html")).toHaveAttribute("data-league", "gsc");
  await pool.selectOption("all");
  await expect(page).toHaveURL(/\bleague=ctc\b/);
  await expect(page.locator('img[src^="/media/leagues/ctc/backgrounds/"]')).toHaveCount(1);
  await expect(suggestedTracks).toHaveCount(12);
  await expect(validation.getByText("0 errors / 0 warnings")).toBeVisible();
  const reviewButtons = page.getByRole("button", { name: "Review & Upload" });
  await expect(reviewButtons).toHaveCount(2);
  for (const button of await reviewButtons.all()) await expect(button).toBeDisabled();

  await page.getByLabel("Race 1 track", { exact: true }).clear();
  await expect(validation.getByText("Race 1 needs a track.", { exact: false })).toBeVisible();
  const live = page.locator("details").filter({ hasText: "Live Match Table" });
  await live.getByText("Live Match Table", { exact: true }).click();
  await expect(live.getByRole("row").filter({ hasText: "Guest" })).toContainText("180");
  await live.getByRole("button", { name: "Lorenzi Table" }).click();
  const lorenzi = page.getByRole("dialog", { name: "Lorenzi Table" });
  await lorenzi.getByRole("button", { name: "Generate table" }).click();
  await expect(lorenzi.getByRole("link", { name: "Download PNG" })).toBeVisible();
  expect(renderedTable).toContain("Guest 60|60|60");
  await lorenzi.getByRole("button", { name: "Close" }).click();

  const downloadEvent = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download JSON" }).click();
  const stream = await (await downloadEvent).createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  const exported = JSON.parse(Buffer.concat(chunks).toString());
  expect(exported).toMatchObject({
    league: null,
    season: null,
    division: null,
    match_type: null,
    scrimmage_track_pool: "all",
  });
  expect(exported).not.toHaveProperty("match_number");

  await page.goto("/json-editor?league=gsc");
  await expect(leagueMode).toHaveAttribute("aria-pressed", "true");
  await upload(page, exported);
  await expect(scrimmageMode).toHaveAttribute("aria-pressed", "true");
  await expect(pool).toHaveValue("all");
  await expect(page.locator("html")).toHaveAttribute("data-league", "ctc");
  await expect(validation.getByText("Race 1 needs a track.", { exact: false })).toBeVisible();
  expect(memberships).toEqual([]);
  expect(counts.batches).toBe(0);
  expect(posts).toEqual(["/api/matches/lorenzi-table"]);
});

test("review shows the database preview while race entry keeps its live table", async ({
  page,
}) => {
  await prepare(page);
  const reviewRequests: string[] = [];
  let lorenziRequest = "";
  await page.route("**/api/matches/lorenzi-table", async (route) => {
    lorenziRequest = route.request().postData() ?? "";
    await route.fulfill({ body: lorenziPng, contentType: "image/png" });
  });
  await page.route("**/api/matches/new-entries", (route) => {
    reviewRequests.push("new-entries");
    return route.fulfill({ json: { new_entries: [] } });
  });
  await page.route("**/api/matches/preview", (route) => {
    reviewRequests.push("preview");
    return route.fulfill({
      json: {
        match: {
          match_id: 1,
          score_source: "accounted",
          races_played: 1,
          tracks: [{ race_number: 1, name: "Database track", raw_name: tracks[0] }],
          teams: [
            {
              team_id: 1,
              tag: "A",
              name: "Team A",
              hex_color: "#4F8CFF",
              team_penalties: 0,
              final_score: 15,
              missing_player: { scores: [null], reasons: [[]], total: 0 },
              players: [
                {
                  player_id: 123,
                  name: "Database player",
                  friend_code: codes[0],
                  total: 15,
                  scores: [15],
                  positions: [1],
                },
              ],
            },
          ],
          differential: [],
        },
        preview: { fingerprint: "reviewed", archive_path: "test.json", new_entries: [] },
      },
    });
  });
  await upload(page);
  const live = page.locator("details").filter({ hasText: "Live Match Table" });
  await live.getByText("Live Match Table", { exact: true }).click();
  await live.getByRole("button", { name: "Vertical", exact: true }).click();
  await page
    .getByRole("region", { name: "Validation" })
    .getByRole("button", { name: "Review & Upload", exact: true })
    .click();
  const review = page
    .locator("section")
    .filter({
      has: page.getByRole("heading", { name: "Match Table Preview", exact: true }),
    })
    .last();
  const submit = review.getByRole("button", { name: "Submit for admin review", exact: true });
  await expect(review.getByRole("button", { name: "Draft (JSON)", exact: true })).toHaveCount(0);
  await expect(review.getByText("Database track", { exact: true })).toBeVisible();
  await review.getByRole("button", { name: "Lorenzi Table" }).click();
  const lorenzi = page.getByRole("dialog", { name: "Lorenzi Table" });
  await lorenzi.getByRole("button", { name: "Generate table" }).click();
  await expect(lorenzi.getByRole("link", { name: "Download PNG" })).toBeVisible();
  expect(lorenziRequest).toContain("Database player 15");
  expect(lorenziRequest).not.toContain(codes[0]);
  await lorenzi.getByRole("button", { name: "Close" }).click();
  const databasePlayer = review.getByRole("link", { name: "Database player", exact: true });
  await expect(databasePlayer).toHaveClass(/hover:text-blue-200/);
  await expect(submit).toBeEnabled();

  await page.getByLabel("Race 1 track", { exact: true }).fill(tracks[1]);
  await expect(live.getByRole("row").filter({ hasText: /R1\s*Track 2/ })).toBeVisible();
  await expect(review.getByText("Database track", { exact: true })).toBeVisible();

  const mode = page.getByRole("group", { name: "Mode", exact: true });
  await mode.getByRole("button", { name: "Scrim", exact: true }).click();
  await expect(review).toHaveCount(0);
  await expect(submit).toHaveCount(0);
  await mode.getByRole("button", { name: "League", exact: true }).click();
  await expect(page.getByLabel(/^Season/i)).toHaveValue("");
  await expect(page.getByLabel(/^Division/i)).toHaveValue("");
  await expect(page.getByRole("button", { name: "Review & Upload" }).first()).toBeDisabled();
  await expect(live.getByRole("row").filter({ hasText: /R1\s*Track 2/ })).toBeVisible();
  await expect(submit).toHaveCount(0);
  expect(reviewRequests).toEqual(["new-entries", "preview"]);
});

test("one identity batch and one complete membership check; wait for the track catalog", async ({
  page,
}) => {
  const catalog = deferred();
  const batch = deferred();
  const { counts, memberships } = await prepare(page, {
    catalog: catalog.promise,
    batch: () => batch.promise,
  });
  await upload(page);
  await expect.poll(() => counts.batches).toBe(1);
  expect(memberships).toEqual([]);
  expect(counts.trackFallbacks).toBe(0);
  batch.resolve();
  await expect.poll(() => memberships.length).toBe(1);
  expect(memberships[0]).toBe("1,2,3,4,5,6,7,8,9,10");
  catalog.resolve();
  await expect(page.getByText("Confirmed as a GSC track", { exact: true }).first()).toBeVisible();
  expect(counts).toEqual({ batches: 1, trackFallbacks: 0, enrichments: 0 });
});

test("unknown players retain enrichment with bounded concurrency and one final membership check", async ({
  page,
}) => {
  const enrichment = deferred();
  const { counts, memberships } = await prepare(page, {
    unknown: codes.slice(0, 3),
    enrichment: enrichment.promise,
  });
  await upload(page);
  await expect.poll(() => counts.enrichments).toBe(2);
  expect(memberships).toEqual([]);
  enrichment.resolve();
  await expect.poll(() => memberships.length).toBe(1);
  expect(counts.enrichments).toBe(3);
  expect(memberships[0]).toBe("4,5,6,7,8,9,10");
  await expect(
    page.getByText("Not found in the database or MKCentral", { exact: false }).first()
  ).toBeVisible();
});

test("an old identity batch cannot replace the identities of a newly loaded match", async ({
  page,
}) => {
  const oldBatch = deferred();
  const { counts, memberships } = await prepare(page, {
    batch: (index) => (index === 1 ? oldBatch.promise : Promise.resolve()),
    staleFirstBatch: true,
  });
  await upload(page);
  await expect.poll(() => counts.batches).toBe(1);
  await upload(page);
  await expect.poll(() => memberships.length).toBe(1);
  const oldResponse = page.waitForResponse((response) =>
    response.url().includes("/api/player-identities/batch")
  );
  oldBatch.resolve();
  await oldResponse;
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("Confirmed as a GSC track", { exact: true }).first()).toBeVisible();
  expect(counts.batches).toBe(2);
  expect(memberships).toEqual(["1,2,3,4,5,6,7,8,9,10"]);
});
