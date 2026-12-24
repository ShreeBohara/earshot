import type { Page } from "@playwright/test";
import { seriousViolations } from "./support/axe";
import { live, loseScripts } from "./support/scripts";
import { expect, test } from "./support/test";

// What people see when there is no page, or when one breaks. It runs against `next dev` and a
// deployed copy (BASE_URL) alike. e2e/capture/error-page.spec.ts does the signed-in pages.

test.setTimeout(120_000);
const cold = { timeout: 60_000 };

test.beforeEach(async ({ page }) => {
  // next dev lays its own report over a page that breaks.
  await page.addInitScript(() => {
    const style = new CSSStyleSheet();
    style.replaceSync("nextjs-portal { display: none }");
    document.adoptedStyleSheets.push(style);
  });
});

/** axe in both themes, once each of them shows. */
async function expectReadable(page: Page): Promise<void> {
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const light = await background();
  expect(await seriousViolations(page), "light").toEqual([]);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(background).not.toBe(light);
  expect(await seriousViolations(page), "dark").toEqual([]);
  await page.emulateMedia({ colorScheme: "light" });
}

test("an address with nothing at it says so, with a way home", async ({ page }) => {
  const response = await page.goto("/no-such-page");
  expect(response?.status()).toBe(404);
  await expect(page).toHaveTitle("Page not found · Earshot");
  await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
  await expectReadable(page);
  await page.getByRole("link", { name: "Go to the home page" }).click();
  await expect(page.getByRole("link", { name: "Try the replay demo" })).toBeVisible(cold);
  await expect(page).toHaveURL("/");
});

test("a page that breaks says so, and another try loads it", async ({ page }) => {
  await page.goto("/");
  const demo = page.getByRole("link", { name: "Try the replay demo" });
  await live(demo);
  const findScripts = await loseScripts(page);
  await demo.click();
  const title = page.getByRole("heading", { level: 1, name: "Something went wrong" });
  await expect(title).toBeVisible(cold);
  await expect(page).toHaveURL("/demo");
  await expectReadable(page);
  await findScripts();
  await page.getByRole("link", { name: "Try again" }).click();
  await expect(page.getByRole("button", { name: "Play" })).toBeEnabled(cold);
  await expect(title).toBeHidden();
  await expect(page).toHaveURL("/demo");
});

test("when the frame around every page breaks, there is still a page to read", async ({ page }) => {
  // The theme switch lives in that frame, and asks the browser this as it starts. Only once: the
  // next load of the page is a healthy one.
  await page.addInitScript(() => {
    if (sessionStorage.getItem("broke")) return;
    sessionStorage.setItem("broke", "once");
    window.matchMedia = () => {
      throw new Error("made-up detail");
    };
  });
  await page.goto("/demo?from=test");
  await expect(page).toHaveTitle("Something went wrong · Earshot", cold);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Something went wrong");
  await expect(page.getByRole("main")).not.toContainText("made-up detail");
  await expect(page.getByRole("heading", { level: 1 })).toHaveCSS("font-family", /instrumentSans/);
  await expectReadable(page);
  await page.getByRole("link", { name: "Try again" }).click();
  await expect(page.getByRole("button", { name: "Play" })).toBeEnabled(cold);
  await expect(page).toHaveURL("/demo?from=test");
});
