// A sync job's run (Phase 6 spec §4.5, decisions 1, 5 to 7, 15; docs/adr/0040), written once over
// a step runner and the outside world (`SyncIO`), so the edge Worker's `SyncWorkflow`, the engine
// simulator, and the development runner all run this code:
//
// 1. `load`: the job, its session and user, and when it may run. Ids and `not_before` only.
// 2. The window: `sleepUntil("window", not_before)`, the end of the undo window, when it was still
//    open at the load. No step.
// 3. `claim`, under the session's lock: if the job's review is still its proposal's latest,
//    approving or editing, in a sealed session, on a proposal nothing superseded, with the
//    connection active (or the demo CRM), append `proposal.sync_started` and set the job
//    `syncing`; otherwise cancel it with a reason code, and stop. Without an audit signing key it
//    waits, the job still `pending`: nothing is written to a CRM without its trail.
// 4. `check`: the plan, rebuilt (a refusal fails the job), and each live check read through the
//    connection. A moved value or a missing record goes to the conflict path.
// 5. `write <n>`, one step per planned write: the plan again, then `reconcile` unless the write
//    upserts by its marker, then `execute`. Each returns `{ index, op, ref }` and nothing else.
// 6. `record`, under the session's lock: `proposal.synced`, its audit row and checkpoint, and the
//    job `synced` with its records.
//
// The failure path (`fail`) and the conflict path (`conflict`) end a job whose steps stopped: a
// kind that isn't retried, retries that ran out, a moved value, a missing record, or a taken
// unique value. Every step is safe to run again: each re-reads what it would write, and a step
// that finds its own write already there writes nothing more.
import type { ExternalRef, FieldValue } from "@earshot/core";
import { tierOf as defaultTierOf } from "@earshot/understanding/tiers";
import type { CrmContext, WriteOutcome } from "../adapter";
import { demoContext } from "../demo/api";
import { CrmError } from "../errors";
import type { SyncIO, SyncJob, SyncParams, SyncRunResult, SyncStore, SyncTenant } from "./io";
import { retryableKind } from "./jobs";
import {
  conflictedPayload,
  conflictReopen,
  failedPayload,
  type MovedField,
  startedPayload,
  syncedPayload,
} from "./log";
import { foldJob, planJob } from "./plan";
import {
  CLAIM_STEP,
  CRM_STEP,
  DB_STEP,
  failure,
  faultOf,
  type StepContext,
  type StepFault,
  type StepRunner,
  SyncStepError,
  stepFault,
  unencodedFailure,
} from "./steps";

/** What `load` hands the later steps: ids, and when the job may run. */
export interface LoadedJob {
  readonly sessionId: string;
  readonly userId: string;
  readonly provider: SyncJob["provider"];
  readonly connectionId: string | null;
  readonly notBefore: string;
  /**
   * Whether the window was still open when the job loaded, so the run sleeps until it ends. Kept
   * in the step's result, so a replay decides the same way whatever the clock says then.
   */
  readonly waits: boolean;
}

/** What `claim` decided. */
export type ClaimResult =
  | { readonly outcome: "claimed" }
  | { readonly outcome: "canceled"; readonly reason: string }
  | { readonly outcome: "skipped"; readonly reason: string };

/** What `check` found: how many writes the plan has, its associations, and any conflict. */
export interface CheckResult {
  readonly writes: number;
  readonly associations: number;
  readonly conflict: {
    readonly cause: "moved" | "gone";
    readonly fields: readonly string[];
  } | null;
}

/** A conflict a job's steps found: a value that moved, a record that's gone, or one that's taken. */
export interface FoundConflict {
  readonly cause: "moved" | "gone" | "duplicate";
  readonly existing: ExternalRef | null;
}

