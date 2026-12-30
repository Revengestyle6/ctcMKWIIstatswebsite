import { expect, type Page, test } from "@playwright/test";
import { draftMatchScorecard } from "../src/features/match-editor/draftMatchScorecard";

test.use({ timezoneId: "America/Los_Angeles", locale: "en-US" });

test("a private field reloads by host and revision", async ({ page }) => {
  await page.clock.install({ time: new Date("2027-01-16T00:00:00Z") });
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        admin: { admin_user_id: 1, email: "admin@example.com", role: "admin" },
      },
    })
  );
  await page.route("**/api/admin/tournaments/gsc", (route) =>
    route.fulfill({
      json: {
        drafts: [],
        teams: [{ team_id: 2, canonical_name: "Alpha", canonical_tag: "A" }],
        players: [{ player_id: 5, canonical_name: "Racer", primary_friend_code: "0000-0000-0000" }],
      },
    })
  );
  let catalogUnavailable = true;
  await page.route("**/api/admin/tournaments/gsc", (route) =>
    catalogUnavailable
      ? route.fulfill({ status: 500, body: "Internal Server Error" })
      : route.fallback()
  );
  let revision = 0;
  let draft: Record<string, unknown> = {};
  await page.route("**/api/admin/tournaments/gsc/cup", (route) => {
    if (route.request().method() === "POST") {
      const payload = route.request().postDataJSON();
      expect(payload.revision).toBe(revision);
      expect(payload.time_zone).toBe("America/New_York");
      expect(payload.entries[0].players).toEqual([5]);
      draft = { ...payload, slug: "cup", host: "gsc", revision: ++revision, status: "draft" };
    }
    return route.fulfill({ json: draft });
  });
  await page.goto("/admin/aliases?league=gsc");
  await page.getByRole("tab", { name: "Tournament Setup" }).click();
  const panel = page.getByRole("tabpanel", { name: "Tournament Setup" });
  await expect(panel.getByRole("alert")).toContainText("Couldn’t load");
  await expect(panel.getByRole("button", { name: "Save draft" })).toBeDisabled();
  catalogUnavailable = false;
  await panel.getByRole("button", { name: "Retry" }).click();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  const checkWidth = async () => {
    expect(
      await panel.evaluate((element) => element.scrollWidth - element.clientWidth)
    ).toBeLessThanOrEqual(1);
  };
  await checkWidth();
  if ((page.viewportSize()?.width ?? 0) >= 1024) {
    const details = await panel.getByRole("heading", { name: "Tournament details" }).boundingBox();
    const appearance = await panel.getByRole("heading", { name: "Appearance" }).boundingBox();
    expect(details?.y).toEqual(appearance?.y);
    const name = await panel.getByLabel("Name", { exact: true }).boundingBox();
    const logo = await panel.getByLabel("Event logo URL").boundingBox();
    expect(name?.y).toEqual(logo?.y);
    expect(name?.height).toEqual(logo?.height);
  }
  const zone = panel.getByRole("combobox", { name: "Time zone", exact: true });
  await expect(zone).toHaveValue("America/Los_Angeles");
  await zone.fill("unknown zone");
  await expect(panel.getByText("No matching time zones")).toBeVisible();
  await zone.press("Escape");
  await expect(zone).toHaveValue("America/Los_Angeles");
  await zone.fill("Eastern");
  await zone.press("Enter");
  await expect(zone).toHaveValue("America/New_York");
  await expect(panel.getByText(/Event now/)).toContainText(/7:00.PM EST/);
  await expect(panel.getByText(/Your time/)).toContainText(/4:00.PM PST/);
  await page.clock.setSystemTime(new Date("2027-07-15T23:00:00Z"));
  await page.clock.fastForward(30_000);
  await expect(panel.getByText(/Event now/)).toContainText(/7:00.PM EDT/);
  await expect(panel.getByText(/Your time/)).toContainText(/4:00.PM PDT/);
  await zone.fill("Tokyo");
  await panel.getByRole("option", { name: "Asia/Tokyo" }).click();
  await expect(zone).toHaveValue("Asia/Tokyo");
  await zone.fill("New York");
  await panel.getByRole("option", { name: "America/New York" }).click();
  await panel.getByLabel("Name", { exact: true }).fill("Cup");
  await panel.getByLabel("URL Slug", { exact: true }).fill("cup");
  await panel.getByLabel("Add team").selectOption("2");
  await panel.getByLabel("Register player").selectOption("5");
  await checkWidth();
  await panel.getByRole("button", { name: "Save draft" }).click();
  await expect(panel.getByRole("status")).toContainText("revision 1");
  await panel.getByLabel("Select draft").selectOption("");
  await expect(panel.getByLabel("Name", { exact: true })).toHaveValue("");
  await expect(zone).toHaveValue("America/Los_Angeles");
  await panel.getByLabel("Select draft").selectOption("cup");
  await expect(panel.getByLabel("Name", { exact: true })).toHaveValue("Cup");
  await expect(zone).toHaveValue("America/New_York");
  await panel.getByRole("button", { name: "Save draft" }).click();
  await expect(panel.getByRole("status")).toContainText("revision 2");
});

