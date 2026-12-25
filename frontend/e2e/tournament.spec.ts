import { expect, test } from "@playwright/test";

test("a private field reloads by host and revision", async ({ page }) => {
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
  let revision = 0;
  let draft: Record<string, unknown> = {};
  await page.route("**/api/admin/tournaments/gsc/cup", (route) => {
    if (route.request().method() === "POST") {
      const payload = route.request().postDataJSON();
      expect(payload.revision).toBe(revision);
      expect(payload.entries[0].players).toEqual([5]);
      draft = { ...payload, slug: "cup", host: "gsc", revision: ++revision, status: "draft" };
    }
    return route.fulfill({ json: draft });
  });
  await page.goto("/admin/aliases?league=gsc");
  await page.getByRole("tab", { name: "Tournament Setup" }).click();
  const panel = page.getByRole("tabpanel", { name: "Tournament Setup" });
  await panel.getByLabel("Name", { exact: true }).fill("Cup");
  await panel.getByLabel("Slug").fill("cup");
  await panel.getByLabel("Add team").selectOption("2");
  await panel.getByLabel("Register player").selectOption("5");
  await panel.getByRole("button", { name: "Save draft" }).click();
  await expect(panel.getByRole("status")).toContainText("revision 1");
  await panel.getByLabel("Select draft").selectOption("");
  await expect(panel.getByLabel("Name", { exact: true })).toHaveValue("");
  await panel.getByLabel("Select draft").selectOption("cup");
  await expect(panel.getByLabel("Name", { exact: true })).toHaveValue("Cup");
  await panel.getByRole("button", { name: "Save draft" }).click();
  await expect(panel.getByRole("status")).toContainText("revision 2");
});
