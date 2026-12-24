import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./support/test";

test("home page renders with no serious accessibility violations", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Earshot" })).toBeVisible();

  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  const serious = violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(serious.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
});

test("a deployed copy has no page for whoever works on Earshot, and asks not to be listed", async ({
  request,
}) => {
  test.skip(!process.env.BASE_URL, "next dev has those pages");
  for (const [path, title] of [
    ["/design", "Design system"],
    ["/pilot?p=1", "Review pilot"],
    ["/local/timeline", "Account timeline"],
  ] as const) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(404);
    // Its title would show in the browser's tab, above "Page not found".
    expect(await response.text(), path).not.toContain(title);
  }
  // Search engines read this on the page, so robots.txt mustn't keep them from opening it.
  expect((await request.get("/")).headers()["x-robots-tag"]).toBe("noindex");
  expect(await (await request.get("/robots.txt")).text()).not.toMatch(/^Disallow/m);
});

test("health chain reports web → edge → Durable Object and web → Postgres", async ({ request }) => {
  // A freshly deployed Worker can take a few seconds to answer everywhere.
  await expect
    .poll(async () => (await request.get("/api/health?db=1")).status(), { timeout: 60_000 })
    .toBe(200);

  const body = await (await request.get("/api/health?db=1")).json();
  expect(body.status).toBe("ok");
  expect(body.edge.durableObject).toBe("ok");
  if (process.env.EXPECT_BRANCH) expect(body.db.branch).toBe(process.env.EXPECT_BRANCH);
  if (process.env.EXPECT_SHA) expect(body.version).toBe(process.env.EXPECT_SHA);
});
