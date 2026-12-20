import { expect, type Locator, type Page, test } from "@playwright/test";
import { seriousViolations, settled } from "../support/axe";
import { signInAsNewUser } from "../support/sign-in";

// The commitment ledger (Phase 7 WP4): the sample account histories (accounts.v1) loaded, one of
// their commitments accepted in the inbox and found in /commitments; marked kept by keyboard and
// undone, from u and from the toast; the account page's open commitments and its link to the
// ledger filtered to the account; axe in both themes; the whole path by keyboard; and the header's
// menu below 640 px. The samples have no review, so every commitment waits in the inbox first.
test.skip(
  Boolean(process.env.BASE_URL),
  "Signs in with the local dev server's printed magic link.",
);
// next dev compiles each page, route, and server action on first use.
test.setTimeout(300_000);
// UTC, so the days are the same on every machine. A click that can't happen fails in a minute.
test.use({ timezoneId: "UTC", actionTimeout: 60_000 });

const cold = { timeout: 60_000 };
const PRICING = "Send Acmi Dynamics the updated pricing";

/** Waits until the page has hydrated: the server writes times in UTC and says so. */
async function hydrated(page: Page): Promise<void> {
  await expect(page.locator("time").filter({ hasText: / UTC$/ })).toHaveCount(0, cold);
}

/** axe in both themes, leaving the page in the light one. */
async function expectNoViolations(page: Page, state: string): Promise<void> {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await settled(page);
    expect(await seriousViolations(page), `${state} (${colorScheme})`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "light" });
}

/** next dev's corner badge, which a build doesn't have, kept out of screenshots. */
const NO_DEV_BADGE = "nextjs-portal { display: none !important; }";