/** The job's run: see the top of this file. */
export async function runSyncJob(
  params: SyncParams,
  step: StepRunner,
  io: SyncIO,
): Promise<SyncRunResult> {
  const loaded = await step.do("load", DB_STEP, () => loadJob(params, io));
  if ("stop" in loaded) return { outcome: "skipped", reason: loaded.stop };
  if (loaded.waits) await step.sleepUntil("window", new Date(loaded.notBefore));
  const claim = await step.do("claim", CLAIM_STEP, () => claimJob(params, loaded, io));
  if (claim.outcome !== "claimed") return { outcome: claim.outcome, reason: claim.reason };

  const outcomes: WriteOutcome[] = [];
  let checked: CheckResult | null = null;
  let conflict: FoundConflict | null = null;
  let failed: Extract<StepFault, { kind: "fail" }> | null = null;
  try {
    const check = await step.do("check", CRM_STEP, (ctx) => checkJob(params, loaded, io, ctx));
    checked = check;
    if (check.conflict !== null) {
      conflict = { cause: check.conflict.cause, existing: null };
    } else {
      for (let index = 0; index < check.writes; index++) {
        const done = outcomes.slice();
        outcomes.push(
          await step.do(`write ${index}`, CRM_STEP, (ctx) =>
            writeJob(params, loaded, index, done, io, ctx),
          ),
        );
      }
    }
  } catch (error) {
    const fault = faultOf(error) ?? unencodedFailure(error);
    if (fault.kind === "conflict") conflict = { cause: fault.cause, existing: fault.existing };
    // Retries that ran out end the job as the kind that was being retried.
    else if (fault.kind === "retry")
      failed = { kind: "fail", error: fault.error, code: null, field: null };
    else failed = fault;
  }

  if (conflict !== null) {
    const found = conflict;
    const moved = checked?.conflict?.cause === "moved" ? checked.conflict.fields : [];
    const ended = await step.do("conflict", CRM_STEP, (ctx) =>
      conflictJob(params, loaded, found, moved, io, ctx),
    );
    return { outcome: "conflicted", reason: ended.cause };
  }
  if (failed !== null) {
    const fault = failed;
    await step.do("fail", DB_STEP, () => failJob(params, loaded, fault, outcomes, io));
    return { outcome: "failed", reason: fault.error };
  }
  const associations = checked?.associations ?? 0;
  await step.do("record", DB_STEP, () => recordJob(params, loaded, outcomes, associations, io));
  return { outcome: "synced", reason: null };
}

function tenantOf(params: SyncParams, loaded: LoadedJob): SyncTenant {
  return { userId: loaded.userId, workspaceId: params.workspaceId };
}

/**
 * True when this instance may claim the job: a `pending` job at this attempt, or a `failed` one
 * whose latest failure offers Retry, one attempt earlier (a Retry's `sync-<jobId>-<attempt + 1>`).
 */
function claimable(job: SyncJob, attempt: number): boolean {
  if (job.state === "pending") return job.attempt === attempt;
  return job.state === "failed" && job.attempt + 1 === attempt && retryableKind(job.errorKind);
}

/** `load`: ids and `not_before` only, or why there's nothing to run. */
export async function loadJob(
  params: SyncParams,
  io: SyncIO,
): Promise<LoadedJob | { readonly stop: string }> {
  return io.read(params.workspaceId, async (store) => {
    const job = await store.job(params.jobId);
    if (job === null) return { stop: "gone" };
    if (!claimable(job, params.attempt)) {
      return { stop: job.attempt === params.attempt ? job.state : "stale_attempt" };
    }
    const session = await store.sessionOf(job.proposalId);
    if (session === null) return { stop: "gone" };
    return {
      sessionId: session.sessionId,
      userId: session.userId,
      provider: job.provider,
      connectionId: job.connectionId,
      notBefore: job.notBefore,
      waits: Date.parse(job.notBefore) > io.now().getTime(),
    };
  });
}

/** Why a claim cancels a job instead: the refusal that ended it, as a code. */
async function claimRefusal(
  store: SyncStore,
  job: SyncJob,
  loaded: LoadedJob,
  log: Awaited<ReturnType<SyncStore["log"]>>,
): Promise<string | null> {
  const folded = foldJob(log, job.proposalId);
  if (folded === null) return "unknown_proposal";
  const { proposal, session } = folded;
  if (session.sealedAt === null) return "unsealed";
  if (proposal.supersededBy !== null) return "superseded";
  const review = proposal.review;
  if (review === null || review.reviewId !== job.reviewId) return "not_latest";
  if (review.decision !== "approved" && review.decision !== "edited") return "not_approved";
  if (loaded.connectionId !== null) {
    const connection = await store.connection(loaded.connectionId);
    if (connection === null || connection.status !== "active") return "connection_inactive";
  }
  return null;
}

