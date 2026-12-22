// Reading the commitment ledger for a request (Phase 7 WP4): the loader (./load.ts) in the
// viewer's tenant transaction, so row-level security confines every query to the viewer's
// workspace. /commitments and the account page share it.
import "server-only";
import { withViewerTenant } from "../auth/viewer";
import type { Viewer } from "../auth/viewer-core";
import { loadAccountCommitments, loadLedger } from "./load";
import type { AccountCommitmentsView, Ledger } from "./types";

const ofViewer = (viewer: Viewer) => ({ userId: viewer.user.id, workspaceId: viewer.workspaceId });

/** /commitments, filtered to `account` when it names one of the workspace's accounts. */
export function readLedger(viewer: Viewer, account: string | null): Promise<Ledger> {
  return withViewerTenant(
    (tx) => loadLedger(tx, ofViewer(viewer), { now: new Date(), account }),
    viewer,
  );
}

/** The account page's section: the account's open commitments, or null for no such account. */
export function readAccountCommitments(
  viewer: Viewer,
  accountId: string,
): Promise<AccountCommitmentsView | null> {
  return withViewerTenant(
    (tx) => loadAccountCommitments(tx, ofViewer(viewer), accountId, { now: new Date() }),
    viewer,
  );
}
