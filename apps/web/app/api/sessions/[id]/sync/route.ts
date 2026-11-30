import { withViewer, withViewerTenant } from "@/lib/auth/viewer";
import { loadInbox } from "@/lib/inbox/load";
import { noStoreJson } from "@/lib/keys/http";
import { validSyncId } from "@/lib/sync/review-plan";

export const GET = withViewer<RouteContext<"/api/sessions/[id]/sync">>(
  async (viewer, _request, { params }) => {
    const { id } = await params;
    if (!validSyncId(id)) return noStoreJson(404, { error: "not_found" });
    const data = await withViewerTenant(
      (tx) =>
        loadInbox(
          tx,
          { userId: viewer.user.id, workspaceId: viewer.workspaceId },
          { now: new Date(), sessionId: id },
        ),
      viewer,
    );
    return data.sessions[0]?.sealedAt
      ? noStoreJson(200, data)
      : noStoreJson(404, { error: "not_found" });
  },
);