test("construction edits a saved field, keeps the event clock and publishes a reviewed draw", async ({
  page,
}) => {
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        admin: { admin_user_id: 1, email: "admin@example.com", role: "admin" },
      },
    })
  );
  const path = "**/api/admin/tournaments/gsc";
  await page.route(path, (route) =>
    route.fulfill({
      json: { drafts: [{ slug: "final", name: "Title series" }], teams: [], players: [] },
    })
  );
  const entries = [1, 2].map((id) => ({
    entry_id: id,
    team_id: id,
    name: `Team ${id}`,
    tag: `T${id}`,
    players: [],
  }));
  await page.route(`${path}/final`, (route) =>
    route.fulfill({
      json: {
        name: "Title series",
        slug: "final",
        host: "gsc",
        status: "draft",
        revision: 3,
        field_size: 2,
        accent: "#666666",
        time_zone: "America/New_York",
        entries,
      },
    })
  );
  const key = "R1-1";
  const config = {
    mode: "playoffs",
    meetings: 1,
    qualifiers: 2,
    placement: false,
    points: {},
    criteria: [],
    fixtures: [],
    rounds: { R1: { best_of: 3, name: "Final", reseed: false } },
    slots: { [key]: ["S1", "S2"] },
    times: {},
  };
  const preview = {
    revision: 3,
    config,
    teams: entries.map((t) => ({ id: t.entry_id, name: t.name, tag: t.tag })),
    published_revision: null,
    seeds: [1, 2],
    review: "initial",
    series: [
      {
        key,
        round: "R1",
        position: 1,
        sources: ["S1", "S2"],
        pool: ["S1", "S2"],
        teams: [1, 2],
        seeds: [1, 2],
        wins: [0, 0],
        winner: null,
        remaining: 3,
        can_reseed: false,
        locked: false,
      },
    ],
    table: [],
    missing: [],
    byes: [],
    minimum: 2,
    maximum: 3,
    ids: {},
    changes: ["First draw"],
    untimed: 1,
    loads: {},
    occupied: [],
    calendar: { [key]: { start: null, end: null, games: {} } },
    days: [],
    time_zone: "America/New_York",
    results: {},
  };
  await page.route(`${path}/final/construction`, (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: preview });
    const data = route.request().postDataJSON();
    expect(data.config.times[key].start).toBe(
      data.revision === 4 ? "2027-07-24T15:30" : "2027-07-23T15:30"
    );
    if (data.action === "publish") expect(data.review).toBe("reviewed");
    const publish = data.action === "publish";
    return route.fulfill({
      json: {
        ...preview,
        revision: publish ? data.revision + 1 : data.revision,
        config: data.config,
        review: "reviewed",
        published_revision: publish ? data.revision + 1 : data.revision === 4 ? 4 : null,
        changes: publish ? [] : preview.changes,
        calendar: { [key]: { start: "2027-07-23T19:30:00+00:00", end: null, games: {} } },
      },
    });
  });
  await page.goto("/admin/aliases?league=gsc");
  await page.getByRole("tab", { name: "Tournament Setup" }).click();
  const panel = page.getByRole("tabpanel", { name: "Tournament Setup" });
  await panel.getByLabel("Select draft").selectOption("final");
  await panel.getByRole("button", { name: /Schedule & standings/ }).click();
  const click = async (name: string) => panel.getByRole("button", { name, exact: true }).click();
  await click("Bracket");
  await expect(panel.getByText("Seed 1", { exact: true }).first()).toBeAttached();
  await click("Calendar");
  const search = panel.getByLabel("Find a match");
  const startInput = panel.getByLabel("R1-1 start", { exact: true });
  const round = panel.getByRole("combobox", { name: "Round", exact: true });
  await round.selectOption("R1");
  await expect(startInput).toBeVisible();
  await expect(panel.getByText(/^Final ·/)).toBeVisible();
  await search.fill("no such team");
  await expect(startInput).toHaveCount(0);
  await search.fill(entries[0].name);
  await expect(startInput).toBeVisible();
  await panel.getByRole("combobox", { name: "Start time" }).selectOption("scheduled");
  await expect(startInput).toHaveCount(0);
  await panel.getByRole("button", { name: "Reset filters" }).click();
  await expect(round).toHaveValue("all");
  await startInput.fill("2027-07-23T15:30");
  await click("Review");
  await expect(panel.getByRole("button", { name: "Publish draw" })).toBeDisabled();
  await click("Update preview");
  await expect(panel.getByRole("status")).toHaveText(/Preview updated/);
  await click("Calendar");
  await expect(panel.locator("time").first()).toHaveText(/12:30.PM$/);
  await click("Review");
  page.once("dialog", (dialog) => dialog.accept());
  await click("Publish draw");
  await expect(panel.getByText(/Published revision 4/i)).toBeVisible();
  await click("Bracket");
  await expect(panel.getByRole("spinbutton").first()).toBeEnabled();
  await click("Format");
  await expect(panel.getByLabel("Stage sequence")).toBeEnabled();
  await click("Calendar");
  await startInput.fill("2027-07-24T15:30");
  page.once("dialog", (dialog) => dialog.accept());
  await click("Publish calendar");
  await expect(panel.getByText(/Published revision 5/i)).toBeVisible();
  expect(
    await panel.evaluate((element) => element.scrollWidth - element.clientWidth)
  ).toBeLessThanOrEqual(1);
});

test("event editor isolates slots across navigation and history", async ({ page }) => {
  await page.route("**/event-badge.png", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><circle cx="10" cy="10" r="9"/></svg>',
    })
  );
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    if (/^\/api\/tournaments\/gsc\/(cup|second)$/.test(url.pathname)) {
      const slug = url.pathname.split("/").at(-1);
      return route.fulfill({
        json: { host: "gsc", slug, name: slug, accent: "#ac74ff", logo: "/event-badge.png" },
      });
    }
    if (!url.pathname.endsWith("/entry")) return route.fulfill({ json: [] });
    const event = url.pathname.split("/").at(-2);
    return route.fulfill({
      json: {
        id: event === "cup" ? 11 : 22,
        logo: "/event-badge.png",
        accent: "#ac74ff",
        event,
        host: "gsc",
        revision: 2,
        teams: [1, 2].map((id) => ({
          id,
          team_id: id + 30,
          name: `Team ${id}`,
          tag: `T${id}`,
          players: [],
        })),
        slots: [1, 2].map((n) => ({
          key: `P${n}`,
          teams: [1, 2],
          round: "round_robin",
          number: n,
          blocked: null,
          pairing_id: n,
          roster: [1, 2].map((id) => ({
            entry: id,
            name: `Racer ${id}`,
            code: `1234-5678-000${id}`,
            player_id: id,
            registration_id: id + 10,
          })),
        })),
      },
    });
  });
  await page.goto("/json-editor?league=gsc&event=cup&prior_season=s3&prior_division=d1");
  await expect(page.getByRole("link", { name: "Back", exact: true })).toHaveAttribute(
    "href",
    "/?league=gsc&tournament=cup&prior_season=s3&prior_division=d1"
  );
  await expect(page.getByRole("heading", { name: "Match JSON Editor" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Teams", exact: true })).toHaveCount(0);
  const pools = page.getByRole("button", { name: "Tournament team pool" });
  await expect(pools).toHaveCount(2);
  await expect(page.getByText("Season team pool")).toHaveCount(0);
  await expect(
    page.getByRole("combobox", { name: "Round", exact: true }).locator("option:checked")
  ).toHaveText("Group stage");
  await expect(page.getByRole("region", { name: "Validation" })).not.toContainText(
    "scheduled for this pairing"
  );
  await page.getByRole("button", { name: "Paste JSON", exact: true }).click();
  const example = await page.getByLabel("Raw match JSON").getAttribute("placeholder");
  expect(JSON.parse(example ?? "null")).toEqual({
    format: "5v5",
    teams: { TeamA: { players: {} }, TeamB: { players: {} } },
    tracks: [],
  });
  await page.getByLabel("Raw match JSON").fill(
    JSON.stringify({
      format: "5v5",
      teams: { TeamA: { players: {} }, TeamB: { players: {} } },
      tracks: Array(12).fill("Sample"),
    })
  );
  await page.getByText("Load pasted JSON", { exact: true }).click();
  await expect(page.getByLabel("Race 1 track", { exact: true })).toHaveValue("Sample");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download JSON" }).click();
  await download;
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Clear", exact: true }).first().click();
  await expect(page.getByLabel("Race 1 track", { exact: true })).toHaveValue("");
  await pools.first().click();
  await page.locator('[data-team-scope-id="1"] button').first().click();
  await pools.last().click();
  await page.locator('[data-team-key="TeamB"] [data-team-scope-id="2"] button').click();
  await expect(page.getByRole("link", { name: "Back", exact: true })).toHaveAttribute(
    "href",
    "/?league=gsc&tournament=cup&prior_season=s3&prior_division=d1"
  );
  await expect(page.getByLabel("Match label, locked")).toHaveValue(
    "Group stage · T1 vs T2 · Match 1"
  );
  await expect(page.getByRole("button", { name: "Review & Upload", exact: true })).toHaveCount(2);
  await expect(page.getByRole("heading", { name: "Additional Metadata" })).toBeVisible();
  await expect(page.getByLabel("Tournament, locked", { exact: true })).toHaveValue("cup");
  await expect(page.getByRole("region", { name: "Validation" })).toBeVisible();
  await expect(page.getByText("Generated JSON Preview")).toBeVisible();
  await expect(page.getByText("Season is missing.")).toHaveCount(0);
  await expect(
    page.getByText("Match number is required and must be a positive integer.")
  ).toHaveCount(0);
  await expect(
    page.locator("header").getByRole("button", { name: "Review & Upload" })
  ).toBeDisabled();
  await expect(page.getByText("Team roster pool")).toHaveCount(2);
  const preview = page
    .locator("details")
    .filter({ hasText: "Generated JSON Preview" })
    .locator("pre");
  await expect(preview).not.toContainText("1234-5678-0001");
  await expect(preview).not.toContainText("1234-5678-0002");
  await page.getByText("Team roster pool").first().click();
  await expect(page.getByText("Racer 1", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Add to lineup", exact: true }).click();
  await expect(preview).toContainText("1234-5678-0001");
  await expect(preview).not.toContainText("1234-5678-0002");
  await expect(page.getByText("Extract roster")).toBeVisible();
  await expect(page.getByText("Paste JSON", { exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Match number", exact: true })).toHaveValue("P1");
  await expect(page.getByText("Division is missing.")).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.includes("cup")).length)
    )
    .toBe(1);
  await page.getByRole("combobox", { name: "Match number", exact: true }).selectOption("P2");
  await expect
    .poll(() =>
      page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.includes("cup")).length)
    )
    .toBe(2);
  await page.goBack();
  await expect(page.getByRole("combobox", { name: "Match number", exact: true })).toHaveValue("P1");
  await page.goto("/json-editor?league=gsc&event=second");
  const picker = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload JSON" }).click();
  await (await picker).setFiles({
    name: "unassigned.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        format: "5v5",
        teams: { T1: { players: {} }, T2: { players: {} } },
        tracks: Array(12).fill("Uploaded track"),
      })
    ),
  });
  const gamePicker = page.getByRole("combobox", { name: "Match number", exact: true });
  await gamePicker.selectOption("P1");
  await expect(page.getByLabel("Match label, locked")).toHaveValue(
    "Group stage · T1 vs T2 · Match 1"
  );
  await expect(page.getByLabel("Race 1 track", { exact: true })).toHaveValue("Uploaded track");
  await expect
    .poll(() =>
      page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.includes("second")).length)
    )
    .toBe(1);
  await page.goto("/json-editor?league=gsc&event=second");
  const secondImport = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload JSON" }).click();
  await (await secondImport).setFiles({
    name: "replacement.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        format: "5v5",
        teams: { T1: { players: {} }, T2: { players: {} } },
        tracks: ["Replacement"],
      })
    ),
  });
  await expect(page.getByLabel("Race 1 track", { exact: true })).toHaveValue("Replacement");
  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toContain("Uploaded track");
    expect(dialog.message()).toContain("Replacement");
    await dialog.accept();
  });
  await gamePicker.selectOption("P1");
  await page.reload();
  await expect(page.getByLabel("Race 1 track", { exact: true })).toHaveValue("Replacement");
  const result = page.getByRole("combobox", { name: "Result entry", exact: true });
  await result.selectOption("free_win");
  await expect(preview).toContainText('"races_played": 0');
  await expect(preview).toContainText('"total_score": 150');
  await expect(preview).not.toContainText("Replacement");
  await result.selectOption("mutual_tie");
  await expect(preview).toContainText('"result_type": "mutual_tie"');
  await expect(preview).not.toContainText('"total_score": 150');
  await page.reload();
  await expect(result).toHaveValue("mutual_tie");
  await expect(page.getByText("Review queue", { exact: true })).toHaveCount(0);
  const exit = page.getByRole("link", { name: "Exit tournament mode" });
  await expect(page.locator("header").getByRole("img", { name: "second" })).toHaveAttribute(
    "src",
    /event-badge.png/
  );
  await expect(exit).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(exit).toHaveCSS("background-color", /color\(srgb .* \/ 0\.28\)/);
  await expect(exit).toHaveCSS("border-top-color", "rgb(172, 116, 255)");
  await expect(exit).toHaveText("Exit tournament mode");
  await exit.click();
  await expect(page).toHaveURL(/json-editor\?league=gsc$/);
  await expect(page.getByText("Tournament team pool")).toHaveCount(0);
});

