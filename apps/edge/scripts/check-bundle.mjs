// Fails the build if test-only code reached the production bundle (dist/index.js, from
// `wrangler deploy --dry-run`): `@earshot/agent`'s cassettes or `@earshot/evals` (its scripts,
// scenarios, and cassettes), which only src/e2e.ts and the tests import, PGlite, which only the
// Node tests use, `@earshot/crm`'s `testing` and `conformance` subpaths (MemoryCrm, the engine
// simulator, the outbox's world in memory, and the suite), which only the tests use, or
// `@earshot/calendar/node`, the calendar fetch for Node.
import { readFileSync } from "node:fs";

const bundle = readFileSync(new URL("../dist/index.js", import.meta.url), "utf8");
const forbidden = [
  // Production extraction and recap have no provider HTTP client (ADR-0048).
  "api.anthropic.com",
  "api.groq.com",
  "gateway.ai.cloudflare.com",
  "/v1/e2e/cassette",
  "createCassetteFetch",
  "CassetteMissError",
  "demo-turn-1",
  // @earshot/agent/testing's scripted recap model (Phase 5 WP10): its unbacked sentence.
  "they'll sign the contract by Monday",
  "PGlite",
  // @earshot/evals: a script's title, and the e2e scenario route's path.
  "Acme Dynamics wants two more plants",
  "/v1/e2e/scenario",
  // @earshot/crm/testing: MemoryCrm's API, the engine simulator, and the outbox's world in memory.
  "https://memory-crm.test",
  "https://twenty.fake.test",
  "the engine is stuck: no task can run",
  "the memory world has no CRM for connections",
  // @earshot/crm/conformance: the suite's own words.
  "lost responses",
  // @earshot/calendar/node: the Node fetch. The Worker fetches calendars with workerd's own fetch,
  // which can't reach private addresses (docs/adr/0060).
  "EARSHOT_ADDRESS_REFUSED",
];
const found = forbidden.filter((marker) => bundle.includes(marker));
if (found.length > 0) {
  console.error(`dist/index.js contains forbidden provider or test code: ${found.join(", ")}`);
  process.exit(1);
}
console.log(
  `dist/index.js: ${(bundle.length / 1e6).toFixed(1)} MB, no provider endpoints or test fixtures`,
);
