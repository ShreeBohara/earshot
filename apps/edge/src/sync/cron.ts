// The sweep's cron trigger (Phase 6 spec §4.5; docs/adr/0040): every minute (target), on the edge
// Worker's `scheduled()`. One pool for the whole sweep, ended after it (ADR-0018). Without
// `DATABASE_URL` (zero-setup development) it does nothing; without a usable audit signing key it
// starts and fails nothing, and logs why.
import { type SweepReport, sweepSync } from "@earshot/crm/outbox";
import { createPoolDb, syncSweepCandidates } from "@earshot/db";
import { auditSecrets } from "../config";
import { createLogger } from "../log";
import { edgeSyncIO, workflowInstances } from "./io";

/** Runs one sweep; null when there's no database to sweep. */
export async function runSweep(env: Env, ctx: ExecutionContext): Promise<SweepReport | null> {
  const url = env.DATABASE_URL?.trim();
  const log = createLogger([...(url ? [url] : []), ...auditSecrets(env)]);
  if (!url) {
    log.info("sync sweep skipped", { reason: "no_database_url" });
    return null;
  }
  const db = createPoolDb(url);
  try {
    const report = await sweepSync({
      io: edgeSyncIO(env, () => db),
      candidates: (now, limit) => syncSweepCandidates(db, now, limit),
      instances: workflowInstances(env.SYNC),
    });
    if (!report.signing) log.warn("sync sweep can't sign audit checkpoints: nothing started");
    log.info("sync sweep", { ...report });
    return report;
  } finally {
    ctx.waitUntil(db.$client.end());
  }
}
