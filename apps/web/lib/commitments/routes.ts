// The commitment route's logic (Phase 7 WP4, docs/adr/0059): `PATCH /api/commitments/:id`, the
// rep's change to one of their commitments. As the review and policy routes do, every dependency
// is passed in: app/api/commitments/[id] wires it to the request (lib/commitments/deps.ts), and
// tests pass their own tenant transaction, logger, and clock. Callers have already checked the
// sign-in (withViewer).
//
// The rules:
// - Same-site only, and the body is one change in at most 1 KiB: `{ "status": "kept" }` (open,
//   kept, missed, or cancelled) or `{ "owner": "prospect" }` (rep or prospect).
// - One `withViewerTenant` transaction: the commitment must come from one of the viewer's own
//   debriefs (404 otherwise, another member's as missing as another workspace's).
//   `updateCommitment` in `@earshot/db` writes the change and its one `commitment.updated` audit
//   entry, old and new value; a change to what the row already says writes and audits nothing, so
//   a resend is harmless.
// - The audit entry needs no signed checkpoint: the chain covers it, and the next checkpoint a
//   review or policy change writes signs it with everything before it (docs/adr/0059).
// - Every answer is `cache-control: no-store` and quotes nothing from the request.
import {
  type CommitmentRouteError,
  type CommitmentRouteErrorBody,
  CommitmentRouteRequest,
  type CommitmentRouteResponse,
  MAX_COMMITMENT_REQUEST_BYTES,
} from "@earshot/core";
import { updateCommitment } from "@earshot/db";
import type { withViewerTenant } from "../auth/viewer";
import type { Viewer } from "../auth/viewer-core";
import { isCrossSite, noStoreJson, readJsonBody } from "../keys/http";
import { type Logger, requestLogger } from "../log";

export type CommitmentRouteDeps = {
  /** Runs work in a transaction pinned to the viewer's workspace and user, under RLS. */
  withViewerTenant: typeof withViewerTenant;
  /** A redacting logger (lib/log.ts). */
  log: Logger;
  now: () => Date;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function refusal(status: number, error: CommitmentRouteError, message: string): Response {
  const body: CommitmentRouteErrorBody = { error, message };
  return noStoreJson(status, body);
}

const notFound = () =>
  refusal(404, "not_found", "That commitment doesn't exist, or it isn't yours.");

/**
 * `PATCH /api/commitments/:id`: `{ status }` or `{ owner }`. Answers 200 with
 * `CommitmentRouteResponse`. Refusals: 403 cross-site, 404, 400 `invalid_request`, 413
 * `too_large`, 500.
 */
export async function patchCommitmentRoute(
  viewer: Viewer,
  request: Request,
  commitmentId: string,
  deps: CommitmentRouteDeps,
): Promise<Response> {
  const log = requestLogger(deps.log);
  try {
    if (isCrossSite(request)) {
      return refusal(403, "forbidden", "Change commitments from Earshot's own pages.");
    }
    if (!UUID.test(commitmentId)) return notFound();
    const declared = request.headers.get("content-length");
    if (
      declared !== null &&
      /^\d+$/.test(declared) &&
      Number(declared) > MAX_COMMITMENT_REQUEST_BYTES
    ) {
      await request.body?.cancel().catch(() => {});
      return refusal(413, "too_large", "Send one change of at most 1 KiB.");
    }
    const parsed = CommitmentRouteRequest.safeParse(
      await readJsonBody(request, MAX_COMMITMENT_REQUEST_BYTES),
    );
    if (!parsed.success) {
      // The reason only: Zod's issues can quote what was sent.
      log.warn("commitment change refused", { reason: "invalid_request" });
      return refusal(
        400,
        "invalid_request",
        'Send one change as JSON: { "status": "open" | "kept" | "missed" | "cancelled" } or { "owner": "rep" | "prospect" }.',
      );
    }
    const now = deps.now();
    const outcome = await deps.withViewerTenant(
      (tx) =>
        updateCommitment(tx, {
          id: commitmentId,
          userId: viewer.user.id,
          change: parsed.data,
          now,
        }),
      viewer,
    );
    if (!outcome) return notFound();
    log.info("commitment changed", {
      field: "status" in parsed.data ? "status" : "owner",
      changed: outcome.changed,
    });
    const answer: CommitmentRouteResponse = {
      commitment: outcome.commitment,
      changed: outcome.changed,
    };
    return noStoreJson(200, answer);
  } catch (error) {
    log.error("commitment change failed", { error });
    return refusal(500, "server_error", "Something went wrong on our side. Try again later.");
  }
}
