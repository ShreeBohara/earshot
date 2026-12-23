import { expect, test } from "@playwright/test";
import { seriousViolations } from "../support/axe";

// The model reader on /local/timeline (Phase 7 WP1; ADR 0057), on its development-only scripted
// model (`?model=scripted`): no key, no provider. The answer comes back through `answerOnDevice`
// and the checks in code, beside the quoted words and the turn's time; a question the debriefs
// don't answer says Earshot can't find it; a changed question clears the answer.
test.skip(Boolean(process.env.BASE_URL), "Local development route");
// next dev compiles the reader's chunk (the AI SDK adapters) on the first question, and axe reads
// the page twice.
test.setTimeout(120_000);

const sources = [
  {
    id: "one",
    accountId: "Aster",
    sessionId: "session-one",
    utteranceId: "turn-one",
    recordedAt: "2027-01-29T17:00:00Z",
    text: "The pilot kickoff is April 17, 2027.",
  },
  {
    id: "two",
    accountId: "Aster",
    sessionId: "session-two",
    utteranceId: "turn-two",
    recordedAt: "2027-01-31T23:00:00Z",
    text: "Procurement called back. The pilot kickoff moved to April 18, 2027.",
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

for (const colorScheme of ["light", "dark"] as const) {
  test(`asks the scripted model by keyboard and shows its checked answer with the quoted words (${colorScheme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto("/local/timeline?model=scripted");
    await page.getByLabel("Open local source JSON").setInputFiles({
      name: "local.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ sources })),
    });
    const model = page.getByRole("combobox", { name: "Model", exact: true });
    await expect(model).toHaveValue("scripted");
    // By role: React keeps a controlled textarea's text as its default value, which getByLabel
    // would read into the label's text once the question is filled.
    const question = page.getByRole("textbox", { name: "Question", exact: true });
    await question.fill("When is the pilot kickoff now?");
    const ask = page.getByRole("button", { name: "Ask the model" });
    await ask.focus();
    await page.keyboard.press("Enter");

    const answer = page.getByRole("region", { name: "Model answer" });
    await expect(answer).toContainText("The pilot kickoff moved to April 18, 2027.");
    await expect(ask).toBeFocused();
    const quotes = answer.getByRole("list", { name: "Quoted evidence" }).getByRole("listitem");
    await expect(quotes).toHaveCount(1);
    await expect(quotes.first()).toContainText("“The pilot kickoff moved to April 18, 2027.”");
    await expect(quotes.first().locator("time")).toHaveText("2027-01-31 23:00:00 UTC");
    await expect(answer).toContainText("Groq · openai/gpt-oss-120b");
    expect(await seriousViolations(page)).toEqual([]);

    await answer.getByRole("link", { name: "Source 2", exact: true }).click();
    await expect(page.locator(":target")).toContainText(sources[1].text);

    // A changed question clears the answer it no longer matches.
    await question.fill("Who signed the security questionnaire?");
    await expect(page.getByRole("region", { name: "Model answer" })).toHaveCount(0);
    await ask.click();
    await expect(page.getByRole("region", { name: "Model answer" })).toContainText(
      "Earshot can’t find this in these debriefs.",
    );
    await expect(page.getByRole("list", { name: "Quoted evidence" })).toHaveCount(0);

    // The rule-based reader is still there, and needs no key.
    await question.fill("When is the pilot kickoff?");
    await page.getByRole("button", { name: "Find answer" }).click();
    await expect(page.getByRole("heading", { name: "Answer", exact: true })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });
}

test("without a saved key or the scripted model, points to Settings → Keys", async ({ page }) => {
  await page.goto("/local/timeline");
  await expect(page.getByRole("link", { name: "Add one in Settings → Keys" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Ask the model" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Find answer" })).toBeVisible();
});
