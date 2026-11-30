import type { SyncParams } from "@earshot/crm/outbox";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { withViewer, withViewerTenant } from "@/lib/auth/viewer";
import { startSyncAfterResponse } from "@/lib/sync/deps";
import { retryRoute } from "@/lib/sync/retry";

export const POST = withViewer<RouteContext<"/api/sessions/[id]/sync/[jobId]/retry">>(
  async (viewer, request, { params }) => {
    const { id, jobId } = await params;
    return retryRoute(viewer, request, id, jobId, {
      tenant: withViewerTenant,
      async retry(job) {
        const { env } = getCloudflareContext();
        if (process.env.NODE_ENV === "development" && !env.DATABASE_URL) {
          startSyncAfterResponse()([{ ...job, attempt: job.attempt + 1 }]);
          return { ok: true };
        }
        const edge = env.EDGE as unknown as
          | { retrySync?(params: SyncParams): Promise<{ ok: boolean; reason?: string }> }
          | undefined;
        return edge?.retrySync ? edge.retrySync(job) : { ok: false, reason: "unavailable" };
      },
    });
  },
);
