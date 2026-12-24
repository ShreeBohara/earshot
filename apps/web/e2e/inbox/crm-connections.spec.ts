import { readFile, stat } from "node:fs/promises";
import type { Page } from "@playwright/test";
import type {
  ConnectionSettings,
  ConnectionSummary,
} from "@/components/crm-connections/connection-api";
import { seriousViolations, settled } from "../support/axe";
import { LOCAL_ORIGIN } from "../support/ports";
import { DEV_SERVER_LOG, signInAsNewUser } from "../support/sign-in";
import { expect, test } from "../support/test";

test.setTimeout(180_000);
test.skip(Boolean(process.env.BASE_URL), "Uses the local sign-in server and a synthetic CRM.");

const collection = "**/api/crm/connections";
const workspace: ConnectionSummary = {
  id: "018fa188-5555-7000-b000-222222222222",
  provider: "twenty",
  accountId: "example-crm",
  accountName: "Harbor Sales",
  apiBase: "https://harbor.example",
  createdAt: "2026-01-12T10:00:00Z",
  status: "active",
};

function settings(overrides: Partial<ConnectionSettings> = {}): ConnectionSettings {
  return {
    connections: [],
    ready: true,
    canManage: true,
    steppedUp: true,
    stepUpEndsAt: new Date(Date.now() + 300_000).toISOString(),
    ...overrides,
  };
}

async function axe(page: Page, state: string) {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await settled(page);
    expect(await seriousViolations(page), `${state} ${colorScheme}`).toEqual([]);
  }
}

