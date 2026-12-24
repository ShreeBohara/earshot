import { expect, type Locator, type Page } from "@playwright/test";

const SCRIPTS = /\/_next\/static\/chunks\/[^?]+\.js/;

/**
 * From here on no script file arrives, as on a connection that drops. Following a link then breaks
 * the next page, because what it needs was never loaded. Call the answer to let them through again.
 */
export async function loseScripts(page: Page): Promise<() => Promise<void>> {
  await page.route(SCRIPTS, (route) => route.abort());
  return () => page.unroute(SCRIPTS);
}

/** Waits until React runs a link, so that a click on it keeps the page instead of loading one. */
export async function live(link: Locator): Promise<void> {
  await expect
    .poll(
      () =>
        link.evaluate((node) => Object.keys(node).some((key) => key.startsWith("__reactProps$"))),
      { timeout: 60_000 },
    )
    .toBe(true);
}
