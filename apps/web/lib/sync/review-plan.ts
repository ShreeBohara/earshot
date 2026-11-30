// All previews use the outbox's planner. A prospective review is folded into a *local copy*
// of the session log and planned without a database write, CRM request or credential.
import { canonicalJson, type ReviewInput, UNDO_WINDOW_MS } from "@earshot/core";
import { DEMO_API_BASE, demoAdapter } from "@earshot/crm/demo";
import {
  entityIdsOf,
  foldJob,
  planJob,
  type SyncJob,
  type SyncStore,
  syncJobItems,
} from "@earshot/crm/outbox";
import { externalAdapters } from "@earshot/crm/providers";
import { postgresSyncStore, storedConnection } from "@earshot/db";
import { checkReview } from "@earshot/events";
import { toHex } from "@earshot/keys/server";
import { tierOf } from "@earshot/understanding/tiers";
import type { TenantTx } from "../auth/viewer";
import type { Viewer } from "../auth/viewer-core";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const validSyncId = (value: string) => uuid.test(value);
export const storeForReview = (tx: TenantTx, workspaceId: string) =>
  postgresSyncStore(tx, workspaceId, { connections: storedConnection });

export async function renderJob(store: SyncStore, job: SyncJob, sessionId: string, userId: string) {
  const adapter = job.provider === "demo" ? demoAdapter : externalAdapters[job.provider];
  if (!adapter || job.state === "canceled") return null;
  const plan = await planJob(store, job, sessionId, userId, adapter);
  if (
    !plan.ok ||
    !plan.result.ok ||
    !plan.hash ||
    (job.planHash !== null && job.planHash !== plan.hash)
  )
    return null;
  const connection = plan.connection ?? { id: null, accountId: "demo", apiBase: DEMO_API_BASE };
  const requests = adapter.requests(plan.result.plan, { connection });
  const { review } = plan.input;
  const material = canonicalJson({
    version: 1,
    planHash: plan.hash,
    requests,
    decision: review.decision,
    target: review.target,
    editDiff: review.editDiff ?? null,
    seen: review.seen ?? null,
  });
  const hash = toHex(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material))),
  );
  return {
    planHash: plan.hash,
    preview: { hash, provider: job.provider, accountId: connection.accountId, requests },
  };
}

export type WritePreview = NonNullable<Awaited<ReturnType<typeof renderJob>>>["preview"];

export async function ownJob(store: SyncStore, sessionId: string, jobId: string, viewer: Viewer) {
  const job = await store.job(jobId);
  if (!job || job.workspaceId !== viewer.workspaceId) return null;
  const owner = await store.sessionOf(job.proposalId);
  if (owner?.sessionId !== sessionId || owner.userId !== viewer.user.id) return null;
  const folded = foldJob(await store.log(sessionId), job.proposalId);
  if (!folded || folded.proposal.supersededBy || folded.proposal.review?.reviewId !== job.reviewId)
    return null;
  return { job, proposal: folded.proposal };
}

export async function previewDecision(
  store: SyncStore,
  sessionId: string,
  viewer: Viewer,
  review: ReviewInput,
  now: Date,
) {
  const owner = await store.sessionOf(review.proposalId);
  if (owner?.sessionId !== sessionId || owner.userId !== viewer.user.id) return null;
  const log = await store.log(sessionId);
  if (!log.some((e) => e.type === "session.sealed")) return null;
  const folded = foldJob(log, review.proposalId);
  if (
    !folded ||
    review.mode !== "single" ||
    (review.decision !== "approved" && review.decision !== "edited")
  )
    return null;
  const payload = {
    ...review,
    by: {
      userId: viewer.user.id,
      auth: {
        method: viewer.session.signInMethod,
        signedInAt: viewer.session.createdAt.toISOString(),
      },
    },
    syncEligibleAt: new Date(now.getTime() + UNDO_WINDOW_MS).toISOString(),
  };
  if (!checkReview(folded.proposals, payload, { from: "client", tierOf }).ok) return null;
  const hypothetical = [
    ...log,
    {
      id: review.reviewId,
      sessionId,
      seq: (log.at(-1)?.seq ?? -1) + 1,
      type: "proposal.reviewed",
      schemaVersion: 3,
      ts: now.toISOString(),
      payload,
    },
  ];
  const next = foldJob(hypothetical, review.proposalId);
  if (!next) return null;
  const proposals = [next.proposal];
  const mirror = new Map(
    (await store.mirror(entityIdsOf(proposals))).map((row) => [row.entityId, row]),
  );
  const [item] = await syncJobItems(
    proposals,
    mirror,
    await store.crm(),
    sessionId,
    store.connection,
  );
  if (!item) return null;
  const job: SyncJob = {
    ...item,
    id: review.reviewId,
    workspaceId: viewer.workspaceId,
    approvalHash: item.approvalHash ?? null,
    planHash: null,
    mappingVersion: null,
    attempt: 1,
    state: "pending",
    progress: { next: 0, sender: null },
    errorKind: null,
    lastError: null,
    records: [],
    startedAt: null,
    finishedAt: null,
  };
  return renderJob({ ...store, log: async () => hypothetical }, job, sessionId, viewer.user.id);
}
