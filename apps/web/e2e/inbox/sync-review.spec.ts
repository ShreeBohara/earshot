import { expect, test } from "@playwright/test";
import attioNote from "../../../../packages/crm/test/golden/attio/note.linked.json" with {
  type: "json",
};
import hubspotNote from "../../../../packages/crm/test/golden/hubspot/note.linked.json" with {
  type: "json",
};
import twentyNote from "../../../../packages/crm/test/golden/twenty/note.linked.json" with {
  type: "json",
};
import { seriousViolations, settled } from "../support/axe";
import { CARDS, card, hydrated, openInboxWithSamples } from "./support";

test.setTimeout(200_000);
test("the preview, approved demo job, and delivered record share one write", async ({
  page,
}, info) => {
  await openInboxWithSamples(page);
  const proposal = card(page, CARDS.acmeNote);
  await proposal.getByRole("button", { name: "Preview the write" }).focus();
  const first = page.waitForResponse((r) => r.url().endsWith("/sync/preview"));
  await page.keyboard.press("Enter");
  const response = await first;
  expect(response.status()).toBe(200);
  const draft = (await response.request().postDataJSON()).reviews[0];
  const before = await response.json();
  expect(before).toMatchObject({ provider: "demo", accountId: "demo" });
  expect(before.requests.length).toBeGreaterThan(0);
  const demoHeading = `Demo CRM · ${before.requests.length} ${before.requests.length === 1 ? "request" : "requests"}`;
  await expect(proposal.getByText(demoHeading, { exact: true })).toBeVisible();
  await expect(proposal.getByText(before.requests[0].url, { exact: false })).toBeVisible();
  await expect(proposal.getByText(/confirm the same decision/)).toBeVisible();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await settled(page);
    expect(await seriousViolations(page)).toEqual([]);
  }
  await proposal.screenshot({ path: info.outputPath("draft-dark.png") });
  const endpoint = response.url().replace("/sync/preview", "/reviews");
  const stale = await page.request.post(endpoint, {
    data: { reviews: [draft], preview: { reviewId: draft.reviewId, hash: "0".repeat(64) } },
  });
  expect(stale.status()).toBe(409);
  await expect(proposal).toBeVisible();
  const review = page.waitForResponse((r) => r.url() === endpoint);
  await proposal.getByRole("button", { name: "Accept", exact: true }).click();
  const accepted = await review;
  expect(accepted.status()).toBe(200);
  expect(accepted.request().postDataJSON().preview).toEqual({
    reviewId: draft.reviewId,
    hash: before.hash,
  });
  const row = page
    .getByRole("region", { name: "Reviewed" })
    .locator("li[data-slot=reviewed]")
    .filter({ hasText: "note" });
  await expect(row.getByText("Waiting to sync", { exact: true })).toBeVisible({ timeout: 12_000 });
  const next = page.waitForResponse((r) => r.url().endsWith("/sync/preview"));
  await row.getByRole("button", { name: "Preview the write" }).click();
  expect(await (await next).json()).toEqual(before);
  await expect(row.getByText(demoHeading, { exact: true })).toBeVisible();
  await expect(row.getByText(before.requests[0].url, { exact: false })).toBeVisible();
  await expect(row.getByText("Synced", { exact: true })).toBeVisible({ timeout: 65_000 });
  await expect(row.getByRole("button", { name: /Undo|Reopen|Retry/ })).toHaveCount(0);
  await row.getByRole("button", { name: "Close preview" }).click();
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ colorScheme: "light" });
  await row.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await row.screenshot({ path: info.outputPath("synced-mobile.png") });
  await page.reload();
  await expect(row.getByText("Synced", { exact: true })).toBeVisible();
});

