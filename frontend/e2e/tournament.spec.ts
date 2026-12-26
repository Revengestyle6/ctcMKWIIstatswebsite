import { expect, test } from "@playwright/test";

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
    expect(data.config.times[key].start).toBe("2027-07-23T15:30");
    if (data.action === "publish") expect(data.review).toBe("reviewed");
    const publish = data.action === "publish";
    return route.fulfill({
      json: {
        ...preview,
        revision: publish ? 4 : 3,
        config: data.config,
        review: "reviewed",
        published_revision: publish ? 4 : null,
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
  await panel.getByLabel("R1-1 start", { exact: true }).fill("2027-07-23T15:30");
  await click("Review");
  await expect(panel.getByRole("button", { name: "Publish draw" })).toBeDisabled();
  await click("Update preview");
  await expect(panel.getByRole("status")).toHaveText(/Preview updated/);
  await click("Calendar");
  await expect(panel.locator("time").first()).toHaveText(/12:30.PM PDT/);
  await click("Review");
  page.once("dialog", (dialog) => dialog.accept());
  await click("Publish draw");
  await expect(panel.getByText(/Published revision 4/i)).toBeVisible();
  await click("Bracket");
  await expect(panel.getByRole("spinbutton").first()).toBeDisabled();
  expect(
    await panel.evaluate((element) => element.scrollWidth - element.clientWidth)
  ).toBeLessThanOrEqual(1);
});

test("event editor isolates slots across navigation and history", async ({ page }) => {
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    if (!url.pathname.endsWith("/entry")) return route.fulfill({ json: [] });
    const event = url.pathname.split("/").at(-2);
    return route.fulfill({
      json: {
        id: event === "cup" ? 11 : 22,
        event,
        host: "gsc",
        revision: 2,
        teams: [1, 2].map((id) => ({ id, name: `Team ${id}`, tag: `T${id}`, players: [] })),
        slots: [1, 2].map((n) => ({
          key: `P${n}`,
          teams: [1, 2],
          round: "round_robin",
          number: n,
          blocked: null,
          pairing_id: n,
        })),
      },
    });
  });
  await page.goto("/json-editor?league=gsc&event=cup");
  await page.getByLabel("Pairing", { exact: true }).selectOption("P1");
  await expect(page.getByText("Validate preview", { exact: true })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.includes("cup")).length)
    )
    .toBe(1);
  await page.getByLabel("Pairing", { exact: true }).selectOption("P2");
  await expect
    .poll(() =>
      page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.includes("cup")).length)
    )
    .toBe(2);
  await page.goBack();
  await expect(page.getByLabel("Pairing", { exact: true })).toHaveValue("P1");
  await page.goto("/json-editor?league=gsc&event=second&pairing=P1");
  await expect
    .poll(() =>
      page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.includes("second")).length)
    )
    .toBe(1);
  await page.getByText("Exit tournament").click();
  await expect(page.getByText("Validate preview", { exact: true })).toHaveCount(0);
});

test("review editor keeps five GPs and submits only the previewed fixture", async ({ page }) => {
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
  await page.addInitScript(
    (match) => sessionStorage.setItem("event-review:pending", JSON.stringify(match)),
    {
      teams,
      tournament: identity,
      tracks: Array(20).fill("Sample"),
      format: "5v5",
      races_played: 20,
      match_label: "Cup Quarterfinal",
    }
  );
  let preview: Record<string, unknown> | null = null;
  let accepted = false;
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/entry"))
      return route.fulfill({
        json: {
          host: "ctc",
          event: "playoffs",
          revision: 8,
          id: 9,
          teams: [],
          slots: [{ ...identity, teams: [3, 8], blocked: null }],
        },
      });
    if (path.endsWith("/matches/preview")) {
      preview = route.request().postDataJSON().match;
      return route.fulfill({ json: { preview: { fingerprint: "fixture-hash", warnings: [] } } });
    }
    if (path.endsWith("/auth/session"))
      return route.fulfill({
        json: { authenticated: true, admin: { role: "owner", admin_user_id: 1 } },
      });
    if (path.endsWith("/pending/accept")) {
      accepted = route.request().postDataJSON().expected_preview_fingerprint === "fixture-hash";
      return route.fulfill({ json: { archive_status: "complete" } });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto(
    "/json-editor?league=ctc&event=playoffs&round=R1&pairing=Q-A&review_submission=pending"
  );
  await page.getByText("Validate preview", { exact: true }).click();
  await expect(page.getByText("Preview validated.", { exact: true })).toBeVisible();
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
  await page.getByText("Accept result", { exact: true }).click();
  await expect.poll(() => accepted).toBe(true);
});
