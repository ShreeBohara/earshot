import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { readAuthConfig } from "../apps/web/lib/auth/config";
import { signUpPolicy } from "../apps/web/lib/auth/invites";
import { isDevTicketSecret, MIN_TICKET_SECRET_BYTES } from "../packages/core/src/session-ticket";
import { loadAuditSigningKey, parseRetiredAuditKeys } from "../packages/keys/src/audit-signing";
import { crmMasterKey, twentyOrigin } from "../packages/keys/src/crm";
import { parseTarget, renderDeployment, type Target, webOrigin } from "./render-wrangler";

type Env = Readonly<Record<string, string | undefined>>;
type Bindings = Record<string, string>;

/** Cloudflare's limit for one variable or secret of a Worker is 5 KB. */
const MAX_SECRET_BYTES = 5_000;

export class DeployConfigError extends Error {}

export function need(value: unknown, name: string): asserts value {
  if (!value) throw new DeployConfigError(`Invalid or missing deployment setting: ${name}`);
}

export function required(env: Env, name: string): string {
  const value = env[name]?.trim();
  need(value, name);
  return value;
}

export function databaseUrl(value: string, name: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new DeployConfigError(`Invalid or missing deployment setting: ${name}`);
  }
  need(
    (parsed.protocol === "postgres:" || parsed.protocol === "postgresql:") &&
      parsed.hostname &&
      parsed.username &&
      parsed.password &&
      parsed.pathname.length > 1 &&
      !parsed.hash &&
      !/\s/.test(value) &&
      parsed.searchParams.getAll("sslmode").length === 1 &&
      ["require", "verify-ca", "verify-full"].includes(parsed.searchParams.get("sslmode") ?? ""),
    name,
  );
  return parsed;
}

/** Neon uses the same endpoint name with -pooler appended to its first DNS label. */
function sameDatabase(direct: URL, pooled: URL, requirePooler: boolean): boolean {
  const dot = direct.hostname.indexOf(".");
  if (dot < 1 || direct.pathname !== pooled.pathname || direct.port !== pooled.port) return false;
  const pooler = `${direct.hostname.slice(0, dot)}-pooler${direct.hostname.slice(dot)}`;
  return pooled.hostname === pooler || (!requirePooler && pooled.hostname === direct.hostname);
}

function matchedPair(env: Env, a: string, b: string): [string, string] | null {
  const one = env[a]?.trim();
  const two = env[b]?.trim();
  if (!one && !two) return null;
  need(one, a);
  need(two, b);
  return [one, two];
}

