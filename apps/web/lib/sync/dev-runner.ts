// The development runner (Phase 6 WP3; docs/adr/0040): under zero-setup `next dev`, Postgres is
// PGlite inside this process, which the edge Worker's Workflows can't reach, so the web app runs
// each job itself, in process, after the commit that made it: the same orchestration
// (`runSyncJob`), on the same Postgres world (`postgresSyncIO`), with the demo or an allowlisted Twenty adapter, real
// timers for the window, and a small retry budget. Only under `next dev` with no DATABASE_URL:
// production builds never reach this module (lib/sync/deps.ts imports it behind
// `process.env.NODE_ENV === "development"`). WP9's end-to-end tests rely on it.
import { type CrmContext, Limiter, PROVIDER_LIMITS, retryAfterMs } from "@earshot/crm";
import { demoAdapter } from "@earshot/crm/demo";
import {
  type LocalStepOptions,
  LocalSyncRunner,
  type SyncConnection,
  type SyncParams,
} from "@earshot/crm/outbox";
import { twentyAdapter } from "@earshot/crm/twenty";
import { crmBearer, crmNeedsReauth, postgresSyncIO, withTenant } from "@earshot/db";
import {
  type AuditSigner,
  type CrmEnvironment,
  crmMasterKey,
  fetchBoundCrm,
  twentyOrigin,
} from "@earshot/keys/server";
import type { AppDb } from "../db/types";
import type { Logger } from "../log";

export interface DevRunnerOptions extends LocalStepOptions {
  /** The process's database: PGlite under zero-setup `next dev`. */
  readonly db: AppDb;
  /** The committed development key, as `next dev` signs with. */
  readonly signer: () => Promise<AuditSigner | null>;
  readonly log: Logger;
  readonly crmEnv?: () => CrmEnvironment;
  readonly fetch?: (request: Request) => Promise<Response>;
}

const KEY = Symbol.for("earshot.dev-sync-runner");

/** PGlite is process-local. Resolve the same encrypted row and destination as ConnectionDO on every call. */
function localConnections(options: DevRunnerOptions) {
  const limits = new Map<string, Limiter>();
  return (connection: SyncConnection): CrmContext => ({
    connection: { id: connection.id, accountId: connection.accountId, apiBase: connection.apiBase },
    async fetch(request, cost) {
      const workspaceId = (connection as SyncConnection & { workspaceId?: string }).workspaceId;
      const env = options.crmEnv?.() ?? {};
      if (
        connection.provider !== "twenty" ||
        !workspaceId ||
        twentyOrigin(connection.apiBase, env, true) !== connection.apiBase ||
        new URL(request.url).origin !== connection.apiBase
      )
        return new Response(null, { status: 403 });
      const limiter = limits.get(connection.id) ?? new Limiter(PROVIDER_LIMITS.twenty);
      limits.set(connection.id, limiter);
      await limiter.waitForTurn(
        cost.kind,
        Date.now,
        (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      );
      const master = await crmMasterKey(env);
      if (!master) return new Response(null, { status: 503 });
      const tenant = { userId: "earshot:crm-worker", workspaceId };
      const binding = { ...connection, workspaceId };
      const key = await withTenant(
        options.db,
        tenant,
        (tx) => crmBearer(tx, binding, master),
        "read only",
      );
      if (!key) return new Response(null, { status: 401 });
      const reply = await fetchBoundCrm(
        request,
        connection.apiBase,
        { header: "authorization", value: `Bearer ${key}` },
        options.fetch ?? fetch,
      );
      if (reply.status === 401)
        await withTenant(options.db, tenant, (tx) => crmNeedsReauth(tx, binding));
      if (reply.status === 429)
        limiter.pause(Date.now() + limiter.pauseFor(retryAfterMs(reply.headers, Date.now())));
      return reply;
    },
  });
}

/** One runner per process, kept on globalThis so hot reloads reuse it (and its started ids). */
function runnerFor(options: DevRunnerOptions): LocalSyncRunner {
  const store = globalThis as typeof globalThis & {
    [KEY]?: { db: AppDb; runner: LocalSyncRunner };
  };
  const existing = store[KEY];
  if (existing && existing.db === options.db) return existing.runner;
  const io = postgresSyncIO({
    db: () => options.db,
    adapters: { demo: demoAdapter, twenty: twentyAdapter() },
    connect: localConnections(options),
    signer: options.signer,
  });
  const runner = new LocalSyncRunner(io, options);
  store[KEY] = { db: options.db, runner };
  return runner;
}

/** Runs jobs in process, and logs how each ended. Never throws. */
export async function runSyncInProcess(
  jobs: readonly SyncParams[],
  options: DevRunnerOptions,
): Promise<void> {
  if (jobs.length === 0) return;
  try {
    const results = await runnerFor(options).run(jobs);
    for (const result of results) {
      options.log.info("sync ran in process (development)", { ...result });
    }
  } catch (error) {
    options.log.error("sync failed in process (development)", { error });
  }
}
