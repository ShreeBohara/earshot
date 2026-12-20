// Builds the sample account histories, accounts.v1 (Phase 7 WP3), from the 200 debriefs on the
// Anthropic understanding and recap cassettes, at $0:
//
//   pnpm --filter @earshot/evals accounts:gen [--check]
//
// It writes accounts/accounts.v1/: one `<script>.jsonl` per debrief, and manifest.json, whose
// `sha256` is the set's hash, and prints the accounts. `--check` writes nothing and exits 1 if any
// committed file differs from a rebuild, which is what the reproduction test checks too.
// pilot.v1's scripts are left out, and pilot.v1 itself is never touched.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { accountsSetMarkdown, buildAccountsSet } from "../src/accounts/build";
import { ALL_DEBRIEFS } from "../src/understanding";
import { parseArgs } from "./args";
import { pilotScripts } from "./pilot-io";
import { readRecapCassettes, recapCassetteUrl } from "./recap-io";
import {
  cassetteFileUrl,
  readErrorLabels,
  readUnderstandingCassettes,
  scriptsSha256,
} from "./understanding-io";

const ACCOUNTS_DIR = new URL("../accounts/accounts.v1/", import.meta.url);

const fileSha256 = (url: URL) => createHash("sha256").update(readFileSync(url)).digest("hex");

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2), ["check"]);
  const started = performance.now();
  const { files, manifest } = await buildAccountsSet({
    scripts: ALL_DEBRIEFS,
    understanding: readUnderstandingCassettes().anthropic,
    labels: readErrorLabels(),
    recap: readRecapCassettes().anthropic,
    exclude: pilotScripts(),
    hashes: {
      scriptsSha256: scriptsSha256(),
      understandingCassetteSha256: fileSha256(cassetteFileUrl("anthropic")),
      recapCassetteSha256: fileSha256(recapCassetteUrl("anthropic")),
    },
  });
  const elapsed = Math.round(performance.now() - started);

  if (args.flags.has("check")) {
    const drift: string[] = [];
    const present = existsSync(ACCOUNTS_DIR) ? readdirSync(ACCOUNTS_DIR) : [];
    for (const name of present) if (!files.has(name)) drift.push(`${name} isn't built any more`);
    for (const [name, text] of files) {
      const url = new URL(name, ACCOUNTS_DIR);
      if (!existsSync(url) || readFileSync(url, "utf8") !== text) drift.push(`${name} differs`);
    }
    if (drift.length > 0) throw new Error(`accounts.v1 drifted:\n- ${drift.join("\n- ")}`);
    console.log(`accounts.v1 matches its builder (sha256 ${manifest.sha256}).`);
    return;
  }

  mkdirSync(ACCOUNTS_DIR, { recursive: true });
  for (const name of readdirSync(ACCOUNTS_DIR)) {
    if (!files.has(name)) rmSync(new URL(name, ACCOUNTS_DIR));
  }
  for (const [name, text] of files) writeFileSync(new URL(name, ACCOUNTS_DIR), text);
  console.log(`Wrote packages/evals/accounts/accounts.v1/ in ${elapsed} ms.\n`);
  console.log(accountsSetMarkdown(manifest));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
