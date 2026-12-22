import { expect, test } from "@playwright/test";
import { seriousViolations } from "../support/axe";
import { signInAsNewUser } from "../support/sign-in";
import { cards, hydrated, reviewsSent, settled } from "./support";

// A card with no record, given one in the inbox (ADR-0035's and ADR-0038's amendments): the sample
// account histories hold a note whose record nobody quoted. The search finds the deal in the CRM's
// mirror, the pick links the card by the record's id, and only then does it accept.
test.setTimeout(240_000);

const cold = { timeout: 60_000 };

test("a card with no record is given one from the CRM, then accepted", async ({ page }) => {
  test.skip(
    Boolean(process.env.BASE_URL),
    "Signs in with the local dev server's printed magic link.",
  );
  await signInAsNewUser(page);
  await page.goto("/accounts");
  await page.getByRole("button", { name: "Load sample account histories" }).click(cold);
  await expect(page.getByRole("region", { name: "Notifications" })).toContainText(
    "Loaded 21 sample debriefs on 4 accounts.",
    cold,
  );
  await page.goto("/inbox");
  const note = cards(page).filter({ hasText: "weekly check-ins during onboarding" });
  await expect(note).toHaveCount(1, cold);
  await hydrated(page);
  const chooser = note.getByRole("group", { name: "Which record?" });
  await expect(chooser).toBeVisible();

  // Accept goes to the choices, not to a dead end.
  await note.focus();
  await page.keyboard.press("a");
  await expect(note).toContainText("Choose a record first, then accept.");
  expect(await chooser.evaluate((node) => node.contains(document.activeElement))).toBe(true);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await settled(page);
    expect(await seriousViolations(page), `choosing a record (${colorScheme})`).toEqual([]);
  }

  const search = chooser.getByRole("combobox", { name: "Search for a record" });
  await search.click();
  await search.fill("acme dynamics expansion");
  const option = page.getByRole("option", { name: /Acme Dynamics - Expansion/ });
  await expect(option).toBeVisible(cold);
  await page.keyboard.press("Enter");
  await expect(note.getByRole("heading")).toHaveText(/^Note · Acme Dynamics - Expansion/, cold);
  await expect(note).toBeFocused();
  await expect(chooser).toHaveCount(0);
  await page.keyboard.press("a");
  await expect(note).toHaveCount(0);
  await reviewsSent(page);
});
