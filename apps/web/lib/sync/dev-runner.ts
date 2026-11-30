// The development runner (Phase 6 WP3; docs/adr/0040): under zero-setup `next dev`, Postgres is
// PGlite inside this process, which the edge Worker's Workflows can't reach, so the web app runs
// each job itself, in process, after the commit that made it: the same orchestration
// (`runSyncJob`), on the same Postgres world (`postgresSyncIO`), with the demo or an allowlisted Twenty adapter, real
// timers for the window, and a small retry budget. Only under `next dev` with no DATABASE_URL:
// production builds never reach this module (lib/sync/deps.ts imports it behind
// `process.env.NODE_ENV === "development"`). WP9's end-to-end tests rely on it.
import { demoAdapter } from "@earshot/crm/demo";
import { type LocalStepOptions, LocalSyncRunner, type SyncParams } from "@earshot/crm/outbox";
import { twentyAdapter } from "@earshot/crm/twenty";
import { postgresSyncIO } from "@earshot/db";
import type { AuditSigner, CrmEnvironment } from "@earshot/keys/server";
import { localConnections } from "../crm-connections/local";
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