/** `claim`: the point of no return, or why the job won't sync. */
export async function claimJob(
  params: SyncParams,
  loaded: LoadedJob,
  io: SyncIO,
): Promise<ClaimResult> {
  const signer = await io.signer();
  if (signer === null) {
    // Failing closed: retried by the claim's own config, the job still pending.
    throw new Error("audit_unavailable: claims wait for a usable EARSHOT_AUDIT_SIGNING_KEY");
  }
  return io.withTenant(tenantOf(params, loaded), async (store) => {
    const log = await store.log(loaded.sessionId, { lock: true });
    const job = await store.job(params.jobId);
    if (job === null) return { outcome: "skipped", reason: "gone" };
    if (job.state === "syncing" && job.attempt === params.attempt) {
      // This attempt's claim committed before; its step ran again.
      return { outcome: "claimed" };
    }
    if (!claimable(job, params.attempt)) {
      return {
        outcome: "skipped",
        reason: job.attempt === params.attempt ? job.state : "stale_attempt",
      };
    }
    const now = io.now();
    const refusal = await claimRefusal(store, job, loaded, log);
    if (refusal !== null) {
      if (job.state !== "pending") return { outcome: "skipped", reason: refusal };
      await store.updateJob(
        job.id,
        { state: "canceled", lastError: refusal, finishedAt: now },
        { states: ["pending"], attempt: params.attempt },
      );
      return { outcome: "canceled", reason: refusal };
    }
    const connection =
      loaded.connectionId === null ? null : await store.connection(loaded.connectionId);
    const mapping = connection
      ? { version: connection.mapping.version, sha256: connection.mapping.sha256 }
      : null;
    const appended = await store.appendSyncEvents(
      loaded.sessionId,
      [
        {
          type: "proposal.sync_started",
          payload: startedPayload(job, params.attempt, mapping),
        },
      ],
      job.connectionId,
      { signer, now, newId: () => io.newId() },
    );
    if (!appended.ok) {
      throw new Error(`the claim was refused: ${appended.reason}`);
    }
    const moved = await store.updateJob(
      job.id,
      {
        state: "syncing",
        attempt: params.attempt,
        mappingVersion: mapping?.version ?? null,
        errorKind: null,
        lastError: null,
        records: [],
        startedAt: now,
        finishedAt: null,
      },
      { states: [job.state] },
    );
    if (!moved) throw new Error("the claimed job changed under the session's lock");
    return { outcome: "claimed" };
  });
}

/**
 * Runs `fn` with the context a job's CRM calls go through: the demo CRM's store in a transaction
 * as the session's user, or the connection's `fetch`, outside any transaction (a CRM call can take
 * a while, and holds no database connection meanwhile).
 */
async function withCrm<T>(
  params: SyncParams,
  loaded: LoadedJob,
  io: SyncIO,
  fn: (
    store: SyncStore | null,
    plan: Extract<Awaited<ReturnType<typeof planJob>>, { ok: true }>,
    ctx: CrmContext,
    job: SyncJob,
  ) => Promise<T>,
): Promise<T> {
  const adapter = io.adapter(loaded.provider);
  if (adapter === null) throw failure("unsupported", "no_adapter");
  const tenant = tenantOf(params, loaded);
  const prepare = async (store: SyncStore) => {
    const job = await store.job(params.jobId);
    if (job === null || job.state !== "syncing" || job.attempt !== params.attempt) {
      throw failure("unknown", "job_moved");
    }
    const plan = await planJob(store, job, loaded.sessionId, loaded.userId, adapter);
    if (!plan.ok) {
      if (plan.reason === "gone")
        throw new SyncStepError({ kind: "conflict", cause: "gone", existing: null });
      throw failure("auth", "connection_inactive");
    }
    return { job, plan };
  };
  if (loaded.connectionId === null) {
    return io.withTenant(tenant, async (store) => {
      const { job, plan } = await prepare(store);
      return fn(store, plan, demoContext(store.demo()), job);
    });
  }
  const { job, plan } = await io.withTenant(tenant, prepare);
  if (plan.connection === null) throw failure("auth", "connection_inactive");
  return fn(null, plan, io.connect(plan.connection), job);
}

/** Two field values are the same. */
function sameValue(a: FieldValue | undefined, b: FieldValue | undefined): boolean {
  return (a ?? null) === (b ?? null);
}

