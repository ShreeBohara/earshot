import { expect, type Locator, type Page, test } from "@playwright/test";
import { seriousViolations, settled } from "../support/axe";
import { signInAsNewUser } from "../support/sign-in";

// The account pages (Phase 7 WP3): the sample account histories (accounts.v1) from the accounts
// list's empty state; the list, searched as you type; an account's header, with where each value
// came from (a debrief approved in the inbox and synced, a change made in the CRM, or the CRM as
// Earshot read it) and a changed value's history; its timeline, with "Load older"; and the reader
// on the development-only scripted model (`?model=scripted`): a cited turn shown and
// highlighted, an abstention, and no question box without a key. axe in both themes on both
// pages, and the whole path by keyboard.
test.skip(
  Boolean(process.env.BASE_URL),
  "Signs in with the local dev server's printed magic link.",
);
// next dev compiles each page, route, and server action on first use, and the reader's chunk on
// the first question; a synced approval can take a minute.
test.setTimeout(300_000);
// The pages show times in the viewer's zone: UTC here, so the days are the same on every machine.
// A click that can't happen fails in a minute, not at the test's timeout.
test.use({ timezoneId: "UTC", actionTimeout: 60_000 });

const cold = { timeout: 60_000 };
const ACCOUNTS = 60;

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

/**
 * A screenshot of the whole page, once it has laid out at the viewport's size: from the top, two
 * frames on, with nothing moving. (Taken straight after a resize, Chromium can tile a stale frame.)
 */
