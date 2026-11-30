// The log part of the outbox (Phase 6 spec §4.1, §4.5, decisions 4 to 6; docs/adr/0040): the
// events a claim, a record, a failure, and a conflict append, the writers' rules they're checked
// with before the append (`checkSyncEvent`, and `checkReview` from the `sync` origin for the reopen
// after a conflict, against the proposals as they stand once the conflict is folded in), and the
// audit rows each appended event gets. Pure, so `appendSyncEvents` in `@earshot/db` and the memory
// store in `@earshot/crm/testing` keep exactly the same rules.
import {
  type ExternalRef,
  type FieldValue,
  MAX_TARGET_CANDIDATES,
  type ProposalReviewedV3,
  type ProposalSyncConflictedV1,
  type ProposalSyncedV1,
  type ProposalSyncFailedV1,
  type ProposalSyncStartedV1,
  type ReviewSeen,
  type SyncedRecord,
} from "@earshot/core";
import {
  checkReview,
  checkSyncEvent,
  defaultRegistry,
  type EventDraft,
  type EventEnvelope,
  type ProposalReviewedEvent,
  type ProposalView,
  proposalsProjection,
  replay,
  type SessionEvent,
  type SessionView,
  sessionProjection,
  type TierOf,
  toJsonl,
} from "@earshot/events";
import type { WriteOutcome } from "../adapter";
import type { SyncAppend, SyncAppendOutcome, SyncJob } from "./io";
import { retryableKind } from "./jobs";
import type { StepFault } from "./steps";

/** Each appended event's schema version: the sync's events are v1, the reopen v3. */
function versionOf(event: SyncAppend): number {
  return event.type === "proposal.reviewed" ? 3 : 1;
}

/** A draft as the projections fold it, numbered after `lastSeq`. */
function asEvent(draft: EventDraft, sessionId: string, seq: number): SessionEvent {
  return { ...draft, sessionId, seq } as unknown as SessionEvent;
}

/** What `checkSyncAppend` answers: the drafts to append, or the first event a rule refused. */
export type SyncAppendCheck =
  | { readonly ok: true; readonly drafts: readonly EventDraft[] }
  | Extract<SyncAppendOutcome, { ok: false }>;

/**
 * Checks events the outbox is about to append to a session's log, one after another, each against
 * the session as the log folds with the events before it: a sync event with `checkSyncEvent`; the
 * reopen with `checkReview` from the `sync` origin, so it must follow a conflict for the latest
 * review. Answers the drafts, stamped `now` with ids from `newId`.
 */
export function checkSyncAppend(
  sessionId: string,
  log: readonly EventEnvelope[],
  events: readonly SyncAppend[],
  options: { readonly now: Date; readonly newId: () => string; readonly tierOf: TierOf },
): SyncAppendCheck {
  const folded = replay(log, { proposals: proposalsProjection, session: sessionProjection });
  let proposals: readonly ProposalView[] = folded.proposals;
  let session: SessionView | null = folded.session;
  const ts = options.now.toISOString();
  const lastSeq = log.at(-1)?.seq ?? -1;
  const drafts: EventDraft[] = [];
  for (const [index, event] of events.entries()) {
    const check =
      event.type === "proposal.reviewed"
        ? checkReview(proposals, event.payload, { tierOf: options.tierOf, from: "sync" })
        : checkSyncEvent(proposals, session, event);
    if (!check.ok) return { ok: false, index, reason: check.reason, detail: check.detail };
    const draft: EventDraft = {
      id: options.newId(),
      ts,
      type: event.type,
      schemaVersion: versionOf(event),
      payload: { ...event.payload } as Record<string, unknown>,
    };
    drafts.push(draft);
    const folding = asEvent(draft, sessionId, lastSeq + 1 + index);
    proposals = proposalsProjection.apply(proposals, folding);
    session = sessionProjection.apply(session, folding);
  }
  return { ok: true, drafts };
}

