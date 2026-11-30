// A job's plan, rebuilt from Postgres by each step that needs it (Phase 6 spec decision 15): the
// proposal and its approval from the session's log, the records from the mirror, the mapping and
// schema from the connection (or the demo CRM's own), the rep's time zone from `session.started`
// v2, and the job's key with its markers, computed first, since WebCrypto's digest is asynchronous
// and `plan()` isn't. Planning is pure and deterministic, so every step gets the same plan, and the
// steps hand each other ids, never the plan.
import { MAX_SYNC_WRITES } from "@earshot/core";
import {
  type ProposalView,
  proposalsProjection,
  replay,
  type SessionView,
  sessionProjection,
} from "@earshot/events";
import type { CrmAdapter, MirrorRef, PlanInput, PlanResult } from "../adapter";
import { DEMO_MAPPING, DEMO_SCHEMA } from "../demo/schema";
import { marker } from "../markers";
import { ownerFor } from "../plan/mapping";
import { approvalFingerprint, existedAtApproval, fingerprint } from "./intent";
import type { MirrorRow, SyncConnection, SyncJob, SyncStore } from "./io";
import { chosenEntityId, DEMO_ROW_PREFIX, isDemoRow, isSampleSession } from "./jobs";

/** A mirror row as a plan names it: for the demo CRM, its id without the `demo:` prefix. */
export function mirrorRefOf(row: MirrorRow): MirrorRef {
  const demo = isDemoRow(row);
  const url = row.properties.url;
  return {
    entityId: row.entityId,
    ref: {
      object: row.kind,
      id: demo ? row.externalId.slice(DEMO_ROW_PREFIX.length) : row.externalId,
      url: !demo && typeof url === "string" && /^https?:\/\//.test(url) ? url : null,
    },
    name: row.name,
  };
}

/** Every marker a plan can use: `marker(key, i)` for each write a plan may hold. */
export async function markersOf(key: string): Promise<string[]> {
  return Promise.all(Array.from({ length: MAX_SYNC_WRITES }, (_, index) => marker(key, index)));
}

/** A job's session as the log folds it: the proposal, its approval, and the session. */
export interface FoldedJob {
  readonly proposal: ProposalView;
  readonly session: SessionView;
  readonly proposals: readonly ProposalView[];
}

/** Folds a session's log for a job; null when the log doesn't have its proposal. */
export function foldJob(log: Parameters<typeof replay>[0], proposalId: string): FoldedJob | null {
  const { proposals, session } = replay(log, {
    proposals: proposalsProjection,
    session: sessionProjection,
  });
  const proposal = proposals.find((candidate) => candidate.proposalId === proposalId);
  return proposal === undefined || session === null ? null : { proposal, session, proposals };
}

/** A job's plan, or why there's none: no input to plan from, or the adapter's refusal. */
export type JobPlan =
  | {
      readonly ok: true;
      readonly input: PlanInput;
      readonly hash: string | null;
      readonly result: PlanResult;
      readonly connection: SyncConnection | null;
    }
  | { readonly ok: false; readonly reason: "gone" | "connection" | "approval_changed" };

/**
 * Rebuilds a job's plan input in the caller's transaction, and plans it with `adapter`. The
 * approval is the job's review (the claim made sure it's the latest, and nothing reopens a
 * proposal once it syncs). Answers `gone` when the log or the mirror no longer has what the job
 * writes, and `connection` when its connection isn't usable.
 */
export async function planJob(
  store: SyncStore,
  job: SyncJob,
  sessionId: string,
  userId: string,
  adapter: CrmAdapter,
): Promise<JobPlan> {
  const folded = foldJob(await store.log(sessionId), job.proposalId);
  if (folded === null) return { ok: false, reason: "gone" };
  const { proposal, session } = folded;
  const review = proposal.review;
  if (review === null || review.reviewId !== job.reviewId) return { ok: false, reason: "gone" };

  const entityId = chosenEntityId(proposal);
  if (entityId === undefined) return { ok: false, reason: "gone" };
  const companyId =
    entityId === null && proposal.target.company?.entityId
      ? proposal.target.company.entityId
      : null;
  const wanted = [entityId, companyId].filter((id): id is string => id !== null);
  const rows = new Map((await store.mirror(wanted)).map((row) => [row.entityId, row] as const));
  const targetRow = entityId === null ? null : rows.get(entityId);
  if (targetRow === undefined) return { ok: false, reason: "gone" };
  const companyRow = companyId === null ? undefined : rows.get(companyId);

  if (
    (companyId !== null && companyRow?.kind !== "company") ||
    (job.connectionId === null) !== (job.provider === "demo") ||
    (isSampleSession(sessionId) && job.connectionId !== null)
  ) {
    return { ok: false, reason: "gone" };
  }
  for (const row of rows.values()) {
    if (job.connectionId === null ? !isDemoRow(row) : row.connectionId !== job.connectionId) {
      return { ok: false, reason: "gone" };
    }
  }

  let connection: SyncConnection | null = null;
  if (job.connectionId !== null) {
    connection = await store.connection(job.connectionId);
    if (
      connection === null ||
      connection.status !== "active" ||
      (connection.workspaceId !== undefined && connection.workspaceId !== job.workspaceId) ||
      connection.id !== job.connectionId ||
      (connection.privateGrant &&
        (connection.privateGrant.ownerId !== userId ||
          review.by?.userId !== userId ||
          review.mode === "policy")) ||
      connection.provider !== job.provider
    )
      return { ok: false, reason: "connection" };
  }
  // claim is the first place that has an adapter. If its configuration changed
  // since approval, we cannot establish the earlier effective plan.
  if (
    connection &&
    job.planHash === null &&
    !existedAtApproval(connection.configuredAt, review.ts)
  ) {
    return { ok: false, reason: "approval_changed" };
  }
  const approved = await approvalFingerprint(
    job.idempotencyKey,
    connection,
    targetRow ?? undefined,
    companyRow,
  );
  if (approved !== job.approvalHash) return { ok: false, reason: "approval_changed" };
  const mapping = connection?.mapping.mapping ?? DEMO_MAPPING;
  const schema = connection?.schema ?? DEMO_SCHEMA;
  const input: PlanInput = {
    proposal,
    review,
    target: targetRow === null ? null : mirrorRefOf(targetRow),
    company: companyRow === undefined ? null : mirrorRefOf(companyRow),
    mapping,
    schema,
    rep: { ownerId: ownerFor(mapping, userId), timeZone: session.timeZone ?? "UTC" },
    key: job.idempotencyKey,
    markers: await markersOf(job.idempotencyKey),
  };
  let result = adapter.plan(input);
  if (
    connection?.privateGrant &&
    result.ok &&
    (result.plan.checks.length || result.plan.writes.some((write) => write.op === "update"))
  )
    result = {
      ok: false,
      kind: "unsupported",
      field: null,
      reason: "Field updates and comparisons require a HubSpot workspace credential",
    };
  const hash = result.ok
    ? await fingerprint({
        v: 1,
        approved,
        plan: result.plan,
        idempotency: adapter.capabilities.idempotency,
        ...(connection?.privateGrant ? { privateGrant: connection.privateGrant } : {}),
      })
    : null;
  return { ok: true, input, result, hash, connection };
}
