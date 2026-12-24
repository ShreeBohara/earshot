import type { Page } from "@playwright/test";
import { seriousViolations, settled } from "../support/axe";
import { signInAsNewUser } from "../support/sign-in";
import { expect, test } from "../support/test";
import {
  captureStatus,
  proposalCards,
  sayWithSpace,
  tabTo,
  transcript,
  waitUntilReady,
} from "./support";

// The account a debrief is about, chosen before talking, and a record given to a card without one:
// - the start screen's picker by keyboard alone (recent accounts, a search, Enter), its choice in
//   `POST /api/sessions` as `selectedAccountId` and on screen during the debrief, and the cards
//   linked to that account's records. Eval script d001 says "Acme Dynamics" and "Dana Lee"; run on
//   Akme Dynamics, its note and its task are Akme's, which nothing but the choice decides;
// - "Start a debrief" on an account's page, with that account chosen;
// - a debrief on an account its script doesn't hold leaves the deal's card with no record: one
//   picked on the card links it, and it's accepted.
test.setTimeout(240_000);

const cold = { timeout: 60_000 };
const QUESTION = "Which account was this call with?";

/** A new user with the demo CRM. */
async function withDemoCrm(page: Page): Promise<void> {
  test.skip(Boolean(process.env.BASE_URL), "Fake mode exists only under next dev.");
  await signInAsNewUser(page);
  await page.getByRole("button", { name: "Load the demo CRM" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Loaded the demo CRM" })).toBeVisible(
    cold,
  );
}

/** Opens the capture screen in fake mode, ready to start. */
async function openCapture(page: Page, query = "") {
  await page.goto(`/capture?voice=fake${query}`);
  const start = page.getByRole("button", { name: "Start debrief" });
  await expect(start).toBeEnabled(cold);
  return start;
}

/** Fails on a serious axe violation in either theme, apart from the rule named in `except`. */
async function expectNoViolations(page: Page, state: string, except?: string): Promise<void> {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await settled(page);
    const found = (await seriousViolations(page)).filter((line) => !line.startsWith(`${except}:`));
    expect(found, `${state} (${colorScheme})`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "light" });
}

/** The id `POST /api/sessions` was sent, once the page starts a debrief. */
function sentAccount(page: Page): Promise<unknown> {
  return page
    .waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/sessions")
    .then((request) => (request.postDataJSON() as Record<string, unknown>).selectedAccountId);
}

test("an account chosen by keyboard is sent, shown, and what the cards link to", async ({
  page,
}) => {
  await withDemoCrm(page);
  const start = await openCapture(page, "&script=d001");
  const box = page.getByRole("combobox", { name: QUESTION });
  await tabTo(page, box);
  await page.keyboard.press("ArrowDown");
  await expect(page.getByText("Recent accounts")).toBeVisible(cold);
  await expect(page.getByRole("option")).toHaveCount(6);
  // While its list is open, Base UI hides the rest of the page from assistive tech but leaves it
  // focusable, which the rule flags. Tab closes the list first, so focus never lands there.
  await expectNoViolations(page, "the picker open", "aria-hidden-focus");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("option")).toHaveCount(0);
  await expect(page.locator("[aria-hidden=true]:focus, [aria-hidden=true] :focus")).toHaveCount(0);
  await page.keyboard.press("Shift+Tab");
  await expect(box).toBeFocused();
  await page.keyboard.type("akme");
  await expect(page.getByRole("option")).toHaveCount(1, cold);
  await page.keyboard.press("Enter");

  // The choice takes the box's place, with focus on its remove button; Enter there undoes it.
  const remove = page.getByRole("button", { name: "Remove Akme Dynamics" });
  await expect(remove).toBeFocused();
  await expectNoViolations(page, "an account chosen");
  await page.keyboard.press("Enter");
  await expect(box).toBeFocused();
  await page.keyboard.type("akme");
  await expect(page.getByRole("option")).toHaveCount(1, cold);
  await page.keyboard.press("Enter");
  await expect(remove).toBeFocused();

  const sent = sentAccount(page);
  await tabTo(page, start);
  await page.keyboard.press("Enter");
  expect(await sent).toMatch(/^[0-9a-f-]{36}$/);
  await waitUntilReady(page);
  await expect(page.locator("[data-slot=capture-account]")).toHaveText("Account: Akme Dynamics");

  await sayWithSpace(page);
  await expect(
    proposalCards(page).filter({
      has: page.getByRole("heading", { name: /^Note · Akme Dynamics/ }),
    }),
  ).toBeVisible({ timeout: 20_000 });

  // It stays in sight in the docked bar, away from the capture screen.
  await page.getByRole("link", { name: "Accounts" }).first().click();
  await expect(page.getByRole("complementary", { name: "Debrief in progress" })).toContainText(
    "Akme Dynamics",
    cold,
  );
});

test("an account's page starts a debrief with that account chosen", async ({ page }) => {
  await withDemoCrm(page);
  await page.goto("/accounts");
  await page
    .getByRole("link", { name: /Pier Logistics/ })
    .first()
    .click();
  await expect(page.getByRole("heading", { level: 1, name: "Pier Logistics" })).toBeVisible(cold);
  await page.getByRole("link", { name: "Start a debrief" }).click();
  await expect(page.getByRole("button", { name: "Remove Pier Logistics" })).toBeVisible(cold);
  expect(new URL(page.url()).pathname).toBe("/capture");
});

test("a card with no record is given one, then accepted", async ({ page }) => {
  await withDemoCrm(page);
  const start = await openCapture(page);
  await page.getByRole("combobox", { name: QUESTION }).fill("pier");
  await page.getByRole("option", { name: /Pier Logistics/ }).click(cold);
  await start.click();
  await waitUntilReady(page);
  for (let line = 1; line <= 3; line++) {
    await sayWithSpace(page);
    await expect(transcript(page).locator("p")).toHaveCount(line, { timeout: 20_000 });
  }

  // The script's records have no Pier Logistics, so "the deal" is nobody's.
  const deal = proposalCards(page).filter({
    has: page.getByRole("heading", { name: /^Deal update/ }),
  });
  await expect(deal).toBeVisible({ timeout: 20_000 });
  const original = await deal.getAttribute("data-proposal-id");
  const search = deal.getByRole("combobox", { name: "Search for a record" });
  await deal.focus();
  await page.keyboard.press("a");
  await expect(search).toBeFocused();
  await expect(deal).toContainText("Choose a record first, then accept.");
  await expectNoViolations(page, "a card with no record");
  await page.keyboard.type("acme");
  const option = page.getByRole("option", { name: /Acme Corp - Security Platform/ });
  await expect(option).toBeVisible(cold);
  await page.keyboard.press("Enter");

  // The linked card takes its place, focused; a accepts it.
  await expect
    .poll(() => deal.getAttribute("data-proposal-id"), { timeout: 20_000 })
    .not.toBe(original);
  await expect(deal.getByRole("heading")).toHaveText(/Acme Corp - Security Platform/);
  await expect(deal).toBeFocused();
  await expect(captureStatus(page)).toHaveText("Ready: hold to talk");
  await page.keyboard.press("a");
  await expect(deal).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Reviewed" })).toBeVisible();
});
