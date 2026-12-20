import { readAccountTimeline } from "@/lib/accounts/read";
import { log } from "@/lib/auth";
import { withViewer } from "@/lib/auth/viewer";
import { isCrossSite, noStoreJson } from "@/lib/keys/http";

export const dynamic = "force-dynamic";

/**
 * A page of an account's timeline as JSON (Phase 7 WP3): the account page's "Load older"
 * (`?before=<cursor>`; none for the first page). Same-site only, never cached. A company the
 * viewer's workspace doesn't hold is a 404, whether it's another workspace's or no one's.
 */
export const GET = withViewer<RouteContext<"/api/accounts/[id]/timeline">>(
  async (viewer, request, { params }) => {
    if (isCrossSite(request)) {
      return noStoreJson(403, { error: "forbidden", message: "Open the account in Earshot." });
    }
    const { id } = await params;
    try {
      const before = new URL(request.url).searchParams.get("before");
      const page = await readAccountTimeline(viewer, id, before);
      return page
        ? noStoreJson(200, page)
        : noStoreJson(404, { error: "not_found", message: "No such account." });
    } catch (error) {
      log.error("account timeline load failed", { error });
      return noStoreJson(500, {
        error: "server_error",
        message: "Something went wrong on our side. Try again later.",
      });
    }
  },
);
