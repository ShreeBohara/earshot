import { expect, test } from "@playwright/test";

test.skip(Boolean(process.env.BASE_URL), "Local development route");
test.use({ timezoneId: "America/Los_Angeles" });

test("reads a local timeline through an inclusive UTC cutoff and clears an obsolete answer", async ({
  page,
}) => {
  const sources = [
    {
      id: "one",
      accountId: "Aster",
      sessionId: "session-one",
      utteranceId: "turn-one",
      recordedAt: "2027-01-31T23:00:00Z",
      text: "The pilot kickoff is April 17, 2027.",
    },
    {
      id: "two",
      accountId: "Aster",
      sessionId: "session-two",
      utteranceId: "turn-two",
      recordedAt: "2027-01-31T23:00:00.000000001Z",
      text: "The pilot kickoff moved to April 18, 2027.",
    },
    {
      id: "three",
      accountId: "Birch",
      sessionId: "session-three",
      utteranceId: "turn-three",
      recordedAt: "2027-01-31T23:00:00Z",
      text: "Birch approved the contract.",
    },
  ] as const;
  await page.goto("/local/timeline");
  await page.getByLabel("Open local source JSON").setInputFiles({
    name: "local.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ sources })),
  });
  await expect(page.getByRole("combobox", { name: "Account", exact: true })).toHaveValue("Aster");
  await expect(page.getByRole("blockquote")).toHaveText([sources[0].text, sources[1].text]);
  await expect(page.locator("time").last()).toHaveText("2027-01-31 23:00:00.000000001 UTC");
  const cutoff = page.getByLabel("Include evidence through (UTC)");
  await cutoff.fill("2027-01-31T23:00");
  await expect(page.getByRole("blockquote")).toHaveText(sources[0].text);
  await page.getByLabel("Question", { exact: true }).fill("When is the pilot kickoff?");
  await page.getByRole("button", { name: "Find answer" }).click();
  await expect(page.getByRole("heading", { name: "Answer", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Source 1", exact: true }).click();
  await expect(page.locator(":target")).toContainText(sources[0].text);
  await cutoff.fill("2027-01-31T22:59");
  await expect(page.getByRole("heading", { name: "Answer", exact: true })).toHaveCount(0);
  await expect(page.getByRole("blockquote")).toHaveCount(0);
  await cutoff.fill("2027-01-31T23:00");
  await page.getByRole("button", { name: "Find answer" }).click();
  await page.getByRole("combobox", { name: "Account", exact: true }).selectOption("Birch");
  await expect(page.getByRole("heading", { name: "Answer", exact: true })).toHaveCount(0);
  await expect(page.getByRole("blockquote")).toHaveText(sources[2].text);
  await page.getByLabel("Open local source JSON").setInputFiles({
    name: "invalid.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify([{ ...sources[0], recordedAt: "2027-02-31T23:00:00Z" }])),
  });
  await expect(page.getByRole("main").getByRole("alert")).toContainText("valid ISO UTC timestamp");
});
