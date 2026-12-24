// What the edge Worker's watch asks Postgres (docs/adr/0075): which of the workspaces it's watching
// have nothing left to follow up. Row-level security limits each question to one workspace.
import { and, eq, inArray } from "drizzle-orm";
import { type MirrorDb, mirrorDue } from "./mirror/poll";
import { crmConnections, syncJobs } from "./schema";
import { withTenant } from "./tenant";

/**
 * The workspaces with nothing left to follow up: no sync job waiting to start or being written, and
 * no CRM records still to read.
 */
export async function settledWorkspaces(
  db: MirrorDb,
  workspaceIds: readonly string[],
  now: Date,
): Promise<Set<string>> {
  const settled = new Set<string>();
  for (const workspaceId of workspaceIds) {
    const open = await withTenant(
      db,
      { workspaceId, userId: "earshot:watch" },
      async (tx) => {
        const [job] = await tx
          .select({ id: syncJobs.id })
          .from(syncJobs)
          .where(
            and(
              eq(syncJobs.workspaceId, workspaceId),
              inArray(syncJobs.state, ["pending", "syncing"]),
            ),
          )
          .limit(1);
        if (job) return true;
        const [connection] = await tx
          .select({ id: crmConnections.id })
          .from(crmConnections)
          .where(and(eq(crmConnections.workspaceId, workspaceId), mirrorDue(now)))
          .limit(1);
        return connection !== undefined;
      },
      "read only",
    );
    if (!open) settled.add(workspaceId);
  }
  return settled;
}
