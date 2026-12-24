// Starting sync jobs from outside the Workflow (Phase 6 spec §4.5; docs/adr/0040): the edge Worker's
// `dispatchSync` and `retrySync` RPCs for the web app's `EDGE` binding, and the flush consumer's own
// starts. Only bound Workers can call the RPCs; a bad argument is answered, not thrown, like
// `sealSessions`. Without a usable audit signing key nothing starts (failing closed): the jobs stay
// `pending`, and the sweep starts them once a key works.
import { dispatchList, parseSyncParams, retryableKind, type SyncParams } from "@earshot/crm/outbox";
import { createPoolDb } from "@earshot/db";
import { readAuditSigner } from "../config";
import { createLogger, errorName } from "../log";
import { edgeSyncIO, startJobs } from "./io";
import { watchWorkspace } from "./watch";

export type DispatchResult =
  | {
      readonly ok: true;
      /** Instances created now. */
      readonly started: number;
      /** Instances that existed already: started before. */
      readonly existing: number;
      /** Jobs not started for want of a signing key: the sweep starts them later. */
      readonly deferred: number;
      /** Instances `createBatch` refused for any other reason. */
      readonly failed: number;
    }
  | { readonly ok: false; readonly reason: "too_many" | "invalid_job" };

/**
 * Starts jobs' Workflow instances, `sync-<jobId>-<attempt>`, at most 100 a call: each job's params
 * exactly (a job, its workspace, an attempt), since the edge Worker can't read a job across
 * workspaces to find them. An instance that exists already counts as started.
 */
export async function dispatchSync(env: Env, jobs: unknown): Promise<DispatchResult> {
  const list = dispatchList(jobs);
  if (!Array.isArray(list)) return list;
  if (list.length === 0) return { ok: true, started: 0, existing: 0, deferred: 0, failed: 0 };
  if ((await readAuditSigner(env)) === null) {
    createLogger().warn("sync dispatch deferred: no usable audit signing key", {
      jobs: list.length,
    });
    return { ok: true, started: 0, existing: 0, deferred: list.length, failed: 0 };
  }
  const report = await startJobs(env.SYNC, list);
  createLogger().info("sync dispatched", { ...report });
  return { ok: true, ...report, deferred: 0 };
}

export type RetryResult =
  | { readonly ok: true; readonly attempt: number; readonly started: boolean }
  | {
      readonly ok: false;
      readonly reason: "invalid_job" | "not_found" | "stale" | "not_retryable" | "unavailable";
    };

/**
 * Retry (`POST /api/sync/:jobId/retry`, WP9): starts `sync-<jobId>-<attempt + 1>`, only for a
 * `failed` job whose latest failure offers Retry and whose attempt is the one the caller saw fail
 * (`SyncRouteRequest`'s `attempt`), so a double click starts one retry. The new attempt's claim
 * checks it all again under the session's lock.
 */
export async function retrySync(env: Env, job: unknown): Promise<RetryResult> {
  const params = parseSyncParams(job);
  if (params === null) return { ok: false, reason: "invalid_job" };
  const url = env.DATABASE_URL?.trim();
  if (!url || (await readAuditSigner(env)) === null) return { ok: false, reason: "unavailable" };
  const db = createPoolDb(url);
  try {
    const io = edgeSyncIO(env, () => db);
    const row = await io.read(params.workspaceId, (store) => store.job(params.jobId));
    if (row === null) return { ok: false, reason: "not_found" };
    if (row.state !== "failed" || row.attempt !== params.attempt)
      return { ok: false, reason: "stale" };
    if (!retryableKind(row.errorKind) || row.attempt >= 20)
      return { ok: false, reason: "not_retryable" };
    const next: SyncParams = { ...params, attempt: params.attempt + 1 };
    const report = await startJobs(env.SYNC, [next]);
    if (report.failed > 0) return { ok: false, reason: "unavailable" };
    createLogger().info("sync retried", { attempt: next.attempt, started: report.started });
    return { ok: true, attempt: next.attempt, started: report.started > 0 };
  } finally {
    await db.$client.end();
  }
}

/**
 * The flush consumer's starts, for the jobs a seal made: without a signing key they wait for the
 * sweep; a binding that fails throws, and the message is retried as its other failures are.
 *
 * It puts their workspace on the watch first (docs/adr/0075): whoever approved them may have closed
 * the tab before the seal. Without it, a job that's lost waits for the hourly sweep.
 */
export async function startSealJobs(env: Env, jobs: readonly SyncParams[]): Promise<void> {
  const [first] = jobs;
  if (first === undefined) return;
  await watchWorkspace(env, first.workspaceId).catch((error: unknown) => {
    createLogger().warn("the watch didn't hear of the seal's jobs", { cause: errorName(error) });
  });
  if ((await readAuditSigner(env)) === null) return;
  const report = await startJobs(env.SYNC, jobs);
  if (report.failed > 0) throw new Error(`createBatch refused ${report.failed} of the seal's jobs`);
}