/** `check`: the plan (a refusal fails the job), then each live check through the connection. */
export async function checkJob(
  params: SyncParams,
  loaded: LoadedJob,
  io: SyncIO,
  ctx: StepContext,
): Promise<CheckResult> {
  try {
    return await withCrm(params, loaded, io, async (_store, plan, crm) => {
      const { result } = plan;
      if (!result.ok) throw failure(result.kind, null, result.field);
      const adapter = io.adapter(loaded.provider);
      if (adapter === null) throw failure("unsupported", "no_adapter");
      const moved: string[] = [];
      const byRef = new Map<string, typeof result.plan.checks>();
      for (const check of result.plan.checks) {
        const key = `${check.ref.object}:${check.ref.id}`;
        byRef.set(key, [...(byRef.get(key) ?? []), check]);
      }
      for (const checks of byRef.values()) {
        const first = checks[0];
        if (first === undefined) continue;
        const record = await adapter.get(
          first.ref,
          checks.map((check) => check.crmField),
          crm,
        );
        if (record === null) {
          return { writes: 0, associations: 0, conflict: { cause: "gone", fields: [] } };
        }
        for (const check of checks) {
          if (!sameValue(record.values[check.crmField], check.seen)) moved.push(check.field);
        }
      }
      const associations = result.plan.writes.reduce(
        (sum, write) => sum + write.associate.length,
        0,
      );
      return {
        writes: result.plan.writes.length,
        associations,
        conflict: moved.length > 0 ? { cause: "moved", fields: moved } : null,
      };
    });
  } catch (error) {
    throw stepFault(error, ctx.attempt);
  }
}

/** `write <n>`: the plan again, then `reconcile` unless the write upserts by its marker, then `execute`. */
export async function writeJob(
  params: SyncParams,
  loaded: LoadedJob,
  index: number,
  done: readonly WriteOutcome[],
  io: SyncIO,
  ctx: StepContext,
): Promise<WriteOutcome> {
  try {
    return await withCrm(params, loaded, io, async (_store, plan, crm) => {
      const { result } = plan;
      if (!result.ok) throw failure(result.kind, null, result.field);
      const write = result.plan.writes[index];
      if (write === undefined) throw failure("unknown", "plan_changed");
      const adapter = io.adapter(loaded.provider);
      if (adapter === null) throw failure("unsupported", "no_adapter");
      const record =
        write.object === "company" || write.object === "contact" || write.object === "deal";
      const mode = record
        ? adapter.capabilities.idempotency.records
        : adapter.capabilities.idempotency.activities;
      if (write.op === "create" && mode !== "upsert") {
        const found = await adapter.reconcile(write, done, crm);
        if (found !== null) return { index: found.index, op: found.op, ref: found.ref };
      }
      const outcome = await adapter.execute(write, done, crm);
      return { index: outcome.index, op: outcome.op, ref: outcome.ref };
    });
  } catch (error) {
    throw stepFault(error, ctx.attempt);
  }
}

/** Reads the job and its proposal under the session's lock, for the steps that end a job. */
async function settling(store: SyncStore, params: SyncParams, loaded: LoadedJob) {
  const log = await store.log(loaded.sessionId, { lock: true });
  const job = await store.job(params.jobId);
  const folded = job === null ? null : foldJob(log, job.proposalId);
  const sync = folded?.proposal.sync ?? null;
  const mine =
    sync !== null && job !== null && sync.jobId === job.id && sync.attempt === params.attempt;
  return { job, folded, sync: mine ? sync : null };
}

async function requireSigner(io: SyncIO) {
  const signer = await io.signer();
  if (signer === null) throw new Error("audit_unavailable: the sync's result needs its audit row");
  return signer;
}

/** `record`: `proposal.synced`, its audit row and checkpoint, and the job `synced`. */
export async function recordJob(
  params: SyncParams,
  loaded: LoadedJob,
  outcomes: readonly WriteOutcome[],
  associations: number,
  io: SyncIO,
): Promise<{ readonly records: number }> {
  const signer = await requireSigner(io);
  return io.withTenant(tenantOf(params, loaded), async (store) => {
    const { job, sync } = await settling(store, params, loaded);
    if (job === null) throw new Error("the job is gone");
    const now = io.now();
    const payload = syncedPayload(job, params.attempt, outcomes, associations);
    if (sync?.state !== "synced") {
      const appended = await store.appendSyncEvents(
        loaded.sessionId,
        [{ type: "proposal.synced", payload }],
        job.connectionId,
        { signer, now, newId: () => io.newId() },
      );
      if (!appended.ok) throw new Error(`the result was refused: ${appended.reason}`);
    }
    // The mirror rows the writes touched: the demo store wrote the demo CRM's as it went; a
    // connection's go through the store WP7 fills.
    if (job.connectionId !== null && sync?.state !== "synced") {
      await store.mirrorSynced(job.connectionId, payload.records, now);
    }
    await store.updateJob(
      job.id,
      { state: "synced", records: payload.records, finishedAt: now },
      { states: ["syncing"], attempt: params.attempt },
    );
    return { records: payload.records.length };
  });
}

