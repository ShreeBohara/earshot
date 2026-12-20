import { readAccountSearch } from "@/lib/accounts/read";
import { log } from "@/lib/auth";
import { withViewer } from "@/lib/auth/viewer";
import { isCrossSite, noStoreJson } from "@/lib/keys/http";

export const dynamic = "force-dynamic";

/**
 * The accounts list's search past the companies it holds (Phase 7 WP3): `?q=` answers
 * `{ accounts, more }`, the workspace's companies whose name or domain holds the query, by name,
 * at most 50 (lib/accounts/load.ts's `searchCompanies`). An empty query finds nothing.
 * Same-origin only, and never cached; a failure is logged without the query.
 */
export const GET = withViewer(async (viewer, request) => {
  if (isCrossSite(request)) {
    return noStoreJson(403, { error: "forbidden", message: "Search accounts in Earshot." });
  }
  try {
    const query = new URL(request.url).searchParams.get("q") ?? "";
    return noStoreJson(200, await readAccountSearch(viewer, query));
  } catch (error) {
    log.error("account search failed", { error });
    return noStoreJson(500, {
      error: "server_error",
      message: "Something went wrong on our side. Try again later.",
    });
  }
});
