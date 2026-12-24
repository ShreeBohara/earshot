// Playwright's `test`, plus one check on every browser test: the page never broke its own Content
// Security Policy (docs/adr/0074). A violation is a feature the browser switched off, or a call it
// stopped, and a test can pass without noticing. biome.json has specs import `test` from here.
import { test as base, expect } from "@playwright/test";

export { expect };

/** What Chrome logs when a policy stops something, or when a policy header has a mistake in it. */
const VIOLATION = /Content[- ]Security[- ]Policy|Permissions[- ]Policy/i;

export const test = base.extend<{
  /** What the policies stopped so far. A test that means to break one takes it out of the list. */
  policyViolations: string[];
}>({
  policyViolations: [
    async ({ context }, use) => {
      const violations: string[] = [];
      context.on("console", (message) => {
        if (VIOLATION.test(message.text())) violations.push(message.text());
      });
      await use(violations);
      expect(violations, "the page broke its own security policy").toEqual([]);
    },
    { auto: true },
  ],
});