/** A screenshot of the whole page from the top, two frames on, with nothing moving. */
async function fullPageShot(page: Page, path: string): Promise<void> {
  await page.addStyleTag({ content: NO_DEV_BADGE });
  await page.evaluate(async () => {
    window.scrollTo(0, 0);
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  await settled(page);
  await page.screenshot({ path, fullPage: true, animations: "disabled" });
}

/**
 * A screenshot of `locator` with 16 px of the page around it, scrolled to the middle of the
 * viewport and laid out.
 */
async function sectionShot(page: Page, locator: Locator, path: string): Promise<void> {
  await page.addStyleTag({ content: NO_DEV_BADGE });
  await locator.evaluate(async (element) => {
    element.scrollIntoView({ block: "center" });
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  await settled(page);
  const box = await locator.boundingBox();
  if (!box) throw new Error("The section isn't on the page.");
  const viewport = page.viewportSize() ?? { width: 1280, height: 900 };
  const x = Math.max(0, box.x - 16);
  const y = Math.max(0, box.y - 16);
  await page.screenshot({
    path,
    animations: "disabled",
    clip: {
      x,
      y,
      width: Math.min(viewport.width - x, box.width + 32),
      height: Math.min(viewport.height - y, box.height + 32),
    },
  });
}

/** Sets the viewport `width` px wide, and checks the page doesn't scroll sideways there. */
async function expectNoSidewaysScroll(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 812 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    width,
  );
}

function toasts(page: Page): Locator {
  return page.getByRole("region", { name: "Notifications" });
}

function row(page: Page, text: string): Locator {
  return page.getByRole("article", { name: text, exact: true });
}

/**
 * Waits until every change the ledger made has reached the route, before the page goes: the first
 * compiles the route under next dev, which can take a while on a cold server.
 */
async function changesSent(page: Page): Promise<void> {
  await expect(page.locator("[data-slot=ledger]")).toHaveAttribute("data-sending", "0", cold);
}

/** Signs up, loads the sample account histories, and accepts Acme's pricing commitment. */
async function acceptPricing(page: Page): Promise<void> {
  await signInAsNewUser(page);

  // Before any review: nothing promised yet, and the way to the inbox.
  await page.goto("/commitments");
  await expect(page.getByRole("heading", { level: 1, name: "Commitments" })).toBeVisible(cold);
  await expect(page.getByRole("heading", { name: "Nothing promised yet" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open the inbox" })).toHaveAttribute(
    "href",
    "/inbox",
  );

  await page.goto("/accounts");
  await expect(page.getByRole("heading", { level: 1, name: "Accounts" })).toBeVisible(cold);
  await page.getByRole("button", { name: "Load sample account histories" }).click();
  await expect(toasts(page)).toContainText("Loaded 21 sample debriefs on 4 accounts.", cold);

  await page.goto("/inbox");
  await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible(cold);
  await hydrated(page);
  const card = page
    .getByRole("article", { name: /^Commitment · Acme Dynamics/ })
    .filter({ hasText: PRICING });
  await card.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(card).toHaveCount(0, cold);
  // The review reaches the route before the page goes (the first compiles it).
  await expect(page.locator("[data-inbox]")).toHaveAttribute("data-sending", "0", cold);
}

test("accepts a commitment in the inbox, then marks it kept by keyboard and undoes it", async ({
  page,
}, info) => {
  await acceptPricing(page);

  // In the ledger: Mine, with the kept rate above it.
  await page.goto("/commitments");
  await hydrated(page);
  await expect(page.getByRole("tab", { name: "Mine 1 open", selected: true })).toBeVisible();
  const pricing = row(page, PRICING);
  await expect(pricing).toBeVisible();
  await expect(pricing).toContainText("Acme Dynamics");
  await expect(pricing.locator("time")).toHaveAttribute("datetime", "2026-11-20");
  await expect(pricing.getByRole("link", { name: "Acme Dynamics" })).toHaveAttribute(
    "href",
    /^\/accounts\/[0-9a-f-]{36}$/,
  );
  await expect(pricing).toContainText("“the updated pricing”");
  const rates = page.locator("[data-slot=kept-rate]");
  await expect(rates).toContainText("It needs 3 kept or missed, due in the last 90 days.");
  await expectNoViolations(page, "the ledger");

  // Its words, opened and closed by keyboard.
  const words = pricing.getByRole("button", { name: "Show what was said" });
  await words.focus();
  await page.keyboard.press("Enter");
  await expect(pricing.getByRole("button", { name: "Hide what was said" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(pricing.locator("blockquote")).toContainText(
    "I promised Acmi Dynamics the updated pricing by the end of the week.",
  );
  await expectNoViolations(page, "the ledger with the words open");
  await page.keyboard.press("Enter");

  // x marks it kept: it leaves for Done, focus moves to "Everything's done", one message says so.
  await pricing.focus();
  await page.keyboard.press("x");
  await expect(pricing).toHaveCount(0);
  const allDone = page.getByRole("heading", { name: "Everything’s done" });
  await expect(allDone).toBeFocused();
  await expect(toasts(page)).toContainText(`Marked kept: ${PRICING}`);
  await expect(page.getByRole("tab", { name: "Mine 0 open" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Done/ })).toHaveAttribute(
    "aria-expanded",
    "false",
  );

  // u undoes it: the row is back and focused.
  await page.keyboard.press("u");
  await expect(pricing).toBeFocused();
  await expect(toasts(page)).toContainText(`Reopened: ${PRICING}`);

  // m marks it missed; the toast's Undo puts it back too.
  await page.keyboard.press("m");
  await expect(pricing).toHaveCount(0);
  await expect(toasts(page)).toContainText(`Marked missed: ${PRICING}`);
  // (The earlier toasts may still be leaving.)
  await toasts(page)
    .getByRole("dialog", { name: `Marked missed: ${PRICING}` })
    .getByRole("button", { name: "Undo" })
    .click();
  await expect(pricing).toBeFocused();
  await changesSent(page);

  // The server kept up: after a reload it's open; marked kept by its button, it stays in Done.
  await page.reload();
  await hydrated(page);
  await expect(row(page, PRICING)).toBeVisible();
  await row(page, PRICING)
    .getByRole("button", { name: /^Mark kept/ })
    .click();
  await expect(toasts(page)).toContainText(`Marked kept: ${PRICING}`);
  await changesSent(page);
  await page.reload();
  await hydrated(page);
  await expect(page.getByRole("heading", { name: "Everything’s done" })).toBeVisible();
  const done = page.getByRole("button", { name: /^Done/ });
  await done.click();
  await expect(done).toHaveAttribute("aria-expanded", "true");
  const kept = row(page, PRICING);
  await expect(kept).toContainText("Kept");
  await expect(kept.getByRole("button", { name: "Reopen" })).toBeVisible();
  // Due 2026-11-20, within the last 90 days: one kept counts, not yet enough for a rate.
  await expect(rates).toContainText("1 of the 3 kept or missed it needs");
  await expectNoViolations(page, "the ledger with Done open");

  // Reopened, for the screenshots: one open row, the kept rate, and the tabs.
  await kept.getByRole("button", { name: "Reopen" }).click();
  await expect(page.getByRole("tab", { name: "Mine 1 open" })).toBeVisible();
  await changesSent(page);
  await page.reload();
  await hydrated(page);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1280, height: 900 });
    await fullPageShot(page, info.outputPath(`commitments-desktop-${colorScheme}.png`));
    await expectNoSidewaysScroll(page, 360);
    await expectNoSidewaysScroll(page, 375);
    await fullPageShot(page, info.outputPath(`commitments-375-${colorScheme}.png`));
  }
  await expectNoViolations(page, "the ledger at 375 px");
});

test("lists an account's open commitments and links to the ledger filtered to it", async ({
  page,
}, info) => {
  await acceptPricing(page);
  await page.goto("/accounts");
  await page.getByRole("link", { name: /^Acme Dynamics ?,/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Acme Dynamics" })).toBeVisible(cold);
  await hydrated(page);
  const accountPath = new URL(page.url()).pathname;
  const accountId = accountPath.split("/").at(-1) ?? "";

  const section = page.getByRole("region", { name: "Commitments" });
  await expect(section.getByRole("listitem")).toHaveCount(1);
  await expect(section).toContainText(PRICING);
  await expect(section).toContainText("Yours · with Acmi Dynamics");
  await expect(section).toContainText("Overdue");
  await expect(section.locator("time")).toHaveAttribute("datetime", "2026-11-20");
  const link = section.getByRole("link", { name: "See all in Commitments" });
  await expect(link).toHaveAttribute("href", `/commitments?account=${accountId}`);
  await expectNoViolations(page, "an account page with a commitment");

  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    for (const [size, width, height] of [
      ["desktop", 1280, 900],
      ["375", 375, 812],
    ] as const) {
      await page.setViewportSize({ width, height });
      await sectionShot(
        page,
        section,
        info.outputPath(`account-commitments-${size}-${colorScheme}.png`),
      );
    }
  }
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 1280, height: 900 });

  // The link opens the ledger filtered to Acme, All of its commitments, with the way back.
  await link.click();
  await expect(page).toHaveURL(`/commitments?account=${accountId}`);
  await hydrated(page);
  await expect(page.locator("[data-slot=ledger-filter]")).toContainText(
    "Showing commitments on Acme Dynamics.",
  );
  await expect(row(page, PRICING)).toBeVisible();
  await page.getByRole("link", { name: "Show all" }).click();
  await expect(page).toHaveURL("/commitments");
  await expect(page.locator("[data-slot=ledger-filter]")).toHaveCount(0);

  // An account the workspace doesn't hold: all of them, and a note saying so.
  await page.goto("/commitments?account=00000000-0000-4000-8000-000000000000");
  await expect(page.getByRole("note")).toContainText("That account isn’t in your workspace");
  await expect(row(page, PRICING)).toBeVisible();
});

test("works from the keyboard alone, with the header's menu below 640 px", async ({ page }) => {
  await acceptPricing(page);
  await page.setViewportSize({ width: 360, height: 800 });

  // Below 640 px the header holds Inbox and Capture; the menu holds the rest, Accounts included.
  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(nav.getByRole("link", { name: "Accounts" })).toBeHidden();
  const menu = nav.getByRole("button", { name: "More pages" });
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  const box = await menu.boundingBox();
  expect(box?.width).toBeGreaterThanOrEqual(24);
  expect(box?.height).toBeGreaterThanOrEqual(24);
  await menu.focus();
  await page.keyboard.press("Enter");
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await expect(nav.getByRole("link", { name: "Home" })).toBeFocused();
  for (const name of ["Accounts", "Commitments", "Replay demo"]) {
    await expect(nav.getByRole("link", { name })).toBeVisible();
  }
  await expectNoViolations(page, "the header's menu at 360 px");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expect(menu).toBeFocused();

  // Into the menu, down to Commitments, and Enter.
  await page.keyboard.press("Enter");
  await expect(nav.getByRole("link", { name: "Home" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(nav.getByRole("link", { name: "Commitments" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/commitments", cold);
  await expect(page.getByRole("heading", { level: 1, name: "Commitments" })).toBeVisible(cold);
  await hydrated(page);
  await expect(menu).toHaveAttribute("aria-expanded", "false");

  // Tab reaches the tabs, then the list's one row in the tab order.
  const pricing = row(page, PRICING);
  for (let presses = 0; presses < 30; presses++) {
    if (await pricing.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(pricing).toBeFocused();
  // The row's actions are one toolbar: Tab enters it, arrows move, Enter presses.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  const markKept = pricing.getByRole("button", { name: /^Mark kept/ });
  for (let presses = 0; presses < 5; presses++) {
    if (await markKept.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(markKept).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(pricing.getByRole("button", { name: /^Missed/ })).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Everything’s done" })).toBeFocused();
  await page.keyboard.press("u");
  await expect(pricing).toBeFocused();

  // The tabs: arrows move between them, and the list follows.
  const theirs = page.getByRole("tab", { name: "Theirs 0 open" });
  await page.getByRole("tab", { name: "Mine 1 open" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(theirs).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(theirs).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("heading", { name: "Nothing promised yet" })).toBeVisible();
  await expect(page).toHaveURL("/commitments?tab=theirs");
  await expectNoViolations(page, "Theirs, empty, at 360 px");

  // With single-key shortcuts off (Settings → Review), x does nothing.
  await changesSent(page);
  await page.evaluate(() => localStorage.setItem("earshot.inbox.shortcuts", "off"));
  await page.goto("/commitments");
  await hydrated(page);
  await row(page, PRICING).focus();
  await page.keyboard.press("x");
  await expect(row(page, PRICING)).toBeVisible();
  await expect(page.getByRole("tab", { name: "Mine 1 open" })).toBeVisible();
});
