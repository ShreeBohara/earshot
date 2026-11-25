// Starting the sync jobs a review request made (Phase 6 WP3, spec §4.5; docs/adr/0040). The route's
// transaction made them with its approvals; once it commits, they start, outside the request's
// answer, never failing it:
//
// - deployed, and under `next dev` with DATABASE_URL: the edge Worker's `dispatchSync` through the
//   `EDGE` binding, which starts their Workflow instances (an edge Worker that doesn't answer
//   leaves them for its sweep, a couple of minutes past their windows);
// - under zero-setup `next dev` (no DATABASE_URL), where Postgres is PGlite in this process and the
//   edge Worker can't reach it: the development runner, in process (./dev-runner.ts).
import type { SyncParams } from "@earshot/crm/outbox";
import type { Logger } from "../log";

/** Starts jobs after the commit; never throws. */
export type StartSync = (jobs: readonly SyncParams[]) => void;

/** The edge Worker's `dispatchSync` (apps/edge/src/index.ts). */
export type DispatchSync = (
  jobs: SyncParams[],
) => Promise<
  | { ok: true; started: number; existing: number; deferred: number; failed: number }
  | { ok: false; reason: "too_many" | "invalid_job" }
>;

/** The most jobs one `dispatchSync` call takes. */
export const DISPATCH_BATCH = 100;

/**
 * Asks the edge Worker to start jobs, a hundred at a time, logging what it couldn't: their jobs
 * stay `pending` for the sweep.
 */
export async function dispatchToEdge(
  dispatch: DispatchSync | undefined,
  jobs: readonly SyncParams[],
  log: Logger,
): Promise<void> {
  if (jobs.length === 0) return;
  if (dispatch === undefined) {
    log.warn("sync jobs not started: the EDGE binding is missing; the sweep starts them", {
      jobs: jobs.length,
    });
    return;
  }
  for (let at = 0; at < jobs.length; at += DISPATCH_BATCH) {
    const batch = jobs.slice(at, at + DISPATCH_BATCH).map((job) => ({
      jobId: job.jobId,
      workspaceId: job.workspaceId,
      attempt: job.attempt,
    }));
    try {
      const result = await dispatch(batch);
      if (!result.ok) log.error("sync jobs refused by the edge Worker", { reason: result.reason });
      else if (result.failed > 0 || result.deferred > 0) {
        log.warn("sync jobs left for the sweep", {
          failed: result.failed,
          deferred: result.deferred,
        });
      }
    } catch (error) {
      log.warn("sync jobs not started: the edge Worker didn't answer; the sweep starts them", {
        error,
      });
    }
  }
}
