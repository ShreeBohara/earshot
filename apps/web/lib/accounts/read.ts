// Reading the account pages for a request (Phase 7 WP3): the loader (./load.ts) in the viewer's
// tenant transaction, so row-level security confines every query to the viewer's workspace. The
// pages, `GET /api/accounts?q=`, and `GET /api/accounts/[id]/timeline` share it.
import "server-only";
import { withViewerTenant } from "../auth/viewer";
import type { Viewer } from "../auth/viewer-core";
import {
  hasCrmConnection,
  listAccounts,
  loadAccount,
  loadAccountTimeline,
  searchCompanies,
} from "./load";
import type { AccountList, AccountSearch, AccountView, TimelinePage } from "./types";

const ofViewer = (viewer: Viewer) => ({ userId: viewer.user.id, workspaceId: viewer.workspaceId });

/** /accounts: the workspace's companies, and whether a CRM is connected (then no samples). */
export function readAccounts(
  viewer: Viewer,
): Promise<{ readonly list: AccountList; readonly crmConnected: boolean }> {
  return withViewerTenant(
    async (tx) => ({
      list: await listAccounts(tx, ofViewer(viewer)),
      crmConnected: await hasCrmConnection(tx, viewer.workspaceId),
    }),
    viewer,
  );
}

/** The search past the list: the workspace's companies whose name or domain holds `query`. */
export function readAccountSearch(viewer: Viewer, query: string): Promise<AccountSearch> {
  return withViewerTenant((tx) => searchCompanies(tx, ofViewer(viewer), query), viewer);
}

/** /accounts/[id]: the account, or null when the workspace holds no such company (a 404). */
export function readAccount(viewer: Viewer, id: string): Promise<AccountView | null> {
  return withViewerTenant(
    (tx) => loadAccount(tx, ofViewer(viewer), id, { now: new Date() }),
    viewer,
  );
}

/** "Load older": the account's timeline after `before`, or null for no such company. */
export function readAccountTimeline(
  viewer: Viewer,
  id: string,
  before: string | null,
): Promise<TimelinePage | null> {
  return withViewerTenant((tx) => loadAccountTimeline(tx, ofViewer(viewer), id, before), viewer);
}