/** `fail`: `proposal.sync_failed` with what landed, its audit row and checkpoint, and the job `failed`. */
export async function failJob(
  params: SyncParams,
  loaded: LoadedJob,
  fault: Extract<StepFault, { kind: "fail" }>,
  outcomes: readonly WriteOutcome[],
  io: SyncIO,
): Promise<{ readonly kind: string }> {
  const signer = await requireSigner(io);
  return io.withTenant(tenantOf(params, loaded), async (store) => {
    const { job, sync } = await settling(store, params, loaded);
    if (job === null) throw new Error("the job is gone");
    const now = io.now();
    const payload = failedPayload(job, params.attempt, fault, outcomes);
    if (sync?.state === "syncing") {
      const appended = await store.appendSyncEvents(
        loaded.sessionId,
        [{ type: "proposal.sync_failed", payload }],
        job.connectionId,
        { signer, now, newId: () => io.newId() },
      );
      if (!appended.ok) throw new Error(`the failure was refused: ${appended.reason}`);
    }
    await store.updateJob(
      job.id,
      { state: "failed", errorKind: payload.kind, lastError: payload.code, finishedAt: now },
      { states: ["syncing"], attempt: params.attempt },
    );
    return { kind: payload.kind };
  });
}

/**
 * `conflict`: re-reads the fields that moved (their live values go in the event, the reopen's
 * `seen`, and the mirror, so the card shows them), then appends `proposal.sync_conflicted` and the
 * system reopen in one transaction, with their audit rows and one checkpoint, and sets the job
 * `conflicted`. Live values aren't kept in the Workflow's state: `check` hands over field names.
 * A record that's gone by the re-read makes the conflict `gone`.
 */
export async function conflictJob(
  params: SyncParams,
  loaded: LoadedJob,
  found: FoundConflict,
  movedFields: readonly string[],
  io: SyncIO,
  ctx: StepContext,
): Promise<{ readonly cause: string }> {
  const signer = await requireSigner(io);
  let moved: Record<string, MovedField> = {};
  let entityId: string | null = null;
  if (found.cause === "moved" && movedFields.length > 0) {
    try {
      const read = await withCrm(params, loaded, io, async (_store, plan, crm) => {
        const adapter = io.adapter(loaded.provider);
        if (adapter === null || !plan.result.ok) return { fields: {}, entityId: null };
        const checks = plan.result.plan.checks.filter((check) => movedFields.includes(check.field));
        const first = checks[0];
        if (first === undefined) return { fields: {}, entityId: null };
        const record = await adapter.get(
          first.ref,
          checks.map((check) => check.crmField),
          crm,
        );
        if (record === null) return { fields: {}, entityId: null };
        const fields: Record<string, MovedField> = {};
        for (const check of checks) {
          fields[check.field] = { seen: check.seen, live: record.values[check.crmField] ?? null };
        }
        return { fields, entityId: plan.input.target?.entityId ?? null };
      });
      moved = read.fields;
      entityId = read.entityId;
    } catch (error) {
      if (!(error instanceof CrmError && error.kind === "not_found")) {
        throw stepFault(error, ctx.attempt);
      }
    }
  }
  const cause = found.cause === "moved" && Object.keys(moved).length === 0 ? "gone" : found.cause;
  return io.withTenant(tenantOf(params, loaded), async (store) => {
    const { job, folded, sync } = await settling(store, params, loaded);
    if (job === null || folded === null) throw new Error("the job is gone");
    const now = io.now();
    if (sync?.state === "syncing") {
      const conflicted = conflictedPayload(job, params.attempt, cause, moved, found.existing);
      const reopen = conflictReopen(
        folded.proposal,
        loaded.userId,
        io.newId(),
        defaultTierOf,
        moved,
      );
      const appended = await store.appendSyncEvents(
        loaded.sessionId,
        [
          { type: "proposal.sync_conflicted", payload: conflicted },
          { type: "proposal.reviewed", payload: reopen },
        ],
        job.connectionId,
        { signer, now, newId: () => io.newId() },
      );
      if (!appended.ok) throw new Error(`the conflict was refused: ${appended.reason}`);
      const live = entityId;
      if (job.connectionId !== null && live !== null && Object.keys(moved).length > 0) {
        await store.writeMirror(
          Object.entries(moved).map(([field, value]) => ({
            entityId: live,
            field,
            value: value.live,
          })),
          now,
        );
      }
    }
    await store.updateJob(
      job.id,
      { state: "conflicted", lastError: cause, finishedAt: now },
      { states: ["syncing"], attempt: params.attempt },
    );
    return { cause };
  });
}
