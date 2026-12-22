// `pnpm live:start`: Earshot on this computer with real providers, ready for the first real test
// (docs/live-run.md). It makes a test user whose workspace holds the demo CRM, starts the web app
// and the production edge entry (not the e2e one, whose answers are canned), and opens the browser
// signed in at Settings → Keys. No key passes through here: they're typed into the browser and stay
// there. Ctrl+C stops both servers.
//
// EARSHOT_WEB_PORT and EARSHOT_EDGE_PORT move the servers; EARSHOT_NO_OPEN=1 only prints the link.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { ensureWorkspace, loadDemoCrm, schema, withTenant } from "@earshot/db";
import { eq } from "drizzle-orm";
import { openPglite } from "../lib/db/pglite";
import { LIVE_RUN_USER, PGLITE_DIR } from "./live-user";

const WEB = path.resolve(import.meta.dirname, "..");
const webPort = Number(process.env.EARSHOT_WEB_PORT || 3000);
const edgePort = Number(process.env.EARSHOT_EDGE_PORT || 8787);
const origin = `http://localhost:${webPort}`;
const edge = `http://localhost:${edgePort}`;

function stopIf(problem: string | false): void {
  if (!problem) return;
  console.error(`\n${problem}\n`);
  process.exit(1);
}

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, () => probe.close(() => resolve(true)));
  });
}

/** The test user, their workspace, and the demo CRM in it; running it again changes nothing. */
async function prepareDatabase(): Promise<void> {
  const db = await openPglite({ dataDir: PGLITE_DIR });
  try {
    const { user } = schema;
    await db
      .insert(user)
      .values({
        id: crypto.randomUUID(),
        name: "Live run",
        email: LIVE_RUN_USER,
        emailVerified: true,
      })
      .onConflictDoNothing();
    const [row] = await db.select().from(user).where(eq(user.email, LIVE_RUN_USER));
    if (!row) throw new Error("the test user wasn't saved");
    const { workspaceId } = await ensureWorkspace(db, row);
    await withTenant(db, { userId: row.id, workspaceId }, (tx) => loadDemoCrm(tx));
  } finally {
    await db.$client.close();
  }
}

const servers: ChildProcess[] = [];
let stopping = false;

function stop(code: number): void {
  if (stopping) return;
  stopping = true;
  for (const server of servers) server.kill("SIGINT");
  setTimeout(() => process.exit(code), 1_500);
}

function start(command: string, args: string[], env: Record<string, string> = {}): ChildProcess {
  const child = spawn(command, args, {
    cwd: WEB,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  servers.push(child);
  child.on("exit", (code) => {
    if (stopping) return;
    console.error(`\nA server stopped by itself (exit code ${code}). The reason is above.\n`);
    stop(1);
  });
  return child;
}

async function until(url: string): Promise<void> {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const ok = await fetch(url).then(
      (response) => response.ok,
      () => false,
    );
    if (ok) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${url} didn't answer within 3 minutes`);
}

async function main(): Promise<void> {
  for (const app of ["web", "edge"]) {
    const file = path.resolve(WEB, "..", app, ".dev.vars");
    stopIf(
      existsSync(file) &&
        `${file} changes which database and email this uses. Move it aside for this test.`,
    );
  }
  for (const port of [webPort, edgePort]) {
    stopIf(
      !(await portFree(port)) &&
        `Something is already running on port ${port}. If it's Earshot, press Ctrl+C in its terminal, then try again.`,
    );
  }
  console.log("Preparing the demo CRM…");
  await prepareDatabase();

  console.log("Starting Earshot (a minute or two the first time)…");
  await new Promise<void>((resolve, reject) => {
    spawn("pnpm", ["exec", "earshot-voice-assets", "public"], { cwd: WEB, stdio: "inherit" }).on(
      "exit",
      (code) => (code === 0 ? resolve() : reject(new Error("the voice files didn't copy"))),
    );
  });
  const next = start(path.join(WEB, "node_modules/.bin/next"), ["dev", "--port", String(webPort)], {
    BETTER_AUTH_URL: origin,
    CLOUDFLARE_INCLUDE_PROCESS_ENV: "true",
    EDGE_DEV_URL: edge,
  });
  const worker = start(process.execPath, [
    path.resolve(WEB, "../../scripts/dev-edge.mjs"),
    "src/index.ts",
    "--port",
    String(edgePort),
    "--var",
    `WEB_ORIGIN:${origin}`,
  ]);
  const links: string[] = [];
  let printed = "";
  next.stdout?.on("data", (chunk: Buffer) => {
    printed += chunk.toString("utf8");
    const lines = printed.split("\n");
    printed = lines.pop() ?? "";
    links.push(...lines.filter((line) => line.startsWith(`${origin}/api/auth/magic-link/verify?`)));
  });
  // Quiet unless something goes wrong: the servers' errors, and nothing else.
  next.stderr?.pipe(process.stderr);
  worker.stderr?.pipe(process.stderr);
  worker.stdout?.resume();
  await Promise.all([until(`${origin}/sign-in`), until(`${edge}/health`)]);

  /** Asks for a sign-in link, and reads it where the development server prints it. */
  const signInLink = async (): Promise<string> => {
    const before = links.length;
    const asked = await fetch(`${origin}/api/auth/sign-in/magic-link`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ email: LIVE_RUN_USER, callbackURL: "/settings/keys" }),
    });
    if (!asked.ok) throw new Error(`signing in answered ${asked.status}`);
    for (let tries = 0; tries < 100; tries++) {
      const link = links[before];
      if (link) return link.trim();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("the sign-in link never came");
  };
  // Open the pages the test uses once, signed in: `next dev` builds each on its first visit, which
  // can take most of a minute.
  const signedIn = await fetch(await signInLink(), { redirect: "manual" });
  const cookie = signedIn.headers
    .getSetCookie()
    .map((header) => header.split(";")[0])
    .join("; ");
  for (const page of ["/settings/keys", "/capture"]) {
    const response = await fetch(`${origin}${page}`, { headers: { cookie }, redirect: "manual" });
    if (response.status !== 200) throw new Error(`${page} answered ${response.status}`);
    await response.text();
  }
  const url = await signInLink();
  const open = process.platform === "darwin" && process.env.EARSHOT_NO_OPEN !== "1";
  if (open) spawn("open", [url], { stdio: "ignore" });
  console.log(
    [
      "",
      open
        ? "Earshot is ready, and your browser is opening it."
        : "Earshot is ready. Open this link:",
      ...(open ? ["If nothing opened, paste this link into Chrome (it works once):"] : []),
      url,
      "",
      "Next: docs/live-run.md, step 3. Leave this window open. Ctrl+C stops Earshot.",
      "",
    ].join("\n"),
  );
}

for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => stop(0));
main().catch((error: unknown) => {
  console.error(`\nEarshot didn't start: ${error instanceof Error ? error.message : error}\n`);
  stop(1);
});
