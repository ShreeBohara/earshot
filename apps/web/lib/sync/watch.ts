// Telling the edge Worker that somebody is using a workspace (docs/adr/0075): it follows the
// workspace's sync jobs and its CRM while they are, and lets the database sleep once they've gone.
import "server-only";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { log } from "../auth";
import { errorSummary } from "../log";

/** One call per workspace in this long (target); the edge counts a call for a minute. */
const TELL_EVERY_MS = 30_000;

/** The part of the edge Worker's RPC surface this calls (apps/edge/src/index.ts). */
interface EdgeRpc {
  watchWorkspace(workspaceId: string): Promise<void>;
}

/** When this isolate last told the edge of each workspace. */
const toldAt = new Map<string, number>();

/** The request's Cloudflare context; null outside a Worker, as in a unit test. */
function cloudflare() {
  try {
    return getCloudflareContext();
  } catch {
    return null;
  }
}

/**
 * Every signed-in request calls this (lib/auth/viewer.ts). None waits for it or fails with it. Without
 * a DATABASE_URL (zero-setup development) there's nothing to tell: the web app's own timers do this.
 */
export function workspaceActive(workspaceId: string): void {
  if (Date.now() - (toldAt.get(workspaceId) ?? 0) < TELL_EVERY_MS) return;
  const context = cloudflare();
  if (!context?.env.DATABASE_URL) return;
  toldAt.set(workspaceId, Date.now());
  context.ctx.waitUntil(tell(context.env.EDGE as unknown as EdgeRpc, workspaceId));
}

async function tell(edge: EdgeRpc, workspaceId: string): Promise<void> {
  try {
    await edge.watchWorkspace(workspaceId);
  } catch (error) {
    // The next request tells it again. If there's none, the hourly sweep still finds lost jobs.
    toldAt.delete(workspaceId);
    log.warn("the edge Worker didn't hear that a workspace is in use", errorSummary(error));
  }
}
