import { MAX_SYNC_ATTEMPTS, SyncRouteRequest } from "@earshot/core";
import { retryableKind, type SyncParams } from "@earshot/crm/outbox";
import type { withViewerTenant } from "../auth/viewer";
import type { Viewer } from "../auth/viewer-core";
import { isCrossSite, noStoreJson, readJsonBody } from "../keys/http";
import { ownJob, storeForReview, validSyncId } from "./review-plan";

export async function retryRoute(
  viewer: Viewer,
  request: Request,
  sessionId: string,
  jobId: string,
  deps: {
    tenant: typeof withViewerTenant;
    retry: (params: SyncParams) => Promise<{ ok: boolean; reason?: string }>;
  },
) {
  if (isCrossSite(request) || request.headers.get("origin") !== new URL(request.url).origin)
    return noStoreJson(403, { error: "forbidden" });
  if (!validSyncId(jobId) || !validSyncId(sessionId))
    return noStoreJson(404, { error: "not_found" });
  const body = SyncRouteRequest.safeParse(await readJsonBody(request, 512));
  if (!body.success) return noStoreJson(400, { error: "invalid_request" });
  const found = await deps.tenant(
    (tx) => ownJob(storeForReview(tx, viewer.workspaceId), sessionId, jobId, viewer),
    viewer,
  );
  if (!found) return noStoreJson(404, { error: "not_found" });
  const { job, proposal } = found;
  const sync = proposal.sync;
  if (
    job.state !== "failed" ||
    job.attempt !== body.data.attempt ||
    sync?.state !== "failed" ||
    sync.jobId !== job.id ||
    sync.reviewId !== job.reviewId ||
    sync.attempt !== job.attempt
  )
    return noStoreJson(409, { error: "stale" });
  if (job.attempt >= MAX_SYNC_ATTEMPTS || !sync.error.retryable || !retryableKind(job.errorKind))
    return noStoreJson(409, { error: "not_retryable" });
  try {
    const result = await deps.retry({
      workspaceId: viewer.workspaceId,
      jobId: job.id,
      attempt: job.attempt,
    });
    if (!result.ok)
      return noStoreJson(result.reason === "unavailable" ? 503 : 409, {
        error: result.reason === "unavailable" ? "unavailable" : "stale",
      });
    return noStoreJson(202, { attempt: job.attempt + 1 });
  } catch {
    return noStoreJson(503, { error: "unavailable" });
  }
}
