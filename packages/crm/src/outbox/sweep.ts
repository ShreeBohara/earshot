// The sweep (Phase 6 spec §4.5; docs/adr/0040): whatever a job's own start missed. The edge Worker
// runs it every minute while somebody is using Earshot, and every hour from its cron (docs/adr/0075).
//
// - A `pending` job more than 2 minutes past `not_before` whose instance doesn't exist (its
//   dispatch was lost) is started.
// - An eligible approval with no job (a seal or a review whose job insert didn't happen) gets one,
//   and it's started.
// - A job whose instance errored, or ended or vanished without a result, is failed (`unknown`,
//   retryable): a `syncing` job with `proposal.sync_failed` in its session's log, its audit row,
//   and a checkpoint; a `pending` one (never claimed, so nothing in the log) in its row alone.
//
// Finding jobs across workspaces is the one thing row-level security forbids the app's role, so
// candidates come from migration 0021's function, which answers ids and states only; each job is
// then handled in its own transaction as its session's user. Without a usable audit signing key
// nothing is started or failed (failing closed): jobs stay `pending`, and a later sweep tries
// again. Two sweeps at once are harmless: an instance id can't start twice, and every change to a
// job is checked against its state under the session's lock.
import { proposalsProjection, replay } from "@earshot/events";
import type { StartReport } from "./dispatch";
import type { SyncIO, SyncParams, SyncStore } from "./io";
import { makeSyncJobs } from "./jobs";
import { failedPayload } from "./log";
import { foldJob } from "./plan";

/** One row of migration 0021's function: a job due or stuck, or a user with approvals missing jobs. */
export interface SweepCandidate {
  readonly workspaceId: string;
  /** The session's user, whose transaction handles it. */
  readonly userId: string;
  /** Null for `missing`. */
  readonly jobId: string | null;
  readonly state: "pending" | "syncing" | "missing";
}

/** A Workflow instance's status, or `missing` when there's no such instance. */
export type InstanceState =
  | "queued"
  | "running"
  | "paused"
  | "errored"
  | "terminated"
  | "complete"
  | "waiting"
  | "waitingForPause"
  | "rollingBack"
  | "unknown"
  | "missing";

/** What the sweep asks of the Workflow: an instance's status, and starting jobs. */
export interface SyncInstances {
  status(params: SyncParams): Promise<InstanceState>;
  start(jobs: readonly SyncParams[]): Promise<StartReport>;
}

/** Statuses of an instance that's still going (or may be): the sweep leaves its job alone. */
const LIVE: ReadonlySet<InstanceState> = new Set([
  "queued",
  "running",
  "paused",
  "waiting",
  "waitingForPause",
  "rollingBack",
  "unknown",
]);

/** How many candidates one sweep handles (target). */
export const SWEEP_LIMIT = 100;

export interface SweepDeps {
  readonly io: SyncIO;
  /** Migration 0021's function: due and stuck jobs, and users with approvals missing jobs. */
  readonly candidates: (now: Date, limit: number) => Promise<readonly SweepCandidate[]>;
  readonly instances: SyncInstances;
  readonly limit?: number;
}

export interface SweepReport {
  readonly candidates: number;
  /** Jobs started, whether lost or just made. */
  readonly started: number;
  /** Jobs made for approvals that had none. */
  readonly made: number;
  /** Jobs failed because their instance errored, ended, or vanished. */
  readonly failed: number;
  /** Candidates that couldn't be handled this time (logged by the caller, tried next sweep). */
  readonly errors: number;
  /** False when there was no usable signing key, so nothing was started or failed. */
  readonly signing: boolean;
}

/**
 * Makes the jobs the sweep owes the transaction's workspace: one for each approval
 * `missedApprovals` finds, as the seal or the review would have made it.
 */
export async function makeMissedJobs(store: SyncStore, now: Date): Promise<readonly SyncParams[]> {
  const missed = await store.missedApprovals(now);
  const bySession = new Map<string, Set<string>>();
  for (const { sessionId, proposalId } of missed) {
    bySession.set(sessionId, (bySession.get(sessionId) ?? new Set()).add(proposalId));
  }
  const made: SyncParams[] = [];
  for (const [sessionId, proposalIds] of bySession) {
    const { proposals } = replay(await store.log(sessionId), { proposals: proposalsProjection });
    made.push(
      ...(await makeSyncJobs(
        store,
        sessionId,
        proposals.filter((proposal) => proposalIds.has(proposal.proposalId)),
      )),
    );
  }
  return made;
}

/** Runs one sweep: see the top of this file. */
export async function sweepSync(deps: SweepDeps): Promise<SweepReport> {
  const { io, instances } = deps;
  const now = io.now();
  const signer = await io.signer();
  const rows = await deps.candidates(now, deps.limit ?? SWEEP_LIMIT);
  let started = 0;
  let made = 0;
  let failed = 0;
  let errors = 0;

  for (const row of rows) {
    const tenant = { userId: row.userId, workspaceId: row.workspaceId };
    try {
      if (row.state === "missing") {
        const jobs = await io.withTenant(tenant, (store) => makeMissedJobs(store, now));
        made += jobs.length;
        if (signer !== null && jobs.length > 0) started += (await instances.start(jobs)).started;
        continue;
      }
      if (signer === null || row.jobId === null) continue;
      const jobId = row.jobId;
      const job = await io.withTenant(tenant, (store) => store.job(jobId));
      if (job === null || job.state !== row.state) continue;
      const params: SyncParams = { jobId, workspaceId: row.workspaceId, attempt: job.attempt };
      const status = await instances.status(params);
      if (LIVE.has(status)) continue;

      if (job.state === "pending") {
        if (status === "missing") {
          started += (await instances.start([params])).started;
          continue;
        }
        const changed = await io.withTenant(tenant, (store) =>
          store.updateJob(
            jobId,
            {
              state: "failed",
              errorKind: "unknown",
              lastError: status === "errored" ? "instance_errored" : "instance_ended",
              finishedAt: now,
            },
            { states: ["pending"], attempt: job.attempt },
          ),
        );
        if (changed) failed += 1;
        continue;
      }

      // A syncing job whose instance is gone: its attempt ends in the log as well as the row.
      const ended = await io.withTenant(tenant, async (store) => {
        const session = await store.sessionOf(job.proposalId);
        if (session === null) return false;
        const log = await store.log(session.sessionId, { lock: true });
        const current = await store.job(jobId);
        if (current?.state !== "syncing" || current.attempt !== job.attempt) return false;
        const sync = foldJob(log, current.proposalId)?.proposal.sync ?? null;
        if (
          sync?.jobId === current.id &&
          sync.attempt === current.attempt &&
          sync.state === "syncing"
        ) {
          const payload = failedPayload(
            current,
            current.attempt,
            { kind: "fail", error: "unknown", code: "instance_lost", field: null },
            [],
          );
          const appended = await store.appendSyncEvents(
            session.sessionId,
            [{ type: "proposal.sync_failed", payload }],
            current.connectionId,
            { signer, now, newId: () => io.newId() },
          );
          if (!appended.ok) return false;
        }
        return store.updateJob(
          jobId,
          {
            state: "failed",
            errorKind: "unknown",
            lastError: current.progress.sender !== null ? "delivery_unknown" : "instance_lost",
            finishedAt: now,
          },
          { states: ["syncing"], attempt: current.attempt },
        );
      });
      if (ended) failed += 1;
    } catch {
      errors += 1;
    }
  }
  return { candidates: rows.length, started, made, failed, errors, signing: signer !== null };
}
