// The sweep's candidates (Phase 6 WP3, spec §4.5; docs/adr/0040): migration 0021's function, the
// one place the app's role sees across workspaces, called as that role so its grant is what lets
// it. It answers ids and states only; `sweepSync` (`@earshot/crm/outbox`) handles each row in a
// transaction of its own, as the session's user.
import type { SweepCandidate } from "@earshot/crm/outbox";
import { sql, type TablesRelationalConfig } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { TENANT_ROLE } from "./tenant";

/** The most rows one call answers, as the function caps it. */
export const MAX_SWEEP_CANDIDATES = 500;

const STATES: ReadonlySet<string> = new Set(["pending", "syncing", "missing"]);

/**
 * Due and stuck jobs, and users with approvals missing their jobs, across workspaces, at most
 * `limit` (`sync_sweep_candidates`, migration 0021), as of `now`. Advances the database cursor in
 * its own transaction as the app's role, before any candidate is handled.
 */
export async function syncSweepCandidates<
  TQueryResult extends PgQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
>(
  db: PgDatabase<TQueryResult, TFullSchema, TSchema>,
  now: Date,
  limit: number,
): Promise<SweepCandidate[]> {
  const capped = Math.max(0, Math.min(MAX_SWEEP_CANDIDATES, Math.floor(limit)));
  return db.transaction(async (tx) => {
    await tx.execute(sql.raw(`set local role ${TENANT_ROLE}`));
    const result: unknown = await tx.execute(
      sql`select workspace_id::text as "workspaceId", user_id as "userId", job_id::text as "jobId", state
            from public.sync_sweep_candidates(${now.toISOString()}::timestamptz, ${capped}::integer)`,
    );
    const rows = (
      Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? [])
    ) as {
      workspaceId: string;
      userId: string;
      jobId: string | null;
      state: string;
    }[];
    return rows.flatMap((row) =>
      STATES.has(row.state)
        ? [
            {
              workspaceId: row.workspaceId,
              userId: row.userId,
              jobId: row.jobId,
              state: row.state as SweepCandidate["state"],
            },
          ]
        : [],
    );
  });
}
