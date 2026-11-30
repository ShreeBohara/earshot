import { MAX_REVIEW_REQUEST_BYTES, ReviewRouteRequest } from "@earshot/core";
import { withViewer, withViewerTenant } from "@/lib/auth/viewer";
import { isCrossSite, noStoreJson, readJsonBody } from "@/lib/keys/http";
import {
  ownJob,
  previewDecision,
  renderJob,
  storeForReview,
  validSyncId,
} from "@/lib/sync/review-plan";

export const POST = withViewer<RouteContext<"/api/sessions/[id]/sync/preview">>(
  async (viewer, request, { params }) => {
    if (isCrossSite(request) || request.headers.get("origin") !== new URL(request.url).origin)
      return noStoreJson(403, { error: "forbidden" });
    const { id } = await params;
    if (!validSyncId(id)) return noStoreJson(404, { error: "not_found" });
    const input = await readJsonBody(request, MAX_REVIEW_REQUEST_BYTES);
    const read = ReviewRouteRequest.safeParse(input);
    const review =
      read.success &&
      read.data.reviews.length === 1 &&
      !read.data.snoozes.length &&
      !read.data.preview
        ? read.data.reviews[0]
        : undefined;
    const jobId =
      input &&
      typeof input === "object" &&
      Object.keys(input).length === 1 &&
      "jobId" in input &&
      typeof input.jobId === "string" &&
      validSyncId(input.jobId)
        ? input.jobId
        : null;
    if (!review && !jobId) return noStoreJson(400, { error: "invalid_request" });
    const result = await withViewerTenant(async (tx) => {
      const store = storeForReview(tx, viewer.workspaceId);
      if (review) return previewDecision(store, id, viewer, review, new Date());
      const found = jobId && (await ownJob(store, id, jobId, viewer));
      return found ? renderJob(store, found.job, id, viewer.user.id) : null;
    }, viewer);
    return result
      ? noStoreJson(200, result.preview)
      : noStoreJson(409, { error: "preview_unavailable" });
  },
);