/**
 * SHA-256 of an event's line in `toJsonl`'s output, without its newline, in lowercase hex, as
 * `@earshot/db`'s `eventSha256` computes it for a review's audit row (a test holds the two to one
 * another): the canonical bytes of the event as stored.
 */
export async function eventLineSha256(event: EventEnvelope): Promise<string> {
  const line = toJsonl([event]).slice(0, -1);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(line));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** An audit row, as `recordAudit` takes it. */
export interface SyncAuditEntry {
  readonly action: string;
  readonly subjectType: "proposal";
  readonly subjectId: string;
  readonly detail: Record<string, unknown>;
}

/**
 * The audit rows for the events an append wrote, in seq order: one each, the subject the
 * proposal, the detail ids and codes only. A sync event's row names the session, the event (its
 * id, seq, and SHA-256), the job, the review, the attempt, the CRM, and the connection; a success
 * adds its records as `{ object, id }`, a failure its kind, code, and whether Retry is offered,
 * and a conflict its cause. The reopen's row is a review's, as the flush records a reopen.
 */
export async function syncAuditEntries(
  events: readonly EventEnvelope[],
  connectionId: string | null,
): Promise<SyncAuditEntry[]> {
  const entries: SyncAuditEntry[] = [];
  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    const base = {
      sessionId: event.sessionId,
      eventId: event.id,
      seq: event.seq,
      eventSha256: await eventLineSha256(event),
    };
    if (event.type === "proposal.reviewed") {
      const review = (defaultRegistry.toLatest(event) as ProposalReviewedEvent).payload;
      entries.push({
        action: `proposal.${review.decision}`,
        subjectType: "proposal",
        subjectId: review.proposalId,
        detail: {
          ...base,
          reviewId: review.reviewId,
          mode: review.mode,
          batchId: review.batchId,
          policy: review.policy,
          undoes: review.undoes,
          auth: review.by?.auth ?? null,
          surface: review.surface,
          input: review.input,
        },
      });
      continue;
    }
    const payload = event.payload as Record<string, unknown> & {
      proposalId: string;
      jobId: string;
      reviewId: string;
      attempt: number;
      provider: string;
    };
    const detail: Record<string, unknown> = {
      ...base,
      jobId: payload.jobId,
      reviewId: payload.reviewId,
      attempt: payload.attempt,
      provider: payload.provider,
      connectionId,
    };
    if (event.type === "proposal.synced") {
      detail.records = (payload as unknown as ProposalSyncedV1).records.map((record) => ({
        object: record.ref.object,
        id: record.ref.id,
      }));
    } else if (event.type === "proposal.sync_failed") {
      const failed = payload as unknown as ProposalSyncFailedV1;
      detail.kind = failed.kind;
      detail.code = failed.code;
      detail.retryable = failed.retryable;
    } else if (event.type === "proposal.sync_conflicted") {
      detail.cause = (payload as unknown as ProposalSyncConflictedV1).cause;
    }
    entries.push({
      action: event.type,
      subjectType: "proposal",
      subjectId: payload.proposalId,
      detail,
    });
  }
  return entries;
}

/** What every sync event names, for one attempt of a job. */
function attemptOf(job: SyncJob, attempt: number) {
  return {
    proposalId: job.proposalId,
    jobId: job.id,
    reviewId: job.reviewId,
    attempt,
    provider: job.provider,
  };
}

/** The claim's event: the point of no return. */
export function startedPayload(
  job: SyncJob,
  attempt: number,
  mapping: { readonly version: number; readonly sha256: string } | null,
): ProposalSyncStartedV1 {
  return {
    ...attemptOf(job, attempt),
    connectionId: job.connectionId,
    mapping,
    waivedWindow: false,
  };
}

/**
 * The records a success lists: each write that made, changed, or found a record, in plan order;
 * an association write's link is counted in `associations` instead.
 */