// The route suites exercise real provider plans and accepted receipts. Here the same card
// renders each public preview response, before review and from the job in Reviewed.
for (const [provider, label, accountId, { requests }] of [
  ["hubspot", "HubSpot", "42", hubspotNote],
  ["hubspot", "HubSpot", "91", hubspotNote],
  ["attio", "Attio", "00000000-0000-4000-8000-000000000002", attioNote],
  ["twenty", "Twenty", "00000000-0000-4000-8000-000000000003", twentyNote],
] as const) {
  test(`names ${label} account ${accountId} in keyboard draft and Reviewed previews`, async ({
    page,
  }, info) => {
    await openInboxWithSamples(page);
    const proposal = card(page, CARDS.acmeNote);
    const id = await proposal.getAttribute("data-proposal-id");
    const kinds: string[] = [];
    await page.route("**/api/sessions/*/sync/preview", async (route) => {
      const input = route.request().postDataJSON();
      kinds.push(input.jobId ? "job" : "draft");
      await route.fulfill({
        json: {
          provider,
          accountId,
          hash: "a".repeat(64),
          requests,
        },
      });
    });
    const heading = `${label} · Account ID ${accountId} · ${requests.length} ${requests.length === 1 ? "request" : "requests"}`;
    await proposal.getByRole("button", { name: "Preview the write" }).press("Enter");
    await expect(proposal.getByText(heading, { exact: true })).toBeVisible();
    for (const r of requests)
      await expect(proposal.getByText(`${r.method} ${r.url}`, { exact: true })).toBeVisible();
    await proposal.screenshot({ path: info.outputPath(`${provider}-draft-preview.png`) });
    await proposal.getByRole("button", { name: "Close preview" }).press("Enter");
    // The fixture covers rendering. Close it before recording an ordinary sample approval.
    await proposal.getByRole("button", { name: "Accept", exact: true }).press("Enter");
    const row = page
      .getByRole("region", { name: "Reviewed" })
      .locator(`li[data-proposal-id="${id}"]`);
    await row.getByRole("button", { name: "Preview the write" }).press("Enter");
    await expect(row.getByText(heading, { exact: true })).toBeVisible();
    for (const r of requests)
      await expect(row.getByText(`${r.method} ${r.url}`, { exact: true })).toBeVisible();
    await row.screenshot({ path: info.outputPath(`${provider}-reviewed-preview.png`) });
    await row.getByRole("button", { name: "Close preview" }).press("Enter");
    await expect(row.getByText(heading, { exact: true })).toHaveCount(0);
    expect(kinds).toEqual(["draft", "job"]);
  });
}

test("uncertain and partial outcomes keep the original job, then link to its confirmed record", async ({
  page,
}) => {
  await openInboxWithSamples(page);
  const proposal = card(page, CARDS.acmeNote);
  const id = await proposal.getAttribute("data-proposal-id");
  const ref = {
    object: "note",
    id: "fixture-note",
    url: "https://crm.example/records/fixture-note",
  } as const;
  let phase: "syncing" | "unknown" | "partial" | "synced" = "syncing";
  const attempts: number[] = [];
  await page.route("**/api/sessions/*/sync", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    const p = data.sessions[0].proposals.find(
      (item: { proposalId: string }) => item.proposalId === id,
    );
    if (p.review?.syncEligibleAt && p.delivery?.job) {
      const base = {
        jobId: p.delivery.job.id,
        reviewId: p.review.reviewId,
        attempt: phase === "partial" ? 2 : phase === "synced" ? 3 : 1,
        provider: "twenty",
        at: data.loadedAt,
      };
      p.delivery.job.state =
        phase === "syncing" ? "syncing" : phase === "synced" ? "synced" : "failed";
      p.status = phase === "syncing" ? "approved" : phase === "synced" ? "synced" : "failed";
      p.sync =
        phase === "syncing"
          ? { ...base, state: "syncing", records: [], error: null }
          : phase === "synced"
            ? { ...base, state: "synced", records: [{ ref, op: "found", write: 0 }], error: null }
            : {
                ...base,
                state: "failed",
                records: [],
                error: {
                  kind: "unknown",
                  code: phase === "unknown" ? "delivery_unknown" : "partial_gone",
                  landed: [ref],
                  retryable: true,
                  field: null,
                },
              };
    }
    await route.fulfill({ response, json: data });
  });
  await page.route("**/api/sessions/*/sync/*/retry", async (route) => {
    const attempt = route.request().postDataJSON().attempt;
    attempts.push(attempt);
    phase = attempt === 1 ? "partial" : "synced";
    await route.fulfill({ status: 202, json: { attempt: attempt + 1 } });
  });
  await proposal.getByRole("button", { name: "Accept", exact: true }).click();
  const row = page.locator(`[data-slot=reviewed][data-proposal-id="${id}"]`);
  await expect(row.getByText("Syncing…", { exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: /reopen|undo/i })).toHaveCount(0);
  phase = "unknown";
  await expect(row.getByText("Delivery unknown", { exact: true })).toBeVisible({ timeout: 12_000 });
  await expect(row).toContainText("1 write was confirmed");
  await expect(row.getByRole("button", { name: /reopen|undo/i })).toHaveCount(0);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await settled(page);
    expect(await seriousViolations(page)).toEqual([]);
  }
  const retry = row.getByRole("button", { name: "Retry", exact: true });
  await retry.focus();
  await page.keyboard.press("Enter");
  await expect(row.getByText("Partially synced", { exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: /reopen|undo/i })).toHaveCount(0);
  await retry.focus();
  await page.keyboard.press("Enter");
  await expect(row.getByText("Synced", { exact: true })).toBeVisible();
  await expect(row.getByRole("link", { name: /Open note/ })).toHaveAttribute("href", ref.url);
  expect(attempts).toEqual([1, 2]);
  await expect.poll(() => page.evaluate(() => document.activeElement !== document.body)).toBe(true);
});

