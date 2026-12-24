// Fails the build if development-only code reached the OpenNext Worker bundle. `next dev` runs
// PGlite in process (lib/db/dev.ts); production builds must compile it out (docs/adr/0018). The
// capture screen's fake mode (lib/capture/dev/: the fake speech-to-text adapter and the e2e
// scenario) is development-only too, client and server, and the scan covers both.
//
// And if a page was built ahead of time. The Content Security Policy runs only the scripts that carry
// the nonce of their own response (docs/adr/0074), and such a page has none, so it would open and
// then do nothing. app/layout.tsx reads the nonce, which keeps every page rendered per visit, until
// one asks for `force-static`.
//
//   node scripts/check-worker-bundle.mjs [.open-next]
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(process.argv[2] ?? ".open-next");

// Strings that survive minification: one from lib/db/dev.ts, one from lib/repo-path.ts as used by
// lib/db/pglite.ts, and the names of PGlite's own runtime files. The serialized Next config lists
// the PGlite packages in lowercase (`serverExternalPackages`), which these don't match. Then
// @earshot/voice/testing's FAKE_STT_MARKER, and the e2e scenario route lib/capture/dev/ asks.
const MARKERS = [
  "earshot.dev-database",
  "pglite.wasm",
  "pglite.data",
  "PGlite",
  "drizzle-orm/pglite",
  "earshot.fake-stt",
  "/v1/e2e/scenario",
];
const SCANNED = /\.(?:m?js|cjs|json|wasm)$/;

/** Next's own list of what it built ahead, and the one page it always does: its last-resort error. */
const PRERENDERED = "prerender-manifest.json";
const LAST_RESORT = "/_global-error";

function* files(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* files(full);
    else if (SCANNED.test(entry.name) && entry.name !== "check-worker-bundle.mjs") yield full;
  }
}

/** The pages in one of those lists. A page has a data route; a file such as favicon.ico doesn't. */
function prerenderedPages(manifest) {
  const { routes = {}, dynamicRoutes = {} } = JSON.parse(manifest);
  return Object.entries({ ...routes, ...dynamicRoutes })
    .filter(([page, { dataRoute }]) => dataRoute && page !== LAST_RESORT)
    .map(([page]) => page);
}

const hits = [];
const builtAhead = new Set();
let manifests = 0;
let scanned = 0;
for (const file of files(root)) {
  scanned += 1;
  const text = readFileSync(file, "latin1");
  if (path.basename(file) === PRERENDERED) {
    manifests += 1;
    for (const page of prerenderedPages(text)) builtAhead.add(page);
  }
  for (const marker of MARKERS) {
    if (text.includes(marker)) hits.push(`${path.relative(root, file)}: ${marker}`);
  }
}

if (scanned === 0) {
  console.error(`check-worker-bundle: no files under ${root}; run the OpenNext build first`);
  process.exit(1);
}
if (hits.length > 0) {
  console.error("check-worker-bundle: development-only code reached the Worker bundle:");
  for (const hit of hits) console.error(`  ${hit}`);
  process.exit(1);
}
if (manifests === 0) {
  console.error(
    `check-worker-bundle: no ${PRERENDERED}, so there's no telling whether a page was built ahead`,
  );
  process.exit(1);
}
if (builtAhead.size > 0) {
  console.error(
    "check-worker-bundle: built ahead of time, so the security policy would refuse every script on it (docs/adr/0074):",
  );
  for (const page of builtAhead) console.error(`  ${page}`);
  process.exit(1);
}
console.log(
  `check-worker-bundle: ${scanned} files, no PGlite, dev-database, or fake-voice code, and no page built ahead of time`,
);