export function syncedRecords(outcomes: readonly WriteOutcome[]): SyncedRecord[] {
  return outcomes
    .filter((outcome) => outcome.op !== "associated")
    .map((outcome) => ({
      write: outcome.index,
      op: outcome.op as SyncedRecord["op"],
      ref: outcome.ref,
    }));
}

export function syncedPayload(
  job: SyncJob,
  attempt: number,
  outcomes: readonly WriteOutcome[],
  associations: number,
): ProposalSyncedV1 {
  return { ...attemptOf(job, attempt), records: syncedRecords(outcomes), associations };
}

/** A failure's event: the kind, the CRM's code, the field when the kind names one, what landed. */
export function failedPayload(
  job: SyncJob,
  attempt: number,
  fault: Extract<StepFault, { kind: "fail" }>,
  landed: readonly WriteOutcome[],
): ProposalSyncFailedV1 {
  const names =
    fault.error === "validation" || fault.error === "unmapped" || fault.error === "unsupported";
  const records = new Map(job.records.map((record) => [record.write, record.ref]));
  for (const record of syncedRecords(landed)) records.set(record.write, record.ref);
  return {
    ...attemptOf(job, attempt),
    kind: job.progress.sender !== null ? "unknown" : fault.error,
    code: job.progress.sender !== null ? "delivery_unknown" : fault.code,
    field: job.progress.sender === null && names ? fault.field : null,
    landed: [...records.entries()].sort(([a], [b]) => a - b).map(([, ref]) => ref),
    retryable: job.progress.sender !== null || retryableKind(fault.error),
  };
}

/** A field that moved: what the reviewer saw, and what the CRM holds now. */
export interface MovedField {
  readonly seen: FieldValue;
  readonly live: FieldValue;
}

export function conflictedPayload(
  job: SyncJob,
  attempt: number,
  cause: "moved" | "gone" | "duplicate",
  fields: Readonly<Record<string, MovedField>>,
  existing: ExternalRef | null,
): ProposalSyncConflictedV1 {
  return {
    ...attemptOf(job, attempt),
    cause,
    fields: cause === "moved" ? { ...fields } : {},
    existing: cause === "duplicate" ? existing : null,
  };
}

/**
 * The system reopen after a conflict (decision 6): `proposal.reviewed` v3 from the `sync` origin,
 * reopening the approval the job synced, with no sign-in, input, or time, on the `session`
 * surface, and as `seen` the card as it comes back: each field's proposed value, with the CRM's
 * value now beside the one the reviewer saw for each field that moved.
 */
export function conflictReopen(
  proposal: ProposalView,
  userId: string,
  reviewId: string,
  tierOf: TierOf,
  moved: Readonly<Record<string, MovedField>>,
): ProposalReviewedV3 {
  const prior = proposal.review?.seen?.fields ?? {};
  const fields: ReviewSeen["fields"] = {};
  for (const [name, field] of Object.entries(proposal.fields)) {
    const before = prior[name];
    const live = moved[name];
    fields[name] = {
      proposed: field.value,
      ...(before?.base !== undefined ? { base: before.base } : {}),
      ...(live !== undefined
        ? { current: live.live }
        : before?.current !== undefined
          ? { current: before.current }
          : {}),
    };
  }
  const { target } = proposal;
  return {
    reviewId,
    proposalId: proposal.proposalId,
    decision: "reopened",
    target: null,
    mode: "system",
    batchId: null,
    policy: null,
    undoes: proposal.review?.reviewId ?? null,
    reason: "conflict",
    seen: {
      tier: tierOf(proposal).tier,
      fields,
      target:
        target.decision === "none"
          ? null
          : {
              entityId: target.entityId,
              offered: target.candidates
                .slice(0, MAX_TARGET_CANDIDATES)
                .map((candidate) => candidate.entityId),
            },
      relinked: null,
      clip: "none",
    },
    timing: { decisionMs: 0, handlingMs: 0 },
    input: "none",
    surface: "session",
    syncEligibleAt: null,
    by: { userId, auth: null },
  };
}
