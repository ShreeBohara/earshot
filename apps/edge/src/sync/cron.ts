// The hourly sweep (docs/adr/0040, docs/adr/0075), from the edge Worker's `scheduled()`: jobs whose
// own start missed, if the watch didn't hear of them or gave up on them. It doesn't go through the
// watch's object, so it holds when that fails. Without `DATABASE_URL` (zero-setup development) it
// does nothing; without a usable audit signing key it starts and fails nothing, and logs why.
import type { SweepReport } from "@earshot/crm/outbox";
import { createLogger } from "../log";
import { sweepJobs } from "./check";
import { onPool } from "./io";

/** Runs one sweep; null when there's no database to sweep. */
export async function runSweep(env: Env): Promise<SweepReport | null> {
  const report = await onPool(env, sweepJobs);
  if (report === null) createLogger().info("sync sweep skipped", { reason: "no_database_url" });
  return report;
}
