// Starting jobs (Phase 6 spec decision 1, §4.5; docs/adr/0040): one Workflow instance per attempt,
// `sync-<jobId>-<attempt>`, whose id can't be used twice within the Workflow's retention, so a job
// started twice (a dispatch and a sweep, two sweeps, a double click on Retry) runs once.
import { MAX_SYNC_ATTEMPTS } from "@earshot/core";
import type { SyncParams } from "./io";

/** The most jobs one `dispatchSync` call starts: `createBatch`'s limit. */
export const MAX_DISPATCH = 100;

/** `createBatch`'s per-instance code for an id that exists already: started before. */
export const INSTANCE_EXISTS = 10405;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A job attempt's Workflow instance id: at most 44 characters, as Workflows allow. */
export function instanceId(params: Pick<SyncParams, "jobId" | "attempt">): string {
  return `sync-${params.jobId}-${params.attempt}`;
}

/**
 * The params of one job attempt, or null for anything else: exactly `jobId` and `workspaceId`
 * (lowercase UUIDs) and `attempt` (1 to 20), with nothing more, so an RPC caller can't slip
 * anything into a Workflow's state.
 */
export function parseSyncParams(value: unknown): SyncParams | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (keys.join(",") !== "attempt,jobId,workspaceId") return null;
  const { jobId, workspaceId, attempt } = record;
  if (typeof jobId !== "string" || !UUID.test(jobId)) return null;
  if (typeof workspaceId !== "string" || !UUID.test(workspaceId)) return null;
  if (
    !Number.isInteger(attempt) ||
    (attempt as number) < 1 ||
    (attempt as number) > MAX_SYNC_ATTEMPTS
  ) {
    return null;
  }
  return { jobId, workspaceId, attempt: attempt as number };
}

/** Why a dispatch was refused, answered rather than thrown. */
export type DispatchRefusal = { readonly ok: false; readonly reason: "too_many" | "invalid_job" };

/** The distinct jobs of a dispatch, or why it's refused: more than 100, or one that isn't params. */
export function dispatchList(jobs: unknown): SyncParams[] | DispatchRefusal {
  if (!Array.isArray(jobs) || jobs.length > MAX_DISPATCH) return { ok: false, reason: "too_many" };
  const parsed: SyncParams[] = [];
  const seen = new Set<string>();
  for (const job of jobs) {
    const params = parseSyncParams(job);
    if (params === null) return { ok: false, reason: "invalid_job" };
    const id = instanceId(params);
    if (!seen.has(id)) {
      seen.add(id);
      parsed.push(params);
    }
  }
  return parsed;
}

/** What starting a list of jobs did: started now, started before, or not started (an error). */
export interface StartReport {
  readonly started: number;
  readonly existing: number;
  readonly failed: number;
}