async function fullPageShot(page: Page, path: string): Promise<void> {
  await page.evaluate(async () => {
    window.scrollTo(0, 0);
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  await settled(page);
  await page.screenshot({ path, fullPage: true, animations: "disabled" });
}

/** Sets the viewport `width` px wide, and checks the page doesn't scroll sideways there. */
async function expectNoSidewaysScroll(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 812 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    width,
  );
}

function rows(page: Page): Locator {
  return page.locator("[data-slot=account-row]");
}

/** Signs up a new user and loads the sample account histories from the empty accounts list. */
async function openAccountsWithSamples(page: Page): Promise<void> {
  await signInAsNewUser(page);
  await page.goto("/accounts");
  await expect(page.getByRole("heading", { level: 1, name: "Accounts" })).toBeVisible(cold);
  await expect(page.getByRole("heading", { name: "No accounts yet" })).toBeVisible();
  await page.getByRole("button", { name: "Load sample account histories" }).click();
  await expect(page.getByRole("region", { name: "Notifications" })).toContainText(
    "Loaded 21 sample debriefs on 4 accounts.",
    cold,
  );
  await expect(rows(page)).toHaveCount(ACCOUNTS, cold);
  await hydrated(page);
}

/** Opens Acme Dynamics from the list, `?model=scripted` if asked, and waits for hydration. */
async function openAcme(page: Page, query = ""): Promise<string> {
  await page.getByRole("link", { name: /^Acme Dynamics ?,/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Acme Dynamics" })).toBeVisible(cold);
  const url = new URL(page.url());
  if (query) await page.goto(`${url.pathname}${query}`);
  await hydrated(page);
  return url.pathname;
}

function dealField(page: Page, field: "stage" | "amount" | "closeDate"): Locator {
  return page.locator(`[data-slot=deal-field][data-field=${field}]`);
}

function debriefs(page: Page): Locator {
  return page.locator("[data-slot=timeline-debrief]");
}

test("lists, searches, and opens an account, with where its values came from and its timeline", async ({
  page,
}, info) => {
  await openAccountsWithSamples(page);

  // Most recent activity first: the four sample accounts, those their debriefs mention, then the
  // rest by name.
  await expect(rows(page).nth(0)).toContainText("Atlas Freight");
  await expect(rows(page).nth(1)).toContainText("Acme Dynamics");
  await expect(rows(page).nth(1)).toContainText("Appointment scheduled · $6,000");
  await expect(rows(page).nth(1)).toContainText("Feb 23, 2027");
  // Each row says what it shows, the column headings too. (The pauses are visually hidden, so
  // positioned, so the name may have a space before each.)
  await expect(rows(page).nth(1)).toHaveAccessibleName(
    /^Acme Dynamics ?, acme-dynamics\.example ?\. Open deal: Appointment scheduled · \$6,000 ?\. Last debrief Feb 23, 2027 ?\. 6 debriefs$/,
  );
  await expect(rows(page).nth(4)).toHaveAccessibleName(/\. 1 debrief$/);
  await expect(rows(page).nth(8)).toHaveAccessibleName(/\. No debriefs yet ?\.$/);
  const count = page.locator("[data-slot=accounts-count]");
  await expect(count).toHaveText(`${ACCOUNTS} accounts`);
  await expectNoViolations(page, "the accounts list");

  // Filters as you type, without moving what's above the list.
  const search = page.getByRole("searchbox", { name: "Search accounts" });
  const before = await search.boundingBox();
  await search.fill("acme");
  await expect(rows(page)).toHaveCount(1);
  await expect(count).toHaveText(`Showing 1 of ${ACCOUNTS} accounts`);
  await search.fill("acme-dynamics.example");
  await expect(rows(page)).toHaveCount(1);
  await search.fill("zebra paints");
  await expect(rows(page)).toHaveCount(0);
  await expect(page.locator("[data-slot=accounts-none]")).toHaveText(
    "No account matches “zebra paints”.",
  );
  expect(await search.boundingBox()).toEqual(before);
  await search.fill("");
  await expect(rows(page)).toHaveCount(ACCOUNTS);

  // The account before any review: every value as the CRM holds it.
  const path = await openAcme(page);
  const facts = page.locator("[data-slot=account-facts]");
  await expect(facts).toContainText("acme-dynamics.example");
  await expect(facts).toContainText("Manufacturing");
  await expect(facts).toContainText("Columbus");
  await expect(dealField(page, "stage")).toContainText("Appointment scheduled");
  await expect(dealField(page, "stage").locator("[data-slot=provenance]")).toHaveText(
    "from the CRM",
  );
  const people = page.getByRole("region", { name: "People" });
  await expect(people.getByRole("listitem")).toHaveCount(5);
  await expect(people).toContainText("Dana LeeGeneral Manager");
  await expect(people).toContainText("acme-dynamics.example");
  await expect(people).not.toContainText("@");
  // Nothing accepted yet, so nothing open (Phase 7 WP4 fills this; e2e/commitments/ covers it).
  await expect(page.locator("[data-slot=account-commitments]")).toContainText(
    "Nothing open on this account.",
  );

  // In the inbox: approve the Feb 23 debrief's deal update (stage and amount) and let it sync,
  // then change the amount in the CRM from the Jan 25 debrief's card.
  await page.goto("/inbox");
  await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible(cold);
  await hydrated(page);
  // "Akme" and "Acmi" in the transcripts: both cards say how the record was matched.
  const update = /^Deal update · Acme Dynamics - Expansion/;
  const feb23 = page
    .locator("[data-slot=session-group]")
    .filter({ hasText: "They want weekly check-ins during onboarding." });
  // The group's heading links the account's page.
  await expect(
    feb23.getByRole("heading", { level: 3 }).getByRole("link", { name: "Acme Dynamics" }),
  ).toHaveAttribute("href", path);
  await feb23
    .getByRole("article", { name: update })
    .getByRole("button", { name: "Accept", exact: true })
    .click();
  const reviewed = page
    .getByRole("region", { name: "Reviewed" })
    .locator("li[data-slot=reviewed]")
    .filter({ hasText: "Acme Dynamics - Expansion" });
  await expect(reviewed.getByText("Synced", { exact: true })).toBeVisible({ timeout: 65_000 });
  const jan25 = page
    .locator("[data-slot=session-group]")
    .filter({ hasText: "Their CFO wants to see the ROI model." });
  await jan25.getByRole("article", { name: update }).getByRole("button", { name: "More" }).click();
  await page
    .locator("[role=menu][data-open]")
    .getByRole("menuitem", { name: "Simulate a CRM change" })
    .click();
  await expect(page.getByRole("region", { name: "Notifications" })).toContainText(
    "in the demo CRM to $10,450",
    cold,
  );

  // Now: the stage from the debrief, the amount changed in the CRM since, the close date as read.
  await page.goto(path);
  await hydrated(page);
  await expect(dealField(page, "stage")).toContainText("Contract sent");
  await expect(dealField(page, "stage").locator("[data-slot=provenance]")).toHaveText(
    "from your debrief on Feb 23, 2027",
  );
  await expect(dealField(page, "amount")).toContainText("$10,450");
  await expect(dealField(page, "amount").locator("[data-slot=provenance]")).toHaveText(
    /^changed in the CRM on [A-Z][a-z]{2} \d{1,2}, \d{4}$/,
  );
  await expect(dealField(page, "closeDate")).toContainText("Jan 4, 2027");
  await expect(dealField(page, "closeDate").locator("[data-slot=provenance]")).toHaveText(
    "from the CRM",
  );
  await expect(dealField(page, "closeDate").getByRole("button")).toHaveCount(0);

  // The amount's history, newest first, behind its disclosure.
  const history = dealField(page, "amount").getByRole("button", { name: "Amount History (2)" });
  await expect(history).toHaveAttribute("aria-expanded", "false");
  await history.focus();
  await page.keyboard.press("Enter");
  await expect(history).toHaveAttribute("aria-expanded", "true");
  const changes = dealField(page, "amount").locator("[data-slot=field-history] li");
  await expect(changes).toHaveCount(2);
  await expect(changes.nth(0)).toContainText("$9,500 → $10,450");
  await expect(changes.nth(0)).toContainText("changed in the CRM on");
  await expect(changes.nth(1)).toContainText("$6,000 → $9,500");
  await expect(changes.nth(1)).toContainText("from your debrief on Feb 23, 2027");

  // The timeline: debriefs newest first, the approved update set apart, the CRM's changes.
  await expect(debriefs(page)).toHaveCount(5);
  const latest = debriefs(page).first();
  await expect(latest.getByRole("heading", { level: 3 })).toHaveText(
    "Feb 23, 2027, 7:10 pm:They want weekly check-ins during onboarding.",
  );
  const approved = latest.locator("[data-slot=timeline-proposal][data-decided=approved]");
  await expect(approved).toHaveCount(1);
  await expect(approved).toContainText("Deal update for Acme Dynamics - Expansion");
  await expect(approved).toContainText("Approved and synced");
  await expect(latest.locator("[data-slot=timeline-proposal][data-decided=pending]")).toHaveCount(
    4,
  );
  const crmChanges = page.locator("[data-slot=timeline-change]");
  await expect(crmChanges).toHaveCount(3);
  await expect(crmChanges.filter({ hasText: "Amount: $9,500 → $10,450" })).toContainText(
    "changed in the CRM",
  );
  await expect(
    crmChanges.filter({ hasText: "Stage: Appointment scheduled → Contract sent" }),
  ).toContainText("from your debrief on Feb 23, 2027");
  await expectNoViolations(page, "an account page");

  // Load older: the oldest debrief, and focus on it; no older ones after it.
  await page.getByRole("button", { name: "Load older" }).click();
  await expect(debriefs(page)).toHaveCount(6);
  await expect(debriefs(page).last()).toBeFocused();
  await expect(debriefs(page).last()).toContainText("Ping Preeya Nair over at Acme");
  await expect(page.getByRole("button", { name: "Load older" })).toHaveCount(0);

  // Screenshots, and no sideways scrolling at 375 px or at the narrowest supported, 360 px.
  await page.goto(path);
  await hydrated(page);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1280, height: 900 });
    await fullPageShot(page, info.outputPath(`account-desktop-${colorScheme}.png`));
    await expectNoSidewaysScroll(page, 360);
    await expectNoSidewaysScroll(page, 375);
    await fullPageShot(page, info.outputPath(`account-375-${colorScheme}.png`));
  }
  await expectNoViolations(page, "an account page at 375 px");
  await page.goto("/accounts");
  await hydrated(page);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1280, height: 900 });
    await fullPageShot(page, info.outputPath(`accounts-desktop-${colorScheme}.png`));
    await expectNoSidewaysScroll(page, 360);
    await expectNoSidewaysScroll(page, 375);
    await fullPageShot(page, info.outputPath(`accounts-375-${colorScheme}.png`));
  }
  await expectNoViolations(page, "the accounts list at 375 px");
});