export async function prepareDeployment(target: Target, env: Env) {
  const workersSubdomain = required(env, "CF_WORKERS_SUBDOMAIN");
  need(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(workersSubdomain), "CF_WORKERS_SUBDOMAIN");
  need(/^[a-f0-9]{32}$/i.test(required(env, "CLOUDFLARE_ACCOUNT_ID")), "CLOUDFLARE_ACCOUNT_ID");
  required(env, "CLOUDFLARE_API_TOKEN");
  if (target.kind === "pr") {
    required(env, "NEON_API_KEY");
    need(/^[a-z0-9-]{1,100}$/i.test(required(env, "NEON_PROJECT_ID")), "NEON_PROJECT_ID");
  }
  const origin = webOrigin(target, workersSubdomain);

  const ticket = required(env, "EARSHOT_SESSION_TICKET_SECRET");
  need(
    !isDevTicketSecret(ticket) &&
      new TextEncoder().encode(ticket).length >= MIN_TICKET_SECRET_BYTES,
    "EARSHOT_SESSION_TICKET_SECRET",
  );
  const audit = required(env, "EARSHOT_AUDIT_SIGNING_KEY");
  const signer = await loadAuditSigningKey(
    { EARSHOT_AUDIT_SIGNING_KEY: audit },
    { development: false },
  );
  need(signer.status === "configured", "EARSHOT_AUDIT_SIGNING_KEY");
  const crm = required(env, "EARSHOT_CRM_MASTER_KEY");
  need(
    await crmMasterKey({ EARSHOT_CRM_MASTER_KEY: crm }).catch(() => null),
    "EARSHOT_CRM_MASTER_KEY",
  );

  const origins = (env.EARSHOT_TWENTY_ORIGINS?.trim() || "").split(",").map((item) => item.trim());
  const twentyOrigins = origins.length === 1 && origins[0] === "" ? "" : origins.join(",");
  if (twentyOrigins !== "") {
    need(
      origins.every(
        (item) => twentyOrigin(item, { EARSHOT_TWENTY_ORIGINS: twentyOrigins }, false) === item,
      ),
      "EARSHOT_TWENTY_ORIGINS",
    );
  }

  const shared: Bindings = {
    EARSHOT_SESSION_TICKET_SECRET: ticket,
    EARSHOT_AUDIT_SIGNING_KEY: audit,
    EARSHOT_CRM_MASTER_KEY: crm,
  };
  if (target.kind === "production") {
    const pooled = required(env, "DATABASE_URL_PRODUCTION");
    const direct = databaseUrl(
      required(env, "DATABASE_URL_PRODUCTION_DIRECT"),
      "DATABASE_URL_PRODUCTION_DIRECT",
    );
    need(!direct.hostname.split(".")[0]?.endsWith("-pooler"), "DATABASE_URL_PRODUCTION_DIRECT");
    const worker = databaseUrl(pooled, "DATABASE_URL_PRODUCTION");
    need(sameDatabase(direct, worker, false), "DATABASE_URL_PRODUCTION");
    // The practice database. Previews are copies of it, so production goes without when there's none.
    const practice = env.DATABASE_URL_DEV_DIRECT?.trim();
    if (practice) {
      const dev = databaseUrl(practice, "DATABASE_URL_DEV_DIRECT");
      need(
        !dev.hostname.split(".")[0]?.endsWith("-pooler") &&
          !sameDatabase(dev, worker, false) &&
          dev.hostname !== direct.hostname &&
          dev.hostname !== worker.hostname,
        "DATABASE_URL_DEV_DIRECT",
      );
    }
    shared.DATABASE_URL = pooled;
  }
  const hubspot = matchedPair(env, "HUBSPOT_USER_CLIENT_ID", "HUBSPOT_USER_CLIENT_SECRET");
  if (hubspot) {
    shared.HUBSPOT_USER_CLIENT_ID = hubspot[0];
    shared.HUBSPOT_USER_CLIENT_SECRET = hubspot[1];
    shared.HUBSPOT_USER_REDIRECT_URI = `${origin}/api/crm/hubspot/callback`;
  }

  const web: Bindings = { ...shared };
  const auth = required(env, "BETTER_AUTH_SECRET");
  try {
    readAuthConfig({ BETTER_AUTH_SECRET: auth, BETTER_AUTH_URL: origin }, "production");
  } catch {
    throw new DeployConfigError("Invalid or missing deployment setting: BETTER_AUTH_SECRET");
  }
  web.BETTER_AUTH_SECRET = auth;
  let signInMethods = 0;
  for (const [a, b] of [
    ["RESEND_API_KEY", "EMAIL_FROM"],
    ["GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"],
    ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
  ] as const) {
    const pair = matchedPair(env, a, b);
    if (!pair) continue;
    [web[a], web[b]] = pair;
    signInMethods += 1;
  }
  // The beta is invite-only (docs/adr/0072). Production needs a way to sign in and somebody to
  // invite, or nobody gets in. A preview may leave both out, and then nobody new gets in there.
  const invited = env.EARSHOT_INVITED_EMAILS?.trim();
  if (target.kind === "production") {
    need(
      signInMethods > 0,
      "a way to sign in (EMAIL_FROM with RESEND_API_KEY, or a GitHub or Google client)",
    );
    need(invited, "EARSHOT_INVITED_EMAILS");
  }
  if (invited) {
    // Stricter than the Worker, which skips an entry it can't read and lets `*` admit anyone.
    const policy = signUpPolicy(invited, { hosted: true });
    need(
      policy.kind === "invited" &&
        policy.emails.size > 0 &&
        policy.ignored === 0 &&
        Buffer.byteLength(invited) <= MAX_SECRET_BYTES,
      "EARSHOT_INVITED_EMAILS",
    );
    web.EARSHOT_INVITED_EMAILS = invited;
  }
  const retired = env.EARSHOT_AUDIT_RETIRED_KEYS?.trim();
  if (retired) {
    let valid = false;
    try {
      const keys = parseRetiredAuditKeys(retired);
      valid = keys.every(
        (key) => key.kid !== signer.signer.kid && key.x !== signer.signer.publicKey.x,
      );
    } catch {
      // The error only names the setting, even if a private JWK was pasted into it.
    }
    need(valid, "EARSHOT_AUDIT_RETIRED_KEYS");
    web.EARSHOT_AUDIT_RETIRED_KEYS = retired;
  }

  return { edge: shared, web, workersSubdomain, twentyOrigins };
}

export function stageSecrets(directory: string, prepared: { edge: Bindings; web: Bindings }) {
  mkdirSync(directory, { mode: 0o700 });
  try {
    for (const worker of ["web", "edge"] as const) {
      writeFileSync(join(directory, `${worker}.json`), JSON.stringify(prepared[worker]), {
        flag: "wx",
        mode: 0o600,
      });
    }
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

export function stagePreviewDatabase(directory: string, direct: string, pooled: string) {
  const directUrl = databaseUrl(direct, "preview direct database");
  const pooledUrl = databaseUrl(pooled, "preview pooled database");
  need(sameDatabase(directUrl, pooledUrl, true), "preview database endpoint pair");
  const workers = ["web", "edge"] as const;
  const manifests = workers.map((worker) => {
    const file = join(directory, `${worker}.json`);
    const bindings = JSON.parse(readFileSync(file, "utf8")) as Bindings;
    need(bindings.DATABASE_URL === undefined, "preview Worker database");
    return { file, bindings };
  });
  for (const { file, bindings } of manifests) {
    writeFileSync(file, JSON.stringify({ ...bindings, DATABASE_URL: pooled }));
  }
  writeFileSync(join(directory, "preview-direct"), direct, { flag: "wx", mode: 0o600 });
}

async function main() {
  const { values } = parseArgs({
    options: { target: { type: "string" }, sha: { type: "string" }, directory: { type: "string" } },
  });
  need(values.target && values.sha && values.directory, "preflight arguments");
  need(/^[a-f0-9]{40,64}$/i.test(values.sha), "deployment revision");
  const target = parseTarget(values.target);
  const prepared = await prepareDeployment(target, process.env);
  renderDeployment(target, values.sha, prepared);
  stageSecrets(values.directory, prepared);
  console.log("Deployment settings validated for both Workers.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch((error: unknown) => {
    console.error(
      error instanceof DeployConfigError ? error.message : "Deployment preparation failed.",
    );
    process.exitCode = 1;
  });
}
