import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const turbo = JSON.parse(readFileSync(new URL("../turbo.json", import.meta.url), "utf8")) as {
  tasks: Record<string, { dependsOn?: readonly string[] }>;
};

// A deploy builds the web Worker alone (`turbo run build:worker`), and `next build` checks types it
// can't check without the generated ones. CI can't catch their absence: it builds and typechecks in
// one run, and `typecheck` generates them.
it("generates the Workers' binding types before a build", () => {
  expect(turbo.tasks.build?.dependsOn).toContain("cf-typegen");
});
