// Which approvals get a sync job, and where each syncs (Phase 6 spec decision 2, §4.5, §4.8;
// docs/adr/0040). One job per approval, made in the transaction that makes its proposal eligible:
// the flush that appends `session.sealed` (approvals made before the seal, policy approvals
// included), the web Worker's review writer (each approval or edit after the seal), the repair
// path's seal, and the sweep (an eligible approval with none). A job is made only when the record
// the approval writes to is in a CRM the workspace has: a demo row, or a row of its connection; or,
// for a new record, when the workspace has a connection (it goes there) or the demo CRM loaded.
import type { ProposalView } from "@earshot/events";
import { idempotencyKey } from "../markers";
import { approvalFingerprint, existedAtApproval } from "./intent";
import type { MirrorRow, SyncJobItem, SyncParams, SyncStore, WorkspaceCrm } from "./io";

/**
 * The demo CRM's rows: no connection, and an external id with this prefix (`@earshot/db`'s
 * `DEMO_CRM_EXTERNAL_ID_PREFIX`, which a test holds to it).
 */
export const DEMO_ROW_PREFIX = "demo:";

/** True for a row of the demo CRM. */
export function isDemoRow(row: Pick<MirrorRow, "connectionId" | "externalId">): boolean {
  return row.connectionId === null && row.externalId.startsWith(DEMO_ROW_PREFIX);
}

/**
 * The mirror record an approval writes to: the record the review chose, else the proposal's own
 * linked record; null for a new record; undefined when it names none a job could write to.
 */
export function chosenEntityId(proposal: ProposalView): string | null | undefined {
  const review = proposal.review;
  if (review?.target) return review.target.entityId;
  switch (proposal.target.decision) {
    case "linked":
      return proposal.target.entityId;
    case "new":
      return null;
    default:
      return undefined;
  }
}

/**
 * True when the proposal's latest review is an approval or an edit a job syncs: eligible to sync
 * (`syncEligibleAt`), on a proposal nothing superseded, that hasn't synced or failed.
 */
export function isSyncableApproval(proposal: ProposalView): boolean {
  const { review } = proposal;
  return (
    proposal.supersededBy === null &&
    (proposal.status === "approved" || proposal.status === "edited") &&
    review !== null &&
    (review.decision === "approved" || review.decision === "edited") &&
    review.syncEligibleAt !== null
  );
}

/**
 * importSessionLog assigns the stored session a workspace-derived UUIDv8, including when
 * importing an already-sealed pilot fixture. Captures use a database-generated UUIDv4.
 * Reserve the import ID namespace for demo writes, even on a previously queued job.
 */
export function isSampleSession(sessionId: string): boolean {
  return sessionId[14] === "8";
}

/** Where an approval syncs: every existing record it names binds it to that record's CRM. */
export function syncDestination(
  proposal: ProposalView,
  rows: ReadonlyMap<string, MirrorRow>,
  crm: WorkspaceCrm,
  sessionId: string,
): Pick<SyncJobItem, "provider" | "connectionId"> | null {
  const entityId = chosenEntityId(proposal);
  if (entityId === undefined) return null;
  const companyId = entityId === null ? proposal.target.company?.entityId : null;
  const anchor = entityId ?? companyId;
  if (anchor != null) {
    const row = rows.get(anchor);
    if (row === undefined || (companyId != null && row.kind !== "company")) return null;
    if (isDemoRow(row)) return { provider: "demo", connectionId: null };
    if (isSampleSession(sessionId)) return null;
    const connection = crm.connections.find((candidate) => candidate.id === row.connectionId);
    return connection ? { provider: connection.provider, connectionId: connection.id } : null;
  }
  if (!isSampleSession(sessionId) && crm.connections.length > 0) {
    const [connection] = crm.connections;
    // An unbound create can use one unambiguous CRM that existed at approval.
    if (
      crm.connections.length !== 1 ||
      !connection ||
      !proposal.review ||
      Date.parse(connection.createdAt) > Date.parse(proposal.review.ts)
    )
      return null;
    return { provider: connection.provider, connectionId: connection.id };
  }
  if (crm.demo) return { provider: "demo", connectionId: null };
  return null;
}

/** The mirror rows `syncJobItems` needs: each approval's chosen record or its new record's linked company. */
export function entityIdsOf(proposals: readonly ProposalView[]): string[] {
  const ids = new Set<string>();
  for (const proposal of proposals) {
    const id = isSyncableApproval(proposal) ? chosenEntityId(proposal) : undefined;
    if (typeof id === "string") ids.add(id);
    else if (id === null && proposal.target.company?.entityId)
      ids.add(proposal.target.company.entityId);
  }
  return [...ids];
}

/** The jobs to make for the syncable approvals among `proposals`, each with its key. */
export async function syncJobItems(
  proposals: readonly ProposalView[],
  rows: ReadonlyMap<string, MirrorRow>,
  crm: WorkspaceCrm,
  sessionId: string,
  connectionOf?: SyncStore["connection"],
): Promise<SyncJobItem[]> {
  const items: SyncJobItem[] = [];
  for (const proposal of proposals) {
    if (!isSyncableApproval(proposal) || proposal.review === null) continue;
    const destination = syncDestination(proposal, rows, crm, sessionId);
    const notBefore = proposal.review.syncEligibleAt;
    if (destination === null || notBefore === null) continue;
    const key = await idempotencyKey(proposal.proposalId, proposal.review.reviewId);
    const entity = chosenEntityId(proposal);
    const company = entity === null ? proposal.target.company?.entityId : null;
    const connection =
      destination.connectionId && connectionOf
        ? await connectionOf(destination.connectionId)
        : null;
    const targetRow = rows.get(entity ?? "");
    const companyRow = rows.get(company ?? "");
    const at = proposal.review.ts;
    const verified =
      !destination.connectionId ||
      (connection?.id === destination.connectionId &&
        existedAtApproval(connection.configuredAt, at) &&
        (!targetRow || existedAtApproval(targetRow.updatedAt, at)) &&
        (!companyRow || existedAtApproval(companyRow.updatedAt, at)));
    const approved = verified
      ? await approvalFingerprint(key, connection, targetRow, companyRow)
      : null;
    items.push({
      approvalHash: approved,
      proposalId: proposal.proposalId,
      reviewId: proposal.review.reviewId,
      ...destination,
      notBefore,
      idempotencyKey: key,
    });
  }
  return items;
}

/**
 * Makes the jobs for the syncable approvals among `proposals`, in the caller's transaction, and
 * answers the params of each job it made. An approval that has a job already keeps it, and isn't
 * answered: a second insert does nothing.
 */
export async function makeSyncJobs(
  store: SyncStore,
  sessionId: string,
  proposals: readonly ProposalView[],
): Promise<readonly SyncParams[]> {
  const syncable = proposals.filter(isSyncableApproval);
  if (syncable.length === 0) return [];
  const rows = new Map(
    (await store.mirror(entityIdsOf(syncable))).map((row) => [row.entityId, row] as const),
  );
  const items = await syncJobItems(syncable, rows, await store.crm(), sessionId, store.connection);
  return items.length === 0 ? [] : store.insertJobs(items);
}

/** Whether a failed attempt of this kind offers Retry: all but a plan the same input fails again. */
export function retryableKind(kind: string | null): boolean {
  return kind !== "validation" && kind !== "unmapped" && kind !== "unsupported";
}