test("asks about an account: a cited turn is shown and highlighted, an abstention says so", async ({
  page,
}, info) => {
  await openAccountsWithSamples(page);
  const path = await openAcme(page, "?model=scripted");
  const ask = page.getByRole("region", { name: "Ask about this account" });
  await expect(ask).toContainText("Answers with Scripted model (offline test double, no key).");
  const question = ask.getByRole("textbox", { name: "Question" });

  // A turn on the first page: its words, quoted; "Show in timeline" scrolls to it, focused.
  await question.fill("Do they want weekly check-ins during onboarding?");
  await question.press("Enter");
  const answer = ask.locator("[data-slot=account-answer]");
  await expect(answer).toHaveAttribute("data-kind", "answered", cold);
  await expect(answer).toContainText("they want weekly check-ins during onboarding");
  const citations = answer.locator("[data-slot=citation]");
  await expect(citations).toHaveCount(1);
  await expect(citations.first()).toContainText("Feb 23, 2027");
  await expectNoViolations(page, "an answer");
  await citations.first().getByRole("button", { name: "Show in timeline" }).click();
  const highlighted = page.locator("[data-slot=timeline-turn][data-highlighted=true]");
  await expect(highlighted).toHaveCount(1);
  await expect(highlighted).toContainText("they want weekly check-ins during onboarding");
  await expect(highlighted).toBeFocused();
  await expect(highlighted).toBeInViewport();
  const viewport = page.viewportSize();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    for (const [size, width, height] of [
      ["desktop", 1280, 900],
      ["375", 375, 812],
    ] as const) {
      await page.setViewportSize({ width, height });
      await fullPageShot(page, info.outputPath(`account-answer-${size}-${colorScheme}.png`));
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  if (viewport) await page.setViewportSize(viewport);

  // A turn on an older page, under reduced motion: the page loads it, then jumps there.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await question.fill("When is the migration plan due?");
  await question.press("Enter");
  await expect(answer).toContainText("Let's get the migration plan over to", cold);
  await expect(debriefs(page)).toHaveCount(5);
  await answer.getByRole("button", { name: "Show in timeline" }).click();
  await expect(debriefs(page)).toHaveCount(6);
  await expect(highlighted).toHaveCount(1);
  await expect(highlighted).toContainText("migration plan");
  await expect(highlighted).toBeFocused();
  await expect(highlighted).toBeInViewport();

  // What the debriefs don't say: Earshot says it can't find it, and quotes nothing.
  await question.fill("Which zebra paints violet murals?");
  await question.press("Enter");
  await expect(answer).toHaveAttribute("data-kind", "abstained", cold);
  await expect(answer).toContainText("Earshot can’t find this in your debriefs.");
  await expect(answer.locator("[data-slot=citation]")).toHaveCount(0);

  // Without a key on this device (and no scripted model): a line to Settings → Keys, no box.
  await page.goto(path);
  await hydrated(page);
  await expect(page.locator("[data-slot=ask-no-key]")).toHaveText(
    "Add a model key in Settings → Keys to ask questions about this account.",
  );
  await expect(page.getByRole("link", { name: "Settings → Keys" })).toHaveAttribute(
    "href",
    "/settings/keys",
  );
  await expect(page.getByRole("textbox", { name: "Question" })).toHaveCount(0);
  await expectNoViolations(page, "an account page without a key");
});

test("works from the keyboard alone, list to answer to timeline", async ({ page }) => {
  await openAccountsWithSamples(page);
  await page.goto("/accounts");
  await hydrated(page);

  // / jumps to the search; Tab reaches the first match; Enter opens it.
  await page.locator("body").press("/");
  const search = page.getByRole("searchbox", { name: "Search accounts" });
  await expect(search).toBeFocused();
  await page.keyboard.type("acme");
  await expect(rows(page)).toHaveCount(1);
  await page.keyboard.press("Tab");
  await expect(rows(page).first()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Acme Dynamics" })).toBeVisible(cold);
  await page.goto(`${new URL(page.url()).pathname}?model=scripted`);
  await hydrated(page);

  // / jumps to the question box; Enter asks; Tab reaches the citation; Enter shows the turn.
  await page.locator("body").press("/");
  const question = page.getByRole("textbox", { name: "Question" });
  await expect(question).toBeFocused();
  await page.keyboard.type("Do they want weekly check-ins during onboarding?");
  await page.keyboard.press("Enter");
  const show = page.getByRole("button", { name: "Show in timeline" });
  await expect(show).toBeVisible(cold);
  for (let presses = 0; presses < 5; presses++) {
    if (await show.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(show).toBeFocused();
  await page.keyboard.press("Enter");
  const highlighted = page.locator("[data-slot=timeline-turn][data-highlighted=true]");
  await expect(highlighted).toBeFocused();

  // Load older by keyboard: focus moves to the debrief it brought.
  const older = page.getByRole("button", { name: "Load older" });
  for (let presses = 0; presses < 40; presses++) {
    if (await older.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(older).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(debriefs(page)).toHaveCount(6);
  await expect(debriefs(page).last()).toBeFocused();

  // With single-key shortcuts off (Settings → Review), / types a slash and moves nothing.
  await page.evaluate(() => localStorage.setItem("earshot.inbox.shortcuts", "off"));
  await page.reload();
  await hydrated(page);
  await page.locator("body").press("/");
  await expect(page.getByRole("textbox", { name: "Question" })).not.toBeFocused();
});
