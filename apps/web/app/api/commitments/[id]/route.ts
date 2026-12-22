import { withViewer } from "@/lib/auth/viewer";
import { commitmentRouteDeps } from "@/lib/commitments/deps";
import { patchCommitmentRoute } from "@/lib/commitments/routes";

export const dynamic = "force-dynamic";

/**
 * Changes one of the viewer's commitments (Phase 7 WP4, docs/adr/0059): `{ "status": "kept" }` or
 * `{ "owner": "prospect" }`. Answers `{ commitment, changed }`, with one `commitment.updated` audit
 * entry per change and none for a resend; 404 for a commitment that isn't from one of the
 * viewer's own debriefs (lib/commitments/routes.ts).
 */
export const PATCH = withViewer<RouteContext<"/api/commitments/[id]">>(
  async (viewer, request, { params }) =>
    patchCommitmentRoute(viewer, request, (await params).id, commitmentRouteDeps()),
);