test("a real CRM change reopens the stale approval with all three field values", async ({
  page,
}, info) => {
  await openInboxWithSamples(page);
  const stale = card(page, CARDS.acmeStage);
  const id = await stale.getAttribute("data-proposal-id");
  const other = await page.context().newPage();
  await other.goto("/inbox");
  await hydrated(other);
  await card(other, CARDS.acmeStage).getByRole("button", { name: "More" }).click();
  await other.getByRole("menuitem", { name: "Simulate a CRM change" }).click();
  await expect(card(other, CARDS.acmeStage).locator("[data-slot=three-way]")).toContainText(
    "Qualified to buy",
    { timeout: 30_000 },
  );
  await other.close();
  await expect(stale.locator("[data-slot=three-way]")).toHaveCount(0);
  await stale.getByRole("button", { name: "Edit", exact: true }).click();
  const stage = stale.getByRole("textbox", { name: "Stage" });
  await stage.fill("contractsent");
  await stage.press("Enter");
  const reviewed = page.locator(`[data-slot=reviewed][data-proposal-id="${id}"]`);
  await expect(reviewed.getByText("Waiting to sync", { exact: true })).toBeVisible();
  await reviewed.getByRole("button", { name: "Preview the write" }).focus();
  await expect(stale).toContainText("Sync stopped because a value changed after approval", {
    timeout: 65_000,
  });
  await expect(stale.locator("[data-slot=three-way]")).toContainText(
    "Appointment scheduled when you approved",
  );
  await expect(stale.locator("[data-slot=three-way]")).toContainText(
    "Qualified to buy in the CRM now",
  );
  await expect(stale.locator("[data-slot=three-way]")).toContainText("you said proposal");
  await expect(stale).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await stale.screenshot({ path: info.outputPath("conflict-mobile.png") });
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await settled(page);
    expect(await seriousViolations(page)).toEqual([]);
  }
  const sent = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/reviews"),
  );
  await page.keyboard.press("2");
  const kept = await sent;
  expect(kept.status()).toBe(200);
  expect(kept.request().postDataJSON().reviews[0]).toMatchObject({
    decision: "edited",
    editDiff: { stage: { after: "qualifiedtobuy" } },
  });
  await expect(reviewed.getByText("Synced", { exact: true })).toBeVisible({ timeout: 65_000 });
});

test("an unmapped value stays safely reopenable without a retry", async ({ page }) => {
  await openInboxWithSamples(page);
  const stage = card(page, CARDS.acmeStage);
  const id = await stage.getAttribute("data-proposal-id");
  await stage.getByRole("button", { name: "Edit", exact: true }).click();
  const input = stage.getByRole("textbox", { name: "Stage" });
  await input.fill("No such demo stage");
  await input.press("Enter");
  const row = page.locator(`[data-slot=reviewed][data-proposal-id="${id}"]`);
  await expect(row.getByText("Didn’t sync", { exact: true })).toBeVisible({ timeout: 65_000 });
  await expect(row).toContainText("Earshot could not map an approved value");
  await expect(row.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
  await row.getByRole("button", { name: /^Reopen/ }).focus();
  await page.keyboard.press("Enter");
  await expect(stage).toBeFocused();
  await expect(row).toHaveCount(0);
});

test("records local interaction timings for opening and closing a write preview", async ({
  page,
}, info) => {
  await openInboxWithSamples(page);
  const proposal = card(page, CARDS.acmeNote);
  await page.setViewportSize({ width: 390, height: 844 });
  const samples = await page.evaluateHandle(() => {
    const clicks: { at: number; duration: number }[] = [];
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.name === "click") clicks.push({ at: entry.startTime, duration: entry.duration });
      }
    });
    observer.observe({ type: "event", durationThreshold: 16 } as PerformanceObserverInit);
    return { clicks, observer };
  });
  for (let i = 0; i < 6; i++) {
    await proposal.getByRole("button", { name: "Preview the write" }).click();
    await expect(proposal.getByText(/confirm the same decision/)).toBeVisible();
    await proposal.getByRole("button", { name: "Close preview" }).click();
  }
  // Let Chromium deliver buffered event timings after the last paint.
  await page.evaluate(() =>
    new Promise(requestAnimationFrame).then(() => new Promise(requestAnimationFrame)),
  );
  const events = await samples.evaluate(({ clicks, observer }) => {
    for (const e of observer.takeRecords())
      if (e.name === "click") clicks.push({ at: e.startTime, duration: e.duration });
    observer.disconnect();
    return clicks;
  });
  const report = {
    fixture:
      "Acme note in the local seven-proposal PGlite inbox, Chromium, 390 × 844, six preview open/close pairs",
    interactions: 12,
    measurement:
      "Event Timing click duration; events below Chromium’s 16 ms reporting floor count as <16 ms.",
    durationsMs: events.map((e) => e.duration),
    p75UpperBoundMs: [
      ...events.map((e) => e.duration),
      ...Array(Math.max(0, 12 - events.length)).fill(16),
    ].sort((a, b) => a - b)[8],
  };
  await info.attach("preview-interactions.json", {
    body: JSON.stringify(report, null, 2),
    contentType: "application/json",
  });
  console.log(JSON.stringify(report));
});