const uploadActions = ["accept", "upload", "submit", "correct"] as const;
for (const action of uploadActions) {
  test(`tournament editor confirms ${action} only after reviewing all five GPs`, async ({
    page,
  }) => {
    await reviewFixture(page, action);
  });
}

async function reviewFixture(page: Page, action: (typeof uploadActions)[number]) {
  const additions =
    action === "accept"
      ? [
          {
            type: "player",
            key: "player:debut",
            value: "Driver 0",
            kind: "new_player_identity",
            friend_code: "1234-5678-0000",
          },
        ]
      : [];
  const identity = {
    host: "ctc",
    event: "playoffs",
    id: 9,
    revision: 8,
    key: "Q-A",
    round: "R1",
    pairing_id: 22,
    number: 3,
  };
  const points = [15, 12, 10, 8, 6, 4, 3, 2, 1, 0];
  const teams = Object.fromEntries(
    ["Red", "Blue"].map((tag, i) => {
      const players = Object.fromEntries(
        Array.from({ length: 5 }, (_, n) => {
          const index = i * 5 + n;
          return [
            `1234-5678-000${index}`,
            {
              table_name: `Driver ${index}`,
              tag,
              race_positions: Array(20).fill(index + 1),
              race_scores: Array(20).fill(points[index]),
              race_roles: Array(20).fill(index > 7 ? "bagger" : "runner"),
            },
          ];
        })
      );
      return [tag, { players, penalties: i }];
    })
  );
  const submitted = {
    teams,
    tournament: identity,
    tracks: Array(20).fill("Sample"),
    format: "5v5",
    races_played: 20,
    match_label: "Cup Quarterfinal",
  };
  await page.addInitScript(
    ({ match, reviewing }) => {
      if (reviewing) return;
      const key = JSON.stringify(["event", match.tournament, null, [3, 8]]);
      sessionStorage.setItem(key, JSON.stringify(match));
    },
    {
      reviewing: action === "accept",
      match: {
        teams,
        tournament: identity,
        tracks: Array(20).fill("Sample"),
        format: "5v5",
        races_played: 20,
        match_label: "Cup Quarterfinal",
      },
    }
  );
  const game = {
    ...identity,
    teams: [3, 8],
    blocked: null,
    roster: Array.from({ length: 10 }, (_, i) => ({
      code: `1234-5678-000${i}`,
      name: `Driver ${i}`,
      entry: i < 5 ? 3 : 8,
      player_id: i + 1,
      registration_id: i + 1,
    })),
  };
  const correcting = action === "correct";
  const correctionPath = "/api/admin/tournaments/ctc/playoffs/matches/8";
  const logRow = {
    id: 12,
    match_id: 8,
    operation_type: correcting ? "edit" : "addition",
    entity_type: "match",
    entity_id: 8,
    summary: correcting ? "Edited match Q-A" : "Committed match Q-A",
    admin_email: "owner@example.com",
    created_at: "2027-01-18T00:00:00Z",
    details: {},
  };
  const feeds = new Set<string>();
  let preview: Record<string, unknown> | null = null;
  let accepted = false;
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/database-additions")) {
      feeds.add(path);
      return route.fulfill({
        json: [{ ...logRow, id: 11, match_id: 7, entity_id: 7, summary: "Previous Cup result" }],
      });
    }
    if (path === "/api/tournaments/ctc/playoffs")
      return route.fulfill({
        json: { host: "ctc", slug: "playoffs", name: "Cup", accent: "#ac74ff" },
      });
    if (path.endsWith("/entry"))
      return route.fulfill({
        json: {
          host: "ctc",
          event: "playoffs",
          revision: 8,
          id: 9,
          teams: [
            { id: 3, team_id: 33, name: "Red", tag: "Red" },
            { id: 8, team_id: 38, name: "Blue", tag: "Blue" },
          ],
          slots: [game],
        },
      });
    if (path.endsWith("/player-identities/batch"))
      return route.fulfill({
        json: Object.fromEntries(
          Array.from({ length: 10 }, (_, i) => {
            const code = `1234-5678-000${i}`;
            return [
              code,
              {
                reason: "exact_friend_code",
                results: [
                  {
                    player_id: i + 1,
                    canonical_name: `Driver ${i}`,
                    primary_friend_code: code,
                    friend_codes: [code],
                    aliases: [],
                  },
                ],
              },
            ];
          })
        ),
      });
    if (path.endsWith("/track-search"))
      return route.fulfill({
        json: [{ track_id: 1, name: "Sample", league: "ctc", aliases: [] }],
      });
    if (path.endsWith("/matches/new-entries"))
      return route.fulfill({ json: { new_entries: additions } });
    if (path === correctionPath && route.request().method() === "GET")
      return route.fulfill({
        json: { match: submitted, slot: game, revision: 8, fingerprint: "accepted-hash" },
      });
    if (
      path ===
      (correcting ? `${correctionPath}/preview` : "/api/tournaments/ctc/playoffs/matches/preview")
    ) {
      expect(route.request().postDataJSON().approved_new_entries).toEqual(
        additions.map((entry) => entry.key)
      );
      preview = route.request().postDataJSON().match;
      return route.fulfill({
        json: {
          match: draftMatchScorecard(route.request().postDataJSON().match),
          preview: {
            edit_summary: correcting
              ? {
                  records_before: {},
                  records_after: {},
                  references_before: {},
                  references_after: {},
                  changes: [],
                  new_entries: [],
                }
              : null,
            fingerprint: "fixture-hash",
            archive_path: "tournaments/9/result.json",
            new_entries: [],
          },
        },
      });
    }
    if (path.endsWith("/auth/session"))
      return route.fulfill({
        json:
          action === "submit"
            ? { authenticated: false }
            : { authenticated: true, admin: { role: "owner", admin_user_id: 1 } },
      });
    if (path.endsWith("/review-submissions/pending"))
      return route.fulfill({
        json: {
          match: submitted,
          fingerprint: "submitted-hash",
          status: "in_review",
          claimed_by_admin_user_id: 1,
        },
      });
    if (path === "/api/tournaments/ctc/playoffs/review-submissions") {
      accepted =
        action === "submit" &&
        JSON.stringify(route.request().postDataJSON().match) === JSON.stringify(preview);
      return route.fulfill({ json: { receipt: "queued", status: "pending" } });
    }
    const destination =
      action === "accept" ? "review-submissions/pending/accept" : "matches/commit";
    if (
      path === (correcting ? correctionPath : `/api/admin/tournaments/ctc/playoffs/${destination}`)
    ) {
      if (correcting) {
        expect(route.request().method()).toBe("PATCH");
        expect(route.request().postDataJSON()).toMatchObject({
          expected_source_fingerprint: "accepted-hash",
          reason: "Official ruling",
        });
      }
      if (action === "accept")
        expect(route.request().postDataJSON().submitted_fingerprint).toBe("submitted-hash");
      expect(route.request().postDataJSON().match).toEqual(preview);
      expect(route.request().postDataJSON().approved_new_entries).toEqual(
        additions.map((entry) => entry.key)
      );
      accepted = route.request().postDataJSON().expected_preview_fingerprint === "fixture-hash";
      return route.fulfill({
        json: {
          archive_status: "complete",
          match_id: 8,
          message: correcting
            ? "Match updated successfully."
            : "Match committed and archived successfully.",
          archive_path: "tournaments/9/result.json",
          additions: [logRow],
          match: {
            ...draftMatchScorecard(route.request().postDataJSON().match),
            review_notes: "Saved scorecard needs review.",
          },
        },
      });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto(
    correcting
      ? "/json-editor?league=ctc&event=playoffs&correct_result=8"
      : `/json-editor?league=ctc&event=playoffs&round=R1&pairing=Q-A${action === "accept" ? "&review_submission=pending" : ""}`
  );
  if (correcting) {
    await expect(page.getByRole("heading", { name: "Edit Match 8" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Exit edit mode" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Upload JSON" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Paste JSON" })).toHaveCount(0);
    await expect(
      page.locator("header").getByRole("button", { name: "Clear", exact: true })
    ).toHaveCount(0);
    await page.getByLabel("Correction reason").fill("Official ruling");
    await page.getByLabel("Review Notes").fill("Revised scorecard");
  }
  const reviewName = correcting ? "Review Changes" : "Review & Upload";
  const validation = page.getByRole("region", { name: "Validation" });
  await expect(validation).toContainText("0 errors / 0 warnings");
  const entry = page.getByRole("combobox", { name: "Result entry", exact: true });
  await entry.selectOption("mutual_tie");
  await expect(validation).toContainText("Playoffs require a winner");
  await entry.selectOption("free_win");
  await expect(validation).not.toContainText("Playoffs require a winner");
  await entry.selectOption("played");
  const track = page.getByLabel("Race 1 track", { exact: true });
  await track.fill("Unknown circuit");
  await expect(validation).toContainText("missing from the host track catalog");
  await expect(page.locator("header").getByRole("button", { name: reviewName })).toBeDisabled();
  await track.fill("Sample");
  await expect(validation).toContainText("0 errors / 0 warnings");
  await page.locator("header").getByRole("button", { name: reviewName }).click();
  if (correcting) await page.getByText("Continue to final preview").click();
  if (additions.length) {
    const popup = page.getByRole("dialog", { name: "Review New Database Entries" });
    const proceed = popup.getByRole("button", { name: "Continue to preview" });
    await expect(proceed).toBeDisabled();
    expect(preview).toBeNull();
    await popup.getByRole("button", { name: "Create player", exact: true }).click();
    await proceed.click();
  }
  await expect(page.getByRole("heading", { name: "Match Table Preview" })).toBeVisible();
  const feed = page.getByRole("log", { name: "Database activity" });
  if (action === "submit") {
    await expect(feed).toHaveCount(0);
    expect(feeds.size).toBe(0);
  } else {
    await expect(feed).toContainText("Previous Cup result");
    expect([...feeds]).toEqual(["/api/admin/tournaments/ctc/playoffs/database-additions"]);
    await expect(feed).not.toContainText(logRow.summary);
  }
  await expect(page.getByText("tournaments/9/result.json")).toBeVisible();
  expect(accepted).toBe(false);
  expect(preview).toMatchObject({
    tournament: identity,
    races_played: 20,
    tracks: Array(20).fill("Sample"),
  });
  for (const key of [
    "league",
    "season",
    "division",
    "week",
    "match_number",
    "match_type",
    "score_source",
  ])
    expect(preview).not.toHaveProperty(key);
  expect(preview).toHaveProperty(
    "teams.Red.players.1234-5678-0000.gp_scores",
    Array.from({ length: 5 }, () => [15, 15, 15, 15])
  );
  const label = {
    correct: "Save match changes",
    accept: "Accept reviewed match",
    upload: "Confirm upload",
    submit: "Submit for admin review",
  }[action];
  if (action === "submit") {
    await page.getByLabel("Review Notes").fill("Edited after preview");
    await expect(page.getByRole("heading", { name: "Match Table Preview" })).toHaveCount(0);
    await page.locator("header").getByRole("button", { name: "Review & Upload" }).click();
    await expect(page.getByRole("heading", { name: "Match Table Preview" })).toBeVisible();
    expect(preview).toMatchObject({ review_notes: "Edited after preview" });
  }
  if (action === "upload") {
    await entry.selectOption("free_win");
    await page.getByRole("combobox", { name: "Free-win recipient" }).selectOption("Blue");
    await expect(page.getByRole("heading", { name: "Match Table Preview" })).toHaveCount(0);
    await page.locator("header").getByRole("button", { name: "Review & Upload" }).click();
    await expect(page.getByRole("heading", { name: "Match Table Preview" })).toBeVisible();
    expect(preview).toMatchObject({
      result_type: "free_win",
      races_played: 0,
      tracks: [],
      tournament: identity,
      teams: { Red: { players: {}, total_score: 0 }, Blue: { players: {}, total_score: 150 } },
    });
    expect(preview).not.toHaveProperty("match_type");
  }
  const accept = page.getByRole("button", { name: label, exact: true });
  page.once("dialog", (dialog) => dialog.dismiss());
  await accept.click();
  expect(accepted).toBe(false);
  page.once("dialog", (dialog) => dialog.accept());
  await accept.click();
  await expect.poll(() => accepted).toBe(true);
  if (action !== "submit") {
    await expect(validation).toContainText("Saved scorecard needs review.");
    await expect(validation).not.toContainText("Ready to review");
    const status = page.getByRole("status", { name: "Saved match" });
    await expect(status).toContainText("Match ID 8");
    await expect(status).not.toContainText(logRow.summary);
    await expect(feed.getByText(logRow.summary, { exact: true })).toHaveCount(1);
    await expect(feed).toContainText("Previous Cup result");
    await expect(page.getByRole("link", { name: "Select next game" })).toHaveCount(
      correcting ? 0 : 1
    );
  }
  if (correcting) {
    await expect(page.getByText("Match updated successfully.", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Return to Database Management" })).toHaveAttribute(
      "href",
      "/admin/database?league=ctc&tournament=playoffs"
    );
    await expect(page.getByRole("link", { name: "Edit this match again" })).toHaveCount(1);
    return;
  }
  await expect(
    page.getByText(
      action === "submit"
        ? "Submitted for administrator review."
        : "Match committed and archived successfully.",
      { exact: true }
    )
  ).toBeVisible();
}

test("published events reuse home, standings and schedule across mobile navigation and history", async ({
  page,
}) => {
  const card = {
    name: "Island Cup",
    host: "ctc",
    slug: "islands",
    accent: "#468ee1",
    id: 11,
    status: "in progress",
  };
  const root = "/api/tournaments/ctc";
  const analytics = `${root}/islands/analytics`;
  await page.route(`**${analytics}/teams/80/overview?*`, (route) =>
    route.fulfill({
      json: {
        identity: {
          name: "Island East",
          display_name: "Island East",
          tag: "East",
          current_entries: [],
          appearances: [],
          logo_url: "/images/team-placeholder.svg",
        },
        scope: { match_set: "all" },
        record: { wins: 1, losses: 0, ties: 0 },
        metrics: {
          matches: 1,
          races: 12,
          win_rate: 100,
          average_final_score: 400,
          average_differential: 68,
          best_win: 68,
          total_penalties: 0,
          penalties_per_match: 0,
        },
        score_trend: [],
        recent_matches: [
          {
            match_id: 44,
            match_team_id: 22,
            label: "Island East vs Island West",
            team_tag: "East",
            season: "Island Cup",
            division: "total",
            score: 400,
            opponent_score: 332,
            differential: 68,
            result: "win",
            opponents: [{ team_id: 90, tag: "West" }],
          },
        ],
      },
    })
  );
  const teams = [
    { id: 8, team_id: 80, name: "Island East", tag: "East" },
    { id: 9, team_id: 90, name: "Island West", tag: "West" },
  ];
  await page.route(`**${analytics}/team-scopes?*`, (route) =>
    route.fulfill({
      json: teams.map((t) => ({
        team_id: t.team_id,
        league: "ctc",
        canonical_name: t.name,
        clan_tag: t.tag,
      })),
    })
  );
  const matches = [
    {
      key: "G",
      id: 44,
      number: 1,
      scores: { 8: 400, 9: 332 },
      penalties: {},
      standings: { 8: 3, 9: 0 },
      count: 12,
    },
  ];
  const view = {
    ...card,
    points: { win: 5, draw: 3, bonus: 2, threshold: 15 },
    teams,
    matches,
    qualifiers: 2,
    table: teams.map((t, i) => ({
      team_season_entry_id: t.id,
      name: t.name,
      played: 1,
      rank: i + 1,
      wins: 1 - i,
      ties: 0,
      losses: i,
      points_for: 400,
      points_against: 332,
      point_differential: 68,
      standings_points: 3,
      bonus_points: 0,
      head_to_head_differential: 0,
    })),
    rounds: {
      QF: { name: "Quarterfinals", best_of: 3 },
      SF: { name: "Semifinals", best_of: 3 },
      R1: { name: "Final", best_of: 3 },
    },
    series: [
      ...[
        ["QF", 2],
        ["QF", 4],
        ["SF", 1],
        ["SF", 2],
      ].map(([round, position]) => ({
        key: `${round}-${position}`,
        round,
        position,
        teams: [null, null],
        sources: ["S3", "S6"],
        wins: [0, 0],
        remaining: 3,
      })),
      {
        key: "F",
        round: "R1",
        position: 1,
        teams: [null, null],
        sources: ["S1", "S2"],
        wins: [0, 0],
        remaining: 3,
      },
    ],
    fixtures: [{ home: 8, away: 9, key: "G", meeting: 1 }],
    byes: [],
    seeds: [8, 9],
    zone: "UTC",
    calendar: {},
  };
  await page.route(`**${root}`, (route) => route.fulfill({ json: [card] }));
  await page.route(`**${root}/islands`, (route) => route.fulfill({ json: view }));
  const leaderboard = [
    {
      player_id: 99,
      name: "Coral",
      team_id: 8,
      team_season_entry_id: 8,
      team_tag: "East",
      runner_eligible: true,
      runner_gp_average: 36.67,
      runner_points: 110,
      team_status: "active",
      bagger_points: 0,
      bagger_races: 0,
      bagger_gps_played: 0,
      bagger_gp_average: null,
      bagger_eligible: false,
      team_gps: 3,
      runner_gps_played: 3,
      runner_races: 12,
      team_races: 12,
    },
  ];
  await page.route(`**${root}/islands/stats?*`, (route) =>
    route.fulfill({
      json: {
        leaderboard,
        players: [
          {
            team: 8,
            id: 99,
            name: "Coral",
            points: 110,
            races: 12,
            teamRaces: 12,
            role: "runner",
            eligible: true,
            average: 36.67,
          },
        ],
        races: [
          {
            match: 44,
            number: 1,
            trackId: 1,
            track: "Island Circuit",
            players: [{ team: 8, id: 99, name: "Coral", points: 10 }],
          },
        ],
      },
    })
  );
  await page.route(`**${root}/islands/audit?*`, (route) =>
    route.fulfill({
      json: {
        player: leaderboard[0],
        team_races: 12,
        team_gps: 3,
        required_gps: 2,
        required_races: 8,
        dominant_role: "runner",
        role_history: { runner: 12, bagger: 0 },
        flagged_races: 0,
        unknown_role_races: 0,
        reconciled: true,
        matches: [],
      },
    })
  );
  await page.goto("/?league=ctc");
  await page.getByRole("link", { name: /Island Cup/ }).click();
  await expect(page.getByRole("heading", { name: /Island Cup Statistics/ })).toBeVisible();
  await page.route(`**${root}/islands/entry`, (route) =>
    route.fulfill({
      json: {
        id: card.id,
        host: card.host,
        event: card.slug,
        name: card.name,
        revision: 3,
        teams: teams.map((t) => ({ ...t, team_id: t.id })),
        slots: [
          {
            key: "G",
            teams: [8, 9],
            round: "round_robin",
            number: 1,
            blocked: null,
            pairing_id: 3,
            roster: [],
          },
        ],
      },
    })
  );
  const settings = page.getByRole("button", { name: "Settings", exact: true });
  const panel = page.getByRole("region", { name: "Site settings" });
  await settings.click();
  await panel.getByRole("button", { name: "Pause slideshow" }).click();
  await panel.getByRole("button", { name: "Next image" }).click();
  await panel.getByRole("button", { name: "Play music" }).click();
  const audio = page.locator("audio");
  await expect(audio).toHaveJSProperty("paused", false);
  const image = page.locator(".league-page-fallback img");
  const originalImage = await image.elementHandle();
  const player = await audio.elementHandle();
  const checkSession = async () => {
    await expect(settings.locator(".league-accent-text")).toHaveCSS("color", "rgb(70, 142, 225)");
    expect(await originalImage?.evaluate((el) => el.isConnected)).toBe(true);
    expect(await player?.evaluate((el) => el.isConnected)).toBe(true);
    await expect(audio).toHaveJSProperty("paused", false);
    await settings.click();
    await expect(panel.getByRole("button", { name: "Resume slideshow" })).toBeVisible();
    await page.keyboard.press("Escape");
  };
  await page.keyboard.press("Escape");
  await page.locator('main a[href^="/json-editor?"]').first().click();
  await expect(page.getByRole("heading", { name: "Match JSON Editor" })).toBeVisible();
  await checkSession();
  const back = page.getByRole("link", { name: "Back", exact: true });
  await expect(back).toHaveAttribute("href", /league=ctc&tournament=islands/);
  await back.click();
  await expect(page.getByRole("heading", { name: /Island Cup Statistics/ })).toBeVisible();
  await checkSession();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Match JSON Editor" })).toBeVisible();
  await checkSession();
  await page.reload();
  await page.getByRole("button", { name: "Pages", exact: true }).click();
  const links = page.getByRole("navigation", { name: "Page navigation" }).getByRole("link");
  await expect(links.first()).toBeVisible();
  for (const link of await links.all()) {
    const url = new URL(await link.evaluate((el) => (el as HTMLAnchorElement).href));
    expect(url.searchParams.get("league")).toBe("ctc");
    expect(url.searchParams.get("tournament") ?? url.searchParams.get("event")).toBe("islands");
  }
  await page.locator('nav a[href^="/standings?"]').first().click();
  await expect(page.getByText("Playoff Bracket", { exact: true })).toBeVisible();
  await expect(
    page.getByText("5 for a win · 3 for a tie · 2 for a loss by 15 or fewer")
  ).toBeVisible();
  await expect(page.getByRole("paragraph").filter({ hasText: /^Playoffs$/ })).toBeVisible();
  await expect(page.getByText(/Seed 1 · Group Table/i)).toBeVisible();
  await expect(page.getByText(/League Table/i)).toHaveCount(0);
  for (const round of ["Quarterfinals", "Semifinals"]) {
    for (const letter of ["A", "B"])
      await expect(page.getByText(`${round} ${letter}`, { exact: true })).toBeVisible();
  }
  const finalCard = page
    .locator("article")
    .filter({ has: page.getByText("Final", { exact: true }) });
  await expect(finalCard).toHaveClass(/border-white\/10/);
  view.series[view.series.length - 1].teams = [8, 9];
  view.points.bonus = 0;
  await page.reload();
  await expect(finalCard).toHaveClass(/league-accent-border/);
  await expect(page.getByText("5 for a win · 3 for a tie · 0 for a loss")).toBeVisible();

  await expect(page.getByText("Group Table", { exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Round", exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const titleBox = await page.getByRole("heading", { name: "Player GP Average" }).boundingBox();
  const filterBox = await page.getByRole("combobox", { name: "Round", exact: true }).boundingBox();
  if (!titleBox || !filterBox) throw new Error("Missing leaderboard controls");
  expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(filterBox.x);
  expect(
    Math.abs(titleBox.y + titleBox.height / 2 - filterBox.y - filterBox.height / 2)
  ).toBeLessThan(2);
  await expect(
    page.getByRole("combobox", { name: "Round", exact: true }).locator("option:checked")
  ).toHaveText("Group stage");
  await page.getByRole("combobox", { name: "Round", exact: true }).selectOption("total");
  const auditCall = page.waitForRequest((r) => r.url().includes("/islands/audit?"));
  await page.getByRole("link", { name: "Audit", exact: true }).click();
  expect(new URL((await auditCall).url()).searchParams.get("round")).toBe("total");
  await expect(page.getByRole("heading", { name: "Coral", exact: true })).toBeVisible();
  const changedAudit = page.waitForRequest(
    (r) =>
      r.url().includes("/islands/audit?") && new URL(r.url()).searchParams.get("round") === "SF"
  );
  await page.getByRole("combobox", { name: "Round", exact: true }).selectOption("SF");
  await changedAudit;
  await expect(page).toHaveURL(/round=SF/);
  await page.getByRole("combobox", { name: "Round", exact: true }).selectOption("total");
  await page.getByRole("link", { name: "Back to standings" }).click();
  await expect(page).toHaveURL(/standings.*round=total.*tournament=islands/);
  await page.getByRole("link", { name: /Coral/ }).first().click();
  await expect(page).toHaveURL(/players\/99.*tournament=islands/);
  await page.goBack();
  await expect(page.getByRole("combobox", { name: "Round", exact: true })).toHaveValue("total");

  await page.getByRole("link", { name: "Island East" }).first().click();
  await expect(page).toHaveURL(/teams\/80.*tournament=islands/);
  await expect(page.getByRole("link", { name: "Island East vs Island West" })).toHaveAttribute(
    "href",
    /tournament=islands/
  );
  await page.goBack();
  teams[0].name = "Island East International Racing";
  teams[1].name = "WestCoastChampionshipRacingClub";
  view.zone = "America/New_York";
  Object.assign(view.calendar, {
    "QF-2": { start: "2027-12-28T19:00:00+00:00", games: {} },
    G: { start: "2027-07-24T19:30:00+00:00", games: {} },
  });
  await page.getByRole("link", { name: "Schedule", exact: true }).click();
  await expect(page.getByText(/All times in America\/New_York/)).toBeVisible();
  await expect(page.getByText(/America\/New_York/)).toHaveCount(1);
  const kickoff = page.getByText(/Dec 28.*2:00.*PM$/).first();
  const quarterfinals = page.getByRole("region", { name: "Quarterfinals" });
  await expect(quarterfinals.getByText(/Dec 28.*2:00.*PM$/)).toBeVisible();
  expect(
    await quarterfinals.evaluate((card) => {
      const [, home, away] = card.querySelectorAll("thead th");
      const center = (element: Element) =>
        element.getBoundingClientRect().left + element.getBoundingClientRect().width / 2;
      // Phones scroll within the table; desktop tables fill the card.
      const table = card.querySelector("table");
      if (!table) throw new Error("Missing schedule table");
      return Math.abs((center(home) + center(away)) / 2 - center(table));
    })
  ).toBeLessThan(1);
  await expect(kickoff).toBeVisible();
  expect(
    await kickoff.evaluate((time) => {
      const cell = time.closest("th");
      if (!cell) return false;
      const range = document.createRange();
      range.selectNodeContents(cell);
      const lines = Array.from(range.getClientRects());
      return lines.every(
        (rect) =>
          rect.right <= cell.getBoundingClientRect().right &&
          rect.bottom >= lines[0].top &&
          rect.top <= lines[0].bottom
      );
    })
  ).toBe(true);
  await expect(page.getByRole("heading", { name: "Group stage" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Quarterfinals", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Grand Finals", exact: true })).toBeVisible();
  await expect(page.getByTitle("If necessary", { exact: true })).toHaveCount(5);
  await expect(
    page.getByRole("region", { name: "Grand Finals", exact: true }).getByText(/M3\*/)
  ).toBeVisible();
  const groupRow = page.getByRole("region", { name: "Group stage" }).locator("tbody tr").first();
  const gap = await groupRow.evaluate((row) => {
    const [home, away] = row.querySelectorAll("td");
    const bounds = (cell: Element) => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      return range.getBoundingClientRect();
    };
    return bounds(away).left - bounds(home).right;
  });
  expect(gap).toBeGreaterThanOrEqual(39);
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("Missing browser viewport");
  for (const width of [1440, 1372, 1280, 1024, 768]) {
    await page.setViewportSize({ width, height: viewport.height });
    const overflow = await page.locator("section:has(table)").evaluateAll((cards) =>
      cards
        .flatMap((card) => [
          card,
          ...card.querySelectorAll("table, td, th, table > *"),
          ...card.querySelectorAll("div:has(> table)"),
        ])
        .filter(
          (element) =>
            element.scrollWidth > element.clientWidth + 1 ||
            element.scrollHeight > element.clientHeight + 1
        )
        .map((element) => element.tagName)
    );
    expect(overflow, `Overflow at ${width}px`).toEqual([]);
  }
  await page.setViewportSize(viewport);
  const scheduleRound = page.getByRole("combobox", { name: "Round", exact: true });
  await scheduleRound.selectOption({ label: "Grand Finals" });
  await expect(page.getByRole("heading", { name: "Group stage" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Grand Finals" })).toBeVisible();
  await scheduleRound.selectOption({ label: "All rounds" });
  await expect(page.getByRole("heading", { name: "Group stage" })).toBeVisible();
  const homeExit = page.getByRole("link", { name: "Exit tournament mode" });
  await expect(homeExit).toHaveCSS("background-color", /color\(srgb .* \/ 0\.28\)/);
  await expect(homeExit).toHaveCSS("border-top-color", "rgb(70, 142, 225)");
  await expect(homeExit).toHaveCSS("color", "rgb(255, 255, 255)");
  await homeExit.click();
  await expect(page).toHaveURL(/\/?\?league=ctc$/);
  await page.goBack();
  await expect(page.getByRole("link", { name: "Exit tournament mode" })).toBeVisible();

  const rounds: string[] = [];
  await page.route(`**${analytics}/track-analytics?*`, (route) => {
    const args = new URL(route.request().url()).searchParams;
    expect(args.has("season") || args.has("division") || args.has("match_set")).toBe(false);
    const round = args.get("round") ?? "";
    rounds.push(round);
    return route.fulfill({
      json: {
        scope: { team_name: null },
        definitions: { even_margin: 5, blowout_margin: 20, standout_min_races: 3 },
        summary: {
          races: round === "total" ? 12 : 0,
          tracks: 0,
          teams: 0,
          most_played: null,
          widest_average: null,
          closest_average: null,
        },
        standouts: { strengths: [], struggles: [] },
        tracks: [],
      },
    });
  });
  await page.goto("/tracks?league=ctc&tournament=islands");
  await expect(page.getByText("Races analyzed", { exact: true })).toBeVisible();
  await expect(page.getByText("No races are available for this scope.")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Season" })).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Division" })).toHaveCount(0);
  await page.getByRole("combobox", { name: "Round", exact: true }).selectOption("SF");
  await expect.poll(() => rounds.at(-1)).toBe("SF");
  await expect(page).toHaveURL(/tournament=islands/);
  await page.route(`**${analytics}/player-directory?*`, (route) =>
    route.fulfill({ json: [{ player_id: 99, name: "Coral", teams: [] }] })
  );
  await page.goto("/stats?league=ctc&tournament=islands&round=SF");
  await expect(page.getByRole("option", { name: "Coral" })).toBeAttached();
  await expect(page.getByRole("combobox", { name: "Round" })).toHaveValue("SF");
  await expect(page.getByRole("group", { name: "Match set" })).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: /race level data/i })).toBeVisible();
  await page.route(`**${analytics}/teams?*`, (route) => route.fulfill({ json: ["East", "West"] }));
  await page.route(`**${analytics}/top-team-tracks?*`, (route) =>
    route.fulfill({ json: [{ track: "Island Circuit", average: 9, races: 12 }] })
  );
  await page.route(`**${analytics}/top-team-players?*`, (route) => route.fulfill({ json: [] }));
  await page.goto("/top-team-players?league=ctc&tournament=islands&round=SF");
  await expect(page.getByRole("link", { name: /Open team roster dashboard/ })).toHaveAttribute(
    "href",
    /tournament=islands.*round=SF/
  );
  await expect(page.getByText("Island Circuit", { exact: true })).toBeVisible();
  await page.goto("/best-matchups?league=ctc&tournament=islands&round=SF");
  await expect(page.getByRole("combobox", { name: "Round", exact: true })).toHaveValue("SF");
  await expect(page.getByRole("option", { name: "East", exact: true })).toHaveCount(2);
  await page.goto("/teams?league=ctc&tournament=islands&round=SF");
  await expect(page.locator('main a[href^="/teams/80?"]').first()).toHaveAttribute(
    "href",
    /tournament=islands.*round=SF/
  );
  await page.goto("/players?league=ctc&tournament=islands&round=SF");
  await expect(page.locator('main a[href^="/players/99?"]').first()).toHaveAttribute(
    "href",
    /tournament=islands.*round=SF/
  );
});

test("unpublished events and mixed selections recover without falling back to league results", async ({
  page,
}) => {
  const calls: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) calls.push(url.pathname);
  });
  await page.route("**/api/tournaments/ctc/private", (route) =>
    route.fulfill({ status: 404, json: { error: "Not published" } })
  );
  await page.goto("/standings?league=ctc&tournament=private");
  await expect(page.getByRole("alert")).toContainText(/unavailable/);
  await page.goto("/standings?league=ctc&tournament=private&season=s2");
  await expect(page.getByRole("alert")).toContainText(/unavailable/);
  expect(calls.filter((path) => path === "/api/standings")).toEqual([]);
  await expect(page.getByRole("link", { name: /Return to/ })).toHaveAttribute(
    "href",
    "/?league=ctc"
  );
});

test("league schedule keeps regular weeks and fills semifinal seeds only when all fixtures finish", async ({
  page,
}) => {
  const teams = Array.from({ length: 4 }, (_, i) => ({
    id: i + 1,
    name: `Seeded Club ${i + 1}`,
    tag: `T${i}`,
    status: "active",
  }));
  const schedule = {
    league: "ctc",
    season: "s2",
    division: "d1",
    teams,
    complete: true,
    schedule: {
      format: "paired",
      weeks: [
        {
          start_date: null,
          byes: [],
          fixtures: [{ id: "game", number: 1, teams: [1, 2], sides_known: true }],
        },
      ],
    },
  };
  let done = false;
  const series = [1, 2].map((number) => ({
    playoff_series_id: number,
    stage: "semifinals",
    label: `Semifinals Series ${number}`,
    best_of: number === 1 ? 5 : 3,
    status: number === 1 ? "in_progress" : "complete",
    participants: [number, 5 - number].map((id, side) => ({
      team_season_entry_id: id,
      wins: side ? 0 : 2,
    })),
    matches: [1, 2].map((n) => ({
      series_match_number: n,
      match_id: number * 10 + n,
      label: `Match ${n}`,
      teams: [
        { team_season_entry_id: number, score: 401 },
        { team_season_entry_id: 5 - number, score: 331 },
      ],
    })),
  }));
  let started = false;
  await page.route("**/api/seasons?*", (route) =>
    route.fulfill({ json: [{ season: "s2", name: "Season 2" }] })
  );
  await page.route("**/api/divisions?*", (route) =>
    route.fulfill({ json: [{ division: "d1", name: "Division 1" }] })
  );
  await page.route("**/api/standings?*", (route) =>
    route.fulfill({
      json: {
        playoffs: { series: started ? series : [] },
        playoff_qualification: {
          team_count: 4,
          seeds: teams.map((t) => ({ seed: t.id, team_season_entry_id: t.id })),
        },
      },
    })
  );
  await page.route("**/api/schedule?*", (route) =>
    route.fulfill({
      json: {
        ...schedule,
        results: done
          ? { game: { id: 42, type: "played", scores: { 1: 401, 2: 331 }, adjusted: false } }
          : {},
      },
    })
  );
  await page.goto("/standings/schedule?league=ctc&season=s2&division=d1");
  const semifinal = page.getByRole("region", { name: "Semifinals" });
  await expect(semifinal.locator("td").getByText("TBD", { exact: true })).toHaveCount(12);
  await expect(semifinal.locator("tbody tr")).toHaveCount(6);
  await expect(semifinal.getByTitle("If necessary")).toHaveCount(2);
  done = true;
  await page.reload();
  const home = semifinal.locator("tbody tr td:first-of-type");
  await expect(home).toHaveText(["T0", "T3", "T0", "T1", "T2", "T1"]);
  await page
    .locator("label")
    .filter({ hasText: /^names$/i })
    .click();
  await expect(semifinal.getByText("Seeded Club 4")).toHaveCount(3);
  await expect(
    page
      .getByRole("region", { name: "Grand Finals" })
      .locator("td")
      .getByText("TBD", { exact: true })
  ).toHaveCount(6);
  await expect(page.getByRole("heading", { name: "Week 1" })).toBeVisible();

  started = true;
  await page.reload();
  await expect(semifinal.locator("tbody tr")).toHaveCount(7);
  await expect(semifinal.getByText(/M5\*/)).toBeVisible();
  await expect(semifinal.getByRole("link", { name: "401–331" })).toHaveCount(3);
  await expect(semifinal.getByRole("link", { name: "331–401" })).toHaveCount(1);
  await expect(semifinal.getByTitle("If necessary")).toHaveCount(2);

  const fixtures = schedule.schedule.weeks[0].fixtures;
  for (let number = 2; number <= 11; number++) {
    fixtures.push({ ...fixtures[0], id: `game-${number}`, number });
  }
  await page.reload();
  const toggle = page.getByLabel("Paginate long cards");
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  const first = page.getByRole("region", { name: "Week 1 (1/2)" });
  await expect(first.locator("tbody tr")).toHaveCount(10);
  const second = page.getByRole("region", { name: "Week 1 (2/2)" });
  await expect(second.locator("tbody tr")).toHaveCount(1);
  await page.getByLabel("Paginate long cards").check();
  await expect(second).toHaveCount(0);
  const week = page.getByRole("region", { name: "Week 1", exact: true });
  await expect(week.getByText("Page 1 of 2")).toBeVisible();
  await week.getByRole("button", { name: "Next Week 1 page" }).click();
  await expect(week.getByText("M11", { exact: true })).toBeVisible();
  await expect(week.getByText("Page 2 of 2")).toBeVisible();
  await week.getByRole("button", { name: "Previous Week 1 page" }).click();
  await expect(week.locator("tbody tr")).toHaveCount(10);
});

test("the full regular season label fits beside the player GP heading", async ({ page }) => {
  await page.route("**/api/seasons?*", (route) =>
    route.fulfill({ json: [{ season: "s2", name: "Season 2" }] })
  );
  await page.route("**/api/divisions?*", (route) =>
    route.fulfill({ json: [{ division: "d1", name: "Division 1" }] })
  );

  await page.route("**/api/standings?*", (r) =>
    r.fulfill({
      json: {
        league: "ctc",
        season: "s2",
        division: "d1",
        standings: [],
        conferences: [],
        conference_config: { enabled: false, valid: true },
        matches: [],
        leaderboard: [],
        playoffs: { series: [] },
        playoff_qualification: { team_count: null, seeds: [] },
      },
    })
  );
  await page.goto("/standings?league=ctc&season=s2&division=d1");
  const roundFilter = page.getByRole("combobox", { name: "Round", exact: true });
  await expect(roundFilter).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const overflow = await roundFilter.evaluate((select: HTMLSelectElement) => {
    const style = getComputedStyle(select);
    const canvas = document.createElement("canvas").getContext("2d");
    if (!canvas) throw new Error("Text measurement unavailable");
    canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return (
      canvas.measureText(select.selectedOptions[0].text).width +
      parseFloat(style.paddingLeft) +
      parseFloat(style.paddingRight) -
      select.clientWidth
    );
  });
  expect(overflow).toBeLessThanOrEqual(0);
  const round = await roundFilter.boundingBox();
  const audit = await page.getByRole("link", { name: "Audit", exact: true }).boundingBox();
  const eligible = await page.getByRole("button", { name: "Eligible players" }).boundingBox();
  const running = await page.getByRole("button", { name: "Running points" }).boundingBox();
  if (!round || !audit || !eligible || !running) throw new Error("Missing leaderboard controls");
  const inline = running.x > eligible.x;
  if (inline) expect(Math.abs(eligible.y - running.y)).toBeLessThan(1);
  const upper = inline ? round : eligible;
  const above = audit.y - (upper.y + upper.height);
  const below = running.y - (audit.y + audit.height);
  expect(Math.min(above, below)).toBeGreaterThan(0);
  expect(Math.abs(above - below)).toBeLessThan(3);
});