test("connect, verify, cancel and revoke by keyboard in both themes", async ({ page }, info) => {
  const state = settings();
  let finishVerification: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => {
    finishVerification = resolve;
  });
  const canary = `synthetic-key-${Date.now()}`;
  let deletes = 0;
  await signInAsNewUser(page);
  await page.route(collection, async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: state });
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({
      provider: "twenty",
      apiBase: workspace.apiBase,
      apiKey: canary,
    });
    await pending;
    state.connections = [workspace];
    await route.fulfill({ status: 201, json: { connection: workspace } });
  });
  await page.route(`${collection}/${workspace.id}`, async (route) => {
    expect(route.request().method()).toBe("DELETE");
    deletes++;
    state.connections = [];
    await route.fulfill({ json: { disconnected: true } });
  });

  await page.goto("/settings/account");
  const navLink = page
    .getByRole("navigation", { name: "Settings" })
    .getByRole("link", { name: "CRM", exact: true });
  await navLink.focus();
  await page.keyboard.press("Enter");
  const form = page.getByRole("form", { name: "Connect Twenty" });
  await expect(form).toBeVisible({ timeout: 60_000 });
  await expect(navLink).toHaveAttribute("aria-current", "page");
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.screenshot({ path: info.outputPath("crm-desktop-light.png"), fullPage: true });
  await axe(page, "connect");
  const url = page.getByLabel("Workspace URL");
  const key = page.getByLabel("API key");
  await url.focus();
  await page.keyboard.type(workspace.apiBase);
  await page.keyboard.press("Tab");
  await expect(key).toBeFocused();
  await expect(key).toHaveAttribute("type", "password");
  await page.keyboard.type(canary);
  await page.keyboard.press("Tab");
  await expect(form.getByRole("button", { name: "Verify and connect" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(form.getByRole("button", { name: "Verifying…" })).toBeVisible();
  await expect(key).toHaveValue("");
  await axe(page, "verification pending");
  finishVerification?.();
  await expect(page.getByRole("heading", { name: workspace.accountName })).toBeVisible();
  const provider = page.getByRole("heading", { name: "CRM connections", exact: true });
  await expect(provider).toBeFocused();
  expect(await page.locator("body").textContent()).not.toContain(canary);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(
    canary,
  );
  await page.keyboard.press("Tab");
  const disconnect = page.getByRole("button", { name: "Disconnect", exact: true });
  await expect(disconnect).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Keep connection" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(disconnect).toBeFocused();
  expect(deletes).toBe(0);
  await page.keyboard.press("Enter");
  await page.setViewportSize({ width: 375, height: 812 });
  await axe(page, "mobile disconnect confirmation");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.screenshot({ path: info.outputPath("crm-mobile-dark.png"), fullPage: true });
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Confirm disconnect" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(form).toBeVisible();
  await expect(provider).toBeFocused();
  expect(deletes).toBe(1);
  await expect(page.getByText("Disconnected. Earshot removed the stored key.")).toBeVisible();
});

test("explains refusals and sends an expired session back through sign-in", async ({ page }) => {
  const email = await signInAsNewUser(page);
  const state = settings();
  let refusal = "invalid_credential";
  let failRead = true;
  await page.route(collection, async (route) => {
    if (route.request().method() === "GET") {
      return failRead
        ? route.fulfill({ status: 503, json: { error: "not_ready" } })
        : route.fulfill({ json: state });
    }
    return route.fulfill({
      status: refusal === "step_up_required" ? 403 : 401,
      json: { error: refusal, message: "synthetic-secret-from-upstream" },
    });
  });
  await page.goto("/settings/crm");
  await expect(
    page.getByRole("region", { name: "CRM connections" }).getByRole("alert"),
  ).toContainText("couldn’t load");
  failRead = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await page.getByLabel("Workspace URL").fill(workspace.apiBase);
  const key = page.getByLabel("API key");
  await key.fill("fake");
  await key.press("Enter");
  await expect(key).toBeFocused();
  await expect(key).toHaveValue("");
  await expect(key).toHaveAccessibleDescription(/CRM rejected the credential/);
  await expect(page.locator("body")).not.toContainText("synthetic-secret-from-upstream");
  await axe(page, "refused key");
  refusal = "step_up_required";
  await key.fill("fake-again");
  await key.press("Enter");
  const signIn = page.getByRole("link", { name: "Confirm it’s you" });
  await expect(signIn).toHaveAttribute("href", "/sign-in?reauth=1&next=%2Fsettings%2Fcrm");
  await expect(key).toHaveCount(0);
  await signIn.click();
  await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toBeVisible();
  await page.getByLabel("Email").fill(email);
  const offset = (await stat(DEV_SERVER_LOG)).size;
  const request = page.waitForRequest(
    (req) => req.url().endsWith("/api/auth/sign-in/magic-link") && req.method() === "POST",
  );
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  expect((await request).postDataJSON().callbackURL).toBe("/settings/crm");
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  // Same zero-setup delivery as signInAsNewUser. Read only newly printed local links for this callback.
  let returnLink = "";
  await expect
    .poll(async () => {
      const printed = (await readFile(DEV_SERVER_LOG)).subarray(offset).toString("utf8");
      returnLink =
        printed
          .split("\n")
          .find(
            (line) =>
              line.startsWith(`${LOCAL_ORIGIN}/api/auth/magic-link/verify?`) &&
              new URL(line).searchParams.get("callbackURL") === "/settings/crm",
          ) ?? "";
      return Boolean(returnLink);
    })
    .toBe(true);
  await page.goto(returnLink);
  await expect(page).toHaveURL(/\/settings\/crm$/);
  await expect(page.getByRole("form", { name: "Connect Twenty" })).toBeVisible();
  // The server granted five minutes. An unsent key disappears when that window closes in place.
  await page.clock.install();
  await page.reload();
  await key.fill("unsent-synthetic-key");
  await page.clock.fastForward(300_001);
  await expect(key).toHaveCount(0);
  await expect(signIn).toBeVisible();
});

test("explains read-only states and permits disconnect when the keyring is unavailable", async ({
  page,
}) => {
  await signInAsNewUser(page);
  const state = settings({ ready: false });
  await page.route(collection, (route) => route.fulfill({ json: state }));
  await page.goto("/settings/crm");
  await expect(page.getByText(/server isn’t ready to store/)).toBeVisible();
  await expect(page.getByLabel("API key")).toHaveCount(0);
  state.connections = [{ ...workspace, status: "needs_reauth" }];
  state.canManage = false;
  await page.reload();
  await expect(page.getByText("Needs a new key")).toBeVisible();
  await expect(page.getByText(/Only a workspace owner/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Disconnect" })).toHaveCount(0);
  state.canManage = true;
  await page.reload();
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await page.route(`${collection}/${workspace.id}`, (route) =>
    route.fulfill({ status: 503, json: { error: "not_ready" } }),
  );
  await page.getByRole("button", { name: "Confirm disconnect" }).click();
  await expect(
    page.getByRole("region", { name: "CRM connections" }).getByRole("alert"),
  ).toContainText(/server is not configured/);
  await expect(page.getByRole("heading", { name: workspace.accountName })).toBeVisible();
});

test("a second workspace preserves the first and explains how new records find a destination", async ({
  page,
}) => {
  await signInAsNewUser(page);
  const second = {
    ...workspace,
    id: "018fa188-5555-7000-b000-333333333333",
    accountName: "Pier Sales",
    apiBase: "https://pier.example",
  };
  const state = settings({ connections: [workspace] });
  await page.route(collection, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: state })
      : route.fulfill({ status: 201, json: { connection: second } }),
  );
  await page.goto("/settings/crm");
  await page.getByRole("button", { name: "Connect another workspace" }).click();
  await expect(page.getByText(/a new record needs a linked company/)).toBeVisible();
  await page.getByLabel("Workspace URL").fill(second.apiBase);
  await page.getByLabel("API key").fill("fake-second");
  await page.getByRole("button", { name: "Verify and connect" }).click();
  await expect(page.getByRole("heading", { name: workspace.accountName })).toBeVisible();
  await expect(page.getByRole("heading", { name: second.accountName })).toBeVisible();
  await expect(page.getByRole("button", { name: "Disconnect", exact: true })).toHaveCount(2);
  await expect(page.getByRole("form", { name: "Connect Twenty" })).toHaveCount(0);
});

test("verifies the fixed HubSpot origin, explains personal access, and offers Attio workspace credentials", async ({
  page,
}, info) => {
  const hub: ConnectionSummary = {
    ...workspace,
    provider: "hubspot",
    accountId: "42",
    apiBase: "https://api.hubapi.com",
    authType: "service_key",
    revision: 1,
  };
  const state = settings({ providers: { twenty: true, hubspot: true, attio: true, oauth: true } });
  await signInAsNewUser(page);
  await page.route(collection, async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: state });
    expect(route.request().postDataJSON()).toEqual({
      provider: "hubspot",
      apiBase: hub.apiBase,
      apiKey: "fixture-key",
    });
    state.connections = [hub];
    return route.fulfill({ status: 201, json: { connection: hub } });
  });
  await page.goto("/settings/crm");
  await page.getByRole("combobox", { name: "CRM", exact: true }).selectOption("attio");
  await expect(page.getByLabel("Attio Workspace token")).toHaveAttribute("type", "password");
  await page.screenshot({ path: info.outputPath("crm-attio-workspace-token.png"), fullPage: true });
  await page.getByRole("combobox", { name: "CRM", exact: true }).selectOption("hubspot");
  await page.getByLabel("HubSpot Service Key").fill("fixture-key");
  await page.getByRole("button", { name: "Verify and connect" }).click();
  const toggle = page.getByRole("button", { name: "Switch to personal HubSpot access" });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText(/only the Earshot owner who authorizes HubSpot/)).toBeVisible();
  await expect(
    page.getByText(/Restore shared delivery here with a verified Service Key/),
  ).toBeVisible();
  await page.screenshot({
    path: info.outputPath("crm-hubspot-personal-confirmation.png"),
    fullPage: true,
  });
  await axe(page, "HubSpot switch");
  state.connections = [{ ...hub, authType: "oauth_user", revision: 2 }];
  await page.reload();
  await page.getByRole("button", { name: "Restore shared delivery" }).click();
  await expect(page.getByRole("button", { name: "Verify and replace" })).toBeVisible();
  await expect(page.getByLabel("HubSpot Service Key")).toBeVisible();
});
