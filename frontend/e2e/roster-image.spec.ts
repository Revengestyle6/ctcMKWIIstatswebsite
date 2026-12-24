import { expect, test } from "@playwright/test";

test("extracts a Wiimmfi image into the editable roster review", async ({ page }) => {
  const rows = [
    { friendCode: "0079-1058-5685", miiName: "GAMT★Lion" },
    { friendCode: "0392-5738-3057", miiName: "bey  Δάφνη" },
  ];
  let attempts = 0;
  const pendingImage = Promise.withResolvers<void>();
  const releaseImage = Promise.withResolvers<void>();
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    switch (new URL(request.url()).pathname) {
      case "/api/auth/session":
        return route.fulfill({ json: { authenticated: true, admin: { role: "admin" } } });
      case "/api/admin/roster-image": {
        if (request.method() === "GET") return route.fulfill({ json: { enabled: true } });
        const body = request.postDataBuffer()?.toString("utf8") ?? "";
        expect(body).toContain('name="image"; filename="roster.jpg"');
        expect(body).not.toContain('name="roomSize"');
        expect(body).not.toContain('name="roster"');
        attempts++;
        if (attempts === 3) {
          pendingImage.resolve();
          await releaseImage.promise;
        }
        return route.fulfill({ json: { rows: attempts === 1 ? [] : [...rows, rows[0]] } });
      }
      default:
        return route.fulfill({ json: [] });
    }
  });
  await page.goto("/json-editor?league=ctc");
  const panel = page.getByRole("region", { name: "Extract roster" });
  await page.getByRole("button", { name: "Extract roster", exact: true }).click();
  const textOption = panel.getByRole("region", { name: "Paste text" });
  const imageOption = panel.getByRole("region", { name: "Upload an image" });
  await expect(textOption).toContainText("Table Bot VR listing");
  await expect(imageOption).toContainText("friend code and Mii name columns");
  const [textBox, imageBox] = await Promise.all([
    textOption.boundingBox(),
    imageOption.boundingBox(),
  ]);
  if (!textBox || !imageBox) throw new Error("Both roster options must be visible");
  if ((page.viewportSize()?.width ?? 0) >= 768) {
    expect(textBox.y).toBe(imageBox.y);
    expect(imageBox.x + imageBox.width).toBeLessThan(textBox.x);
  } else {
    expect(textBox.x).toBe(imageBox.x);
    expect(imageBox.y + imageBox.height).toBeLessThan(textBox.y);
  }
  const uploader = imageOption.getByRole("region", { name: "Image extraction for roster" });
  await expect(uploader.getByLabel("Choose roster image")).toBeVisible();
  const image = await page.evaluate((players) => {
    const canvas = document.createElement("canvas");
    canvas.width = 400;
    canvas.height = 100;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable");
    context.fillStyle = "#eee";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#113";
    context.font = "16px Arial";
    context.fillText("friend code", 12, 20);
    context.fillText("Mii name", 230, 20);
    players.forEach(({ friendCode, miiName }, index) => {
      context.fillText(friendCode, 12, 45 + 25 * index);
      context.fillText(miiName, 230, 45 + 25 * index);
    });
    return canvas.toDataURL("image/png").split(",")[1];
  }, rows);
  const imageFile = {
    name: "wiimmfi.png",
    mimeType: "image/png",
    buffer: Buffer.from(image, "base64"),
  };
  await uploader.getByLabel("Choose roster image").setInputFiles(imageFile);
  await uploader.getByRole("button", { name: "Run Extraction" }).click();
  await expect(uploader.getByRole("alert")).toContainText("No complete player rows found.");
  await uploader.getByRole("button", { name: "Retry extraction" }).click();
  await expect(panel.getByText("Duplicate rows skipped (1)", { exact: true })).toBeVisible();
  const [reviewStatus, cancelButton] = await Promise.all([
    panel.getByRole("status").filter({ hasText: "Review the suggested teams" }).boundingBox(),
    panel.getByRole("button", { name: "Cancel", exact: true }).boundingBox(),
  ]);
  if (!reviewStatus || !cancelButton)
    throw new Error("The roster review and Cancel must be visible");
  expect(reviewStatus.y).toBe(cancelButton.y);
  expect(reviewStatus.x).toBeLessThan(cancelButton.x);
  const rosterText = textOption.getByRole("textbox", { name: "Roster text" });
  const transcribed = [
    "friend code\tMii name",
    ...[...rows, rows[0]].map(({ friendCode, miiName }) => `${friendCode}\t${miiName}`),
  ].join("\n");
  await expect(rosterText).toHaveValue(transcribed);
  const corrected = transcribed.replace("0392-5738-3057", "0392-5738-3058");
  await uploader.getByLabel("Choose roster image").setInputFiles(imageFile);
  await uploader.getByRole("button", { name: "Run Extraction" }).click();
  try {
    await pendingImage.promise;
    await rosterText.fill(corrected);
    await textOption.getByRole("button", { name: "Read roster", exact: true }).click();
  } finally {
    releaseImage.resolve();
  }
  await expect(uploader.getByRole("button", { name: "Run Extraction" })).toBeDisabled();
  await expect(rosterText).toHaveValue(corrected);
  await panel.getByRole("textbox", { name: "TeamA tag" }).fill("GAMT");
  await panel.getByRole("textbox", { name: "TeamB tag" }).fill("bey");
  await panel.getByRole("button", { name: "Add 2 players", exact: true }).click();
  await expect(
    page.locator('[data-player-key="TeamA::0079-1058-5685"]').getByLabel("Mii name")
  ).toHaveValue("GAMT★Lion");
  await expect(
    page.locator('[data-player-key="TeamB::0392-5738-3058"]').getByLabel("Mii name")
  ).toHaveValue("bey  Δάφνη");
});
