// `GET /api/inbox/records` (ADR-0038's amendment): the records a card without one can be given,
// from the same rows its correction then reads (the mirror's most recent of each kind, and the
// debrief's account with its people and deals), so whatever it offers can be linked.
import "server-only";
import type { ProposalTypeV2 } from "@earshot/core";
import { schema } from "@earshot/db";
import { and, eq } from "drizzle-orm";
import { searchQuery } from "../accounts/search";
import { type TenantTx, withViewerTenant } from "../auth/viewer";
import type { Viewer } from "../auth/viewer-core";
import { loadCrmEntities } from "../voice/crm-rows";
import { parentIds } from "../voice/entities";
import { type RecordOption, searchRecords } from "./records";

export interface RecordSearchRequest {
  readonly sessionId: string;
  readonly type: ProposalTypeV2;
  readonly query: string;
}

/** The records that match, or null when the debrief isn't the viewer's. */
export async function searchSessionRecords(
  tx: TenantTx,
  viewer: { readonly userId: string; readonly workspaceId: string },
  { sessionId, type, query }: RecordSearchRequest,
): Promise<readonly RecordOption[] | null> {
  const { sessions } = schema;
  const [session] = await tx
    .select({ userId: sessions.userId, focusEntityId: sessions.focusEntityId })
    .from(sessions)
    .where(and(eq(sessions.workspaceId, viewer.workspaceId), eq(sessions.id, sessionId)))
    .limit(1);
  if (!session || session.userId !== viewer.userId) return null;
  const rows = await loadCrmEntities(tx, viewer.workspaceId, session.focusEntityId);
  const parents = parentIds(rows);
  return searchRecords(
    rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      name: row.name,
      accountId: row.kind === "company" ? row.id : (parents.get(row.id) ?? null),
    })),
    type,
    searchQuery(query),
    session.focusEntityId,
  );
}

export function readRecordSearch(
  viewer: Viewer,
  request: RecordSearchRequest,
): Promise<readonly RecordOption[] | null> {
  return withViewerTenant(
    (tx) =>
      searchSessionRecords(
        tx,
        { userId: viewer.user.id, workspaceId: viewer.workspaceId },
        request,
      ),
    viewer,
  );
}
