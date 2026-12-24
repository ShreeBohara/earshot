// Runs one command that a workflow gives credentials to. This repo is public, and so are its Actions
// logs: a command that works prints nothing, and one that fails prints what it said, without the
// deploy's settings and without email addresses. GitHub blanks out the secrets it was given, but not
//
// - a part of one, such as the password inside a database's address;
// - the address of a preview's database, which is made during the run;
// - whose Cloudflare token it is: wrangler prints that person's email address when a token isn't
//   allowed to do something.
//
//   pnpm --silent run:quietly <folder> <command> [args…]
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { findSecretFragment, redact } from "../packages/keys/src/redact";

type Settings = Readonly<Record<string, unknown>>;

const ROOT = fileURLToPath(new URL("..", import.meta.url));
/** What's shown of a long output, at each end: an error starts with its reason, a build ends with it. */
const EDGE_LINES = 40;
const MASK = "[REDACTED]";
const DATABASE_ADDRESS = /\bpostgres(?:ql)?:\/\/\S+/g;
const EMAIL_ADDRESS = /[\w.+-]{1,64}@(?:[\w-]{1,63}\.){1,8}[a-z]{2,24}\b/gi;

/** `read(value)`, or the value itself when it can't be read that way. */
function attempt(value: string, read: (value: string) => unknown): string {
  try {
    const result = read(value);
    return typeof result === "string" ? result : value;
  } catch {
    return value;
  }
}

/**
 * What a failed command said, fit for a public log. Null when a part of a credential is still in it,
 * in a form this doesn't know.
 */
export function publicOutput(output: string, ...settings: Settings[]): string | null {
  const credentials: string[] = [];
  /** What holds a credential among things anybody may see, so a part of it says nothing. */
  const around: string[] = [];
  for (const [name, raw] of settings.flatMap((one) => Object.entries(one))) {
    if (typeof raw !== "string") continue;
    const value = raw.trim();
    const address = /^postgres(?:ql)?:/.test(value) ? URL.parse(value) : null;
    if (address) {
      around.push(value, address.hostname);
      credentials.push(address.password, attempt(address.password, decodeURIComponent));
    } else if (/SECRET|TOKEN|KEY|PASSWORD|DATABASE_URL/.test(name)) {
      // A signing key is JSON, and the secret is one field of it.
      around.push(value);
      credentials.push(attempt(value, (json) => (JSON.parse(json) as { d?: unknown }).d));
    }
  }

  let text = stripVTControlCharacters(output).replace(DATABASE_ADDRESS, MASK);
  const values = [...around, ...credentials].filter(Boolean);
  for (const value of values.sort((a, b) => b.length - a.length))
    text = text.replaceAll(value, MASK);
  text = text.replace(EMAIL_ADDRESS, MASK);
  const lines = redact(text).trimEnd().split("\n");
  const cut = lines.length - 2 * EDGE_LINES;
  if (cut > 0) lines.splice(EDGE_LINES, cut, `(${cut} more lines)`);
  const shown = lines.join("\n");
  return credentials.some((credential) => findSecretFragment(shown, credential)) ? null : shown;
}

/** What `deploy-config.ts` staged for each Worker, while it's there. */
function stagedSettings(directory: string): Settings[] {
  return ["web", "edge"]
    .map((worker) => join(directory, `${worker}.json`))
    .filter((file) => existsSync(file))
    .map((file) => JSON.parse(readFileSync(file, "utf8")) as Settings);
}

function main([folder, command, ...args]: string[]): number {
  if (!folder || !command) throw new Error("usage: run-quietly.ts <folder> <command> [args…]");
  const child = spawnSync(command, args, {
    cwd: join(ROOT, folder),
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (child.status === 0) return 0;
  const said = [child.stdout, child.stderr, child.error?.message]
    .flatMap((part) => part?.trimEnd() || [])
    .join("\n");
  const staged = stagedSettings(join(process.env.RUNNER_TEMP ?? "", "earshot-deploy"));
  const text = publicOutput(said, process.env, ...staged);
  console.error(`It failed (${child.signal ?? `exit code ${child.status}`}).`);
  // The bar in front keeps the runner from reading a line as one of its own commands.
  if (text === null) console.error("What it said isn't shown: a part of a secret was in it.");
  else for (const line of text.split("\n")) console.error(`| ${line}`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
