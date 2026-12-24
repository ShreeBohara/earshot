// Playwright's `test`, plus two checks on every browser test. biome.json has specs import `test`
// from here.
//
// - The page never broke its own Content Security Policy (docs/adr/0074). A violation is a feature
//   the browser switched off, or a call it stopped, and a test can pass without noticing.
// - The page started up in the browser as the server had sent it. When it doesn't match, React
//   throws the server's page away and draws it again, and a test can pass without noticing that too.
import { test as base, expect } from "@playwright/test";

export { expect };

/** What Chrome logs when a policy stops something, or when a policy header has a mistake in it. */
const VIOLATION = /Content[- ]Security[- ]Policy|Permissions[- ]Policy/i;

/** What React says when the page in the browser isn't the one the server sent: in words under
 * `next dev`, and by number in a production build (https://react.dev/errors/418). */
const MISMATCH = /Hydration failed|A tree hydrated but|React error #418\b/;

export const test = base.extend<{
  /** What the policies stopped so far. A test that means to break one takes it out of the list. */
  policyViolations: string[];
  /** Each page that started up as something else than the server sent. */
  mismatches: string[];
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
  mismatches: [
    async ({ context }, use) => {
      const mismatches: string[] = [];
      const check = (text: string) => {
        if (MISMATCH.test(text)) mismatches.push(text);
      };
      context.on("console", (message) => check(message.text()));
      context.on("weberror", (error) => check(error.error().message));
      await use(mismatches);
      expect(mismatches, "the page in the browser wasn't the one the server sent").toEqual([]);
    },
    { auto: true },
  ],
});
