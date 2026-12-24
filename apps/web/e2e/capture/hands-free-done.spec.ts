import type { Page } from "@playwright/test";
import { seriousViolations } from "../support/axe";
import { expect, test } from "../support/test";
import { captureStatus, openFakeCapture, transcript, waitUntilReady } from "./support";

const microphone = (page: Page) => page.getByRole("button", { name: "Microphone" });

test.setTimeout(180_000);

test("hands-free asks when the rep says that's everything, stops listening, and leaves the end to them", async ({
  page,
}) => {
  // Eval debrief d018: three things to propose, then "That's everything."
  const start = await openFakeCapture(page, "&script=d018");
  await start.click();
  await waitUntilReady(page);
  await page.keyboard.press("h");

  const prompt = page.getByRole("region", { name: "All done?" });
  const status = page.locator("main [data-slot=all-done-status]");
  await expect(status).toBeEmpty();
  await expect(prompt).toBeVisible({ timeout: 60_000 });
  await expect(transcript(page).locator("p").last()).toHaveText("That's everything.");
  await expect(status).toContainText("All done?");
  // It never takes the focus from whatever the rep is on.
  expect(await prompt.evaluate((node) => node.contains(document.activeElement))).toBe(false);

  // A little quiet later the microphone is off, and the debrief is still open.
  await expect(prompt).toContainText("Earshot stopped listening", { timeout: 30_000 });
  await expect(status).toContainText("Press Space to keep listening");
  await expect(captureStatus(page)).toHaveText("Not listening");
  await expect(prompt.getByRole("button", { name: "End debrief" })).toBeVisible();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    expect(await seriousViolations(page), colorScheme).toEqual([]);
  }

  // One key listens again, and quiet right after it asks nothing.
  await page.keyboard.press("Space");
  await expect(prompt).toBeHidden();
  await expect(status).toBeEmpty();
  await expect(captureStatus(page)).toHaveText(/^Hands-free|^Listening$/, { timeout: 20_000 });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Debrief ended" })).toBeVisible({
    timeout: 30_000,
  });
});

test("the docked bar offers the end too, and the prompt's button ends the debrief by keyboard", async ({
  page,
}) => {
  const start = await openFakeCapture(page, "&script=d018");
  await start.click();
  await waitUntilReady(page);
  await page.keyboard.press("h");
  await expect(transcript(page).locator("p").first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Home" }).click();

  const dock = page.getByRole("complementary", { name: "Debrief in progress" });
  await expect(dock).toContainText("All done? · Not listening", { timeout: 90_000 });
  await expect(dock.getByRole("button", { name: "Resume" })).toBeVisible();
  await dock.getByRole("link", { name: "Open" }).click();

  const end = page
    .getByRole("region", { name: "All done?" })
    .getByRole("button", { name: "End debrief" });
  await end.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Debrief ended" })).toBeVisible({
    timeout: 30_000,
  });
  // The button went away with the focus on it: the focus stayed in the capture controls.
  expect(await page.evaluate(() => document.activeElement?.hasAttribute("data-ptt"))).toBe(true);
});

test("the next debrief starts the way the last one was talked, says so before Start, and stops saying it listens at the end", async ({
  page,
}) => {
  const start = await openFakeCapture(page, "&script=d018");
  const hold = page.getByRole("radio", { name: "Hold to talk" });
  const handsFree = page.getByRole("radio", { name: "Hands-free" });
  await expect(hold).toBeChecked(); // a first visit
  await hold.focus();
  await page.keyboard.press("ArrowRight");
  await expect(handsFree).toBeChecked();
  await expect(handsFree).toHaveAccessibleDescription("Earshot listens from the moment you start.");
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    expect(await seriousViolations(page), colorScheme).toEqual([]);
  }

  await start.click();
  await expect(microphone(page)).toHaveAccessibleDescription(/^Hands-free: listening/, {
    timeout: 30_000,
  });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Debrief ended" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(captureStatus(page)).toHaveText("Microphone off");
  await expect(microphone(page)).toHaveAccessibleDescription("Not listening");
  await expect(page.getByText("Hands-free: listening")).toHaveCount(0);

  await page.reload();
  await expect(handsFree).toBeChecked({ timeout: 30_000 });
});

test("with storage blocked, the start screen offers hold to talk and still takes the other choice", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get: () => {
        throw new DOMException("blocked", "SecurityError");
      },
    });
  });
  const start = await openFakeCapture(page, "&script=d018");
  const handsFree = page.getByRole("radio", { name: "Hands-free" });
  await expect(page.getByRole("radio", { name: "Hold to talk" })).toBeChecked();
  await page.getByText("Hands-free", { exact: true }).click();
  await expect(handsFree).toBeChecked();
  await expect(start).toBeEnabled();
});
