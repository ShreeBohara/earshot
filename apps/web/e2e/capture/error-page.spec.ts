import { seriousViolations } from "../support/axe";
import { loseScripts } from "../support/scripts";
import { expect, test } from "../support/test";
import { LINES, openFakeCapture, proposalCards, sayWithSpace, waitUntilReady } from "./support";

test.setTimeout(180_000);

test("a page that breaks leaves the debrief running, and another try shows the page", async ({
  page,
}) => {
  const start = await openFakeCapture(page);
  // next dev lays its own report over a page that breaks.
  await page.addStyleTag({ content: "nextjs-portal { display: none }" });
  await start.click();
  await waitUntilReady(page);
  await sayWithSpace(page);
  await expect(proposalCards(page)).toHaveCount(1, { timeout: 20_000 });
  // Loading another page would end the debrief, so nothing here may do that.
  await page.evaluate(() => {
    (window as unknown as { __samePage: boolean }).__samePage = true;
  });

  const findScripts = await loseScripts(page);
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Accounts" })
    .click();
  const main = page.getByRole("main");
  const title = main.getByRole("heading", { level: 1 });
  await expect(title).toHaveText("Something went wrong", { timeout: 60_000 });
  await expect(page).toHaveURL(/\/accounts$/);
  // Nothing about the file that went missing.
  await expect(main).not.toContainText(/chunk|_next|localhost/i);

  // The debrief goes on, and Space still talks.
  const dock = page.getByRole("complementary", { name: "Debrief in progress" });
  await expect(dock).toContainText("1 proposal");
  await sayWithSpace(page);
  await expect(dock).toContainText(LINES[1], { timeout: 20_000 });
  expect(await seriousViolations(page)).toEqual([]);

  // Another try that fails too says so again, and leaves the keyboard where it was.
  const again = main.getByRole("button", { name: "Try again" });
  const first = await again.elementHandle();
  await again.click();
  await expect.poll(() => first?.evaluate((node) => node.isConnected)).toBe(false);
  await expect(again).toBeFocused({ timeout: 20_000 });

  await findScripts();
  await page.keyboard.press("Enter");
  await expect(title).toHaveText("Accounts", { timeout: 60_000 });
  await expect(dock).toContainText(LINES[1]);
  expect(
    await page.evaluate(() => (window as unknown as { __samePage?: boolean }).__samePage),
  ).toBe(true);
});
