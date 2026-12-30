import { expect, test } from "@playwright/test";

test("database manager opens archived results in the host tournament editor", async ({ page }) => {
  await page.route("**/api/**", (route) => {
    const { pathname } = new URL(route.request().url());
    switch (pathname) {
      case "/api/auth/session":
        return route.fulfill({
          json: {
            authenticated: true,
            admin: { admin_user_id: 1, role: "admin", email: "admin@example.com" },
          },
        });
      case "/api/admin/competition-setup":
        return route.fulfill({ json: { seasons: [], teams: [], entries: [] } });
      case "/api/tournaments/ctc":
        return route.fulfill({ json: [{ host: "ctc", slug: "cup", name: "Open Cup" }] });
      case "/api/tournaments/ctc/cup":
        return route.fulfill({ json: { host: "ctc", slug: "cup", name: "Open Cup" } });
      case "/api/admin/tournaments/ctc/cup/matches/42":
        return route.fulfill({ status: 400, json: { error: "Archive unavailable for match 42" } });
      case "/api/admin/tournaments/ctc/cup/matches":
        return route.fulfill({
          json: [
            { id: 42, label: "Final", archive: "complete" },
            { id: 41, label: "Semifinal", archive: "pending" },
          ],
        });
      case "/api/admin/matches":
        return route.fulfill({ json: [{ match_id: 12, league: "ctc", label: "League fixture" }] });
      default:
        return route.fulfill({ json: [] });
    }
  });

  await page.goto("/admin/database?league=ctc", { waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: "Match Data Management" }).click();
  const edit = page.getByRole("link", { name: "Edit", exact: true });
  await expect(edit).toHaveAttribute("href", "/json-editor?edit_match=12&league=ctc");
  await page.getByRole("combobox", { name: "Competition" }).selectOption("cup");
  await expect(page.getByText("Semifinal", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
  await expect(edit).toHaveAttribute("href", "/json-editor?league=ctc&event=cup&correct_result=42");
  await page.getByPlaceholder("Match label").fill("semi");
  await expect(edit).toHaveCount(0);
  await page.getByRole("combobox", { name: "Competition" }).selectOption("");
  await expect(edit).toHaveAttribute("href", "/json-editor?edit_match=12&league=ctc");
  await page.getByRole("combobox", { name: "Competition" }).selectOption("cup");
  await edit.click();
  await expect(page.getByText("Archive unavailable for match 42")).toBeVisible();
});
