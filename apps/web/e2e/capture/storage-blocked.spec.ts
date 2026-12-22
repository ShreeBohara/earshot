import { expect, test } from "@playwright/test";
import { openFakeCapture, proposalCards, sayWithSpace, waitUntilReady } from "./support";

// A browser that blocks site storage throws on reading `window.localStorage` itself. The tray reads
// the shortcuts switch and the end reads the recap lens, so both must fall back to their defaults
// (lib/evidence/setting.ts, `browserStorage`). The start screen's half is in hands-free-done.spec.ts.
test.setTimeout(180_000);

test("with storage blocked, a debrief starts, shows a card, is reviewed by key, and ends", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get: () => {
        throw new DOMException("blocked", "SecurityError");
      },
    });
  });
  const start = await openFakeCapture(page);
  await start.click();
  await waitUntilReady(page);

  await sayWithSpace(page);
  const card = proposalCards(page).first();
  await expect(card).toBeVisible({ timeout: 20_000 });

  // The review keys are on, their default, and the review lands.
  await card.focus();
  await page.keyboard.press("r");
  await expect(card).toHaveCount(0);
  const reviewed = page.getByRole("region", { name: "Reviewed" });
  await expect(reviewed.getByRole("listitem")).toHaveCount(1);
  await expect(reviewed).toContainText("Rejected");

  await page.getByRole("button", { name: /End debrief/ }).click();
  await expect(page.getByRole("heading", { name: "Debrief ended" })).toBeVisible({
    timeout: 20_000,
  });
  expect(errors).toEqual([]);
});
