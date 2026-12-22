import { ProposalTypeV2 } from "@earshot/core";
import { log } from "@/lib/auth";
import { withViewer } from "@/lib/auth/viewer";
import { readRecordSearch } from "@/lib/inbox/record-search";
import { isCrossSite, noStoreJson } from "@/lib/keys/http";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The records a card without one can be given: `?session=&type=&q=` answers `{ records }`, those
 * whose name or account holds the query, or the likeliest for an empty one, at most 20. The
 * viewer's own debriefs only, same-origin only, never cached; a failure is logged without the query.
 */
export const GET = withViewer(async (viewer, request) => {
  if (isCrossSite(request)) {
    return noStoreJson(403, { error: "forbidden", message: "Search records in Earshot." });
  }
  const params = new URL(request.url).searchParams;
  const sessionId = params.get("session") ?? "";
  const type = ProposalTypeV2.safeParse(params.get("type"));
  if (!UUID.test(sessionId) || !type.success) {
    return noStoreJson(400, {
      error: "invalid_request",
      message: "Name a debrief and the type of its card.",
    });
  }
  try {
    const records = await readRecordSearch(viewer, {
      sessionId: sessionId.toLowerCase(),
      type: type.data,
      query: params.get("q") ?? "",
    });
    return records === null
      ? noStoreJson(404, { error: "not_found", message: "That debrief isn't yours." })
      : noStoreJson(200, { records });
  } catch (error) {
    log.error("record search failed", { error });
    return noStoreJson(500, {
      error: "server_error",
      message: "Something went wrong on our side. Try again later.",
    });
  }
});
