import "server-only";
import { log } from "../auth";
import { withViewerTenant } from "../auth/viewer";
import type { CommitmentRouteDeps } from "./routes";

/** What the commitment route runs on in this request: the viewer's tenant transaction, the log, and the clock. */
export function commitmentRouteDeps(): CommitmentRouteDeps {
  return { withViewerTenant, log, now: () => new Date() };
}
