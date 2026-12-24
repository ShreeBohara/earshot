// The sweep the hourly cron runs (./cron.ts), and the checks the watch makes while somebody is using
// Earshot (./watch-do.ts; docs/adr/0075). Nothing here needs a Workers global, so the tests run both
// in Node, against Postgres (tsconfig.node.json).
import { type SweepReport, type SyncInstances, type SyncIO, sweepSync } from "@earshot/crm/outbox";
import { externalAdapters } from "@earshot/crm/providers";
import {
  type MirrorPollOptions,
  pollWorkspaceMirrors,
  settledWorkspaces,
  syncSweepCandidates,
} from "@earshot/db";
import { errorName, type Logger } from "../log";

/** How long one check goes on reading CRMs (target); the next goes on where it stopped. */
const READ_FOR_MS = 45_000;

/** What they run on: one database, the Workflow's instances, and a way to reach each CRM. */
export interface CheckDeps {
  readonly db: MirrorPollOptions["db"];
  readonly io: SyncIO;
  readonly instances: SyncInstances;
  readonly connect: MirrorPollOptions["connect"];
  readonly log: Logger;
}

/** One sweep (docs/adr/0040): lost and dead jobs, in every workspace. */
export async function sweepJobs({ db, io, instances, log }: CheckDeps): Promise<SweepReport> {
  const report = await sweepSync({
    io,
    candidates: (now, limit) => syncSweepCandidates(db, now, limit),
    instances,
  });
  if (!report.signing) log.warn("sync sweep can't sign audit checkpoints: nothing started");
  log.info("sync sweep", { ...report });
  return report;
}

/**
 * One check: the sweep; then the changes in the CRMs of the workspaces in use; then which of those
 * workspaces have nothing left to follow up.
 */
export async function checkWorkspaces(
  workspaceIds: readonly string[],
  deps: CheckDeps,
): Promise<ReadonlySet<string>> {
  const { db, connect, log } = deps;
  try {
    await sweepJobs(deps);
  } catch (error) {
    // The CRMs can still be read, and the jobs it would have found stay open for the next check.
    log.error("sync sweep failed", { cause: errorName(error) });
  }
  await pollWorkspaceMirrors(workspaceIds, new Date(Date.now() + READ_FOR_MS), {
    db,
    adapters: externalAdapters,
    connect,
  });
  return settledWorkspaces(db, workspaceIds, new Date());
}
