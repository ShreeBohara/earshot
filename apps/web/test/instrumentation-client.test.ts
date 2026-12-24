import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** Loads the app's schemas in a fresh copy of Zod, and counts the code built from strings. */
async function functionsBuilt(before: () => Promise<unknown>): Promise<number> {
  vi.resetModules();
  vi.stubGlobal("__zod_globalConfig", undefined);
  const built = vi.fn();
  const Real = Function;
  vi.stubGlobal(
    "Function",
    class extends Real {
      constructor(...parts: string[]) {
        built();
        super(...parts);
      }
    },
  );
  await before();
  const { UtteranceFinalV2 } = await import("@earshot/core");
  expect(UtteranceFinalV2.safeParse({}).success).toBe(false);
  return built.mock.calls.length;
}

// Zod's own probe is caught and harmless, but the browser would report it on every page. The first
// expectation shows the test sees it, so the second one means something.
it("keeps Zod from trying to build code from strings, which the policy refuses", async () => {
  expect(await functionsBuilt(async () => {})).toBeGreaterThan(0);
  expect(await functionsBuilt(() => import("../instrumentation-client"))).toBe(0);
});
