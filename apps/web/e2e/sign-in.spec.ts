import { expect, test } from "@playwright/test";
import { seriousViolations } from "./support/axe";

// Runs against `next dev` (zero-setup PGlite, no secrets) or a deployed server (BASE_URL).
const deployed = Boolean(process.env.BASE_URL);

for (const colorScheme of ["light", "dark"] as const) {
  test(`sign-in page renders every option and passes axe (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto("/sign-in");

    await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
    // A deployed server offers email only when it can send some.
    if (!deployed) {
      await expect(page.getByLabel("Email")).toBeVisible();
      await expect(page.getByRole("button", { name: "Email me a sign-in link" })).toBeEnabled();
    }
    await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toBeEnabled();
    expect(await seriousViolations(page)).toEqual([]);
  });

  test(`someone who isn't invited is told so, and pointed to the demo (${colorScheme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    // Where Better Auth sends a refused sign-up (test/invites.test.ts).
    await page.goto("/sign-in?next=%2Finbox&error=NOT_INVITED&error_description=Anything");

    await expect(
      page.getByRole("heading", { level: 1, name: "Invite-only for now" }),
    ).toBeVisible();
    await expect(page.getByText("we didn’t create an account")).toBeVisible();
    await expect(page.getByText("Anything")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Try the replay demo" })).toHaveAttribute(
      "href",
      "/demo",
    );
    expect(await seriousViolations(page)).toEqual([]);

    await page.getByRole("link", { name: "Sign in with a different email" }).click();
    await expect(page).toHaveURL(/\/sign-in\?next=%2Finbox$/);
    await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  });
}

test("a deployed server says that it's invite-only", async ({ page }) => {
  test.skip(!deployed, "next dev lets anyone create an account");
  // The page reads the policy that sign-up applies, so this checks the deployed settings.
  await page.goto("/sign-in");
  await expect(page.getByText("Earshot is invite-only for now.")).toBeVisible();
});

test("an expired or reused link explains itself", async ({ page }) => {
  await page.goto("/sign-in?error=INVALID_TOKEN");
  // By its words: once the page hydrates, Next's route announcer is a role="alert" too.
  await expect(
    page.getByRole("alert").filter({ hasText: "expired or was already used" }),
  ).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
});

test("signed-out visitors to a signed-in page are sent to sign-in, with the way back", async ({
  page,
}) => {
  await page.goto("/settings/account");
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fsettings%2Faccount$/);
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
});
