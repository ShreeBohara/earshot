// What the outbox's orchestration runs on (Phase 6 spec §4.5, §4.6; docs/adr/0040): `SyncIO`, the
// world outside a job's steps, and `SyncStore`, one database transaction's view of it. Postgres
// implements both in `@earshot/db` (each transaction a `withTenant` one, as the session's user);
// `@earshot/crm/testing` implements them in memory, for workerd's tests and the chaos test. The
// orchestration (`runSyncJob`) and the sweep (`sweepSync`) are written once against them.
import type {
  CrmMapping,
  CrmProvider,
  ProposalReviewedV3,
  SyncErrorKind,
  SyncedRecord,
} from "@earshot/core";
import type {
  EventEnvelope,
  ReviewRefusal,
  SyncEventInput,
  SyncRefusal,
  TierOf,
} from "@earshot/events";
import type { AuditSigner } from "@earshot/keys/server";
import type { CrmAdapter, CrmContext, CrmSchema } from "../adapter";
import type { DemoStore } from "../demo/store";
import type { SyncReader } from "./reader";

/** Where a job stands (`sync_jobs.state`; §4.5). */
export const SYNC_JOB_STATES = [
  "pending",
  "syncing",
  "synced",
  "failed",
  "conflicted",
  "canceled",
] as const;
export type SyncJobState = (typeof SYNC_JOB_STATES)[number];

/**
 * A Workflow instance's params, and nothing else (decision 15): the job, its workspace (whose rows
 * row-level security lets the job read), and the attempt this instance runs. Its id is
 * `sync-<jobId>-<attempt>`.
 */
export interface SyncParams {
  readonly jobId: string;
  readonly workspaceId: string;
  readonly attempt: number;
}

/** A `sync_jobs` row, as the outbox reads it. */
export interface SyncJob {
  readonly id: string;
  readonly workspaceId: string;
  readonly proposalId: string;
  /** The approval it syncs. */
  readonly reviewId: string;
  readonly provider: CrmProvider;
  /** Null for the demo CRM. */
  readonly connectionId: string | null;
  readonly idempotencyKey: string;
  readonly attempt: number;
  readonly state: SyncJobState;
  /** When it may run: the review's `syncEligibleAt`, as an ISO time. */
  readonly notBefore: string;
  readonly mappingVersion: number | null;
  readonly approvalHash: string | null;
  readonly planHash: string | null;
  /** Completed prefix length, and the sender of the next write while its outcome is unknown. */
  readonly progress: { readonly next: number; readonly sender: string | null };
  readonly errorKind: SyncErrorKind | null;
  /** A fixed code: the CRM's code, or why the claim canceled the job. */
  readonly lastError: string | null;
  readonly records: readonly SyncedRecord[];
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
}

/** The columns a step changes on a job. */
export interface SyncJobPatch {
  readonly state?: SyncJobState;
  readonly attempt?: number;
  readonly mappingVersion?: number | null;
  readonly planHash?: string | null;
  readonly progress?: SyncJob["progress"];
  readonly errorKind?: SyncErrorKind | null;
  readonly lastError?: string | null;
  readonly records?: readonly SyncedRecord[];
  readonly startedAt?: Date | null;
  readonly finishedAt?: Date | null;
}

/** A job to make, one per approval (`insertSyncJobs`). */
export interface SyncJobItem {
  readonly approvalHash?: string | null;
  readonly proposalId: string;
  readonly reviewId: string;
  readonly provider: CrmProvider;
  readonly connectionId: string | null;
  /** The review's `syncEligibleAt`. */
  readonly notBefore: string;
  readonly idempotencyKey: string;
}

/** A record of the workspace's mirror (`crm_entities`), as plans and jobs read it. */
export interface MirrorRow {
  /** Last store change to the mirror row, for binding a decision stored before its job. */
  readonly updatedAt?: string;
  readonly entityId: string;
  /** Null for the demo CRM's rows and any other row with no CRM behind it. */
  readonly connectionId: string | null;
  readonly kind: "company" | "contact" | "deal";
  readonly externalId: string;
  readonly name: string;
  readonly properties: Readonly<Record<string, unknown>>;
}

/** A connected CRM, as a sync reads it (WP5 stores connections, their schema, and mappings). */
export interface SyncConnection {
  readonly privateGrant?: { readonly ownerId: string; readonly actorId: string };
  /** Workspace of a persisted connection (WP5), used at credential resolution. */
  readonly workspaceId?: string;
  /** Latest store change to the account, API base, schema, or mapping. Required for external delivery. */
  readonly configuredAt?: string;
  readonly id: string;
  readonly provider: Exclude<CrmProvider, "demo">;
  /** Only an `active` connection takes writes. */
  readonly status: string;
  readonly accountId: string;
  readonly apiBase: string;
  readonly schema: CrmSchema;
  /** The mapping version jobs plan with, and the SHA-256 of its canonical JSON. */
  readonly mapping: {
    readonly version: number;
    readonly sha256: string;
    readonly mapping: CrmMapping;
  };
}

/** Which CRMs the workspace can sync to now: the demo CRM loaded, and its active connections. */
export interface WorkspaceCrm {
  readonly demo: boolean;
  readonly connections: readonly {
    readonly id: string;
    readonly provider: Exclude<CrmProvider, "demo">;
    readonly createdAt: string;
  }[];
}

/** An event the outbox appends: one of the sync's own, or the system reopen after a conflict. */
export type SyncAppend =
  | SyncEventInput
  | { readonly type: "proposal.reviewed"; readonly payload: ProposalReviewedV3 };

/** What `appendSyncEvents` did: appended, or refused one event with a writer's rule. */
export type SyncAppendOutcome =
  | { readonly ok: true; readonly appended: readonly EventEnvelope[] }
  | {
      readonly ok: false;
      readonly index: number;
      readonly reason: SyncRefusal | ReviewRefusal;
      readonly detail: string;
    };

/** How `appendSyncEvents` writes: the checkpoint's signer, the clock, and event ids. */
export interface SyncAppendOptions {
  readonly signer: AuditSigner;
  readonly now: Date;
  readonly newId: () => string;
  /** The likely-edit tiers the reopen's `seen` and checks read; `tierOf` unless a test passes one. */
  readonly tierOf?: TierOf;
}

/** A field's live value, written into the mirror at a conflict, for CRMs other than the demo CRM. */
export interface MirrorLiveValue {
  readonly entityId: string;
  readonly field: string;
  readonly value: string | number | boolean | null;
}

/**
 * One transaction, pinned to a workspace (and, for writes, the session's user), under row-level
 * security. Postgres runs it in `withTenant`; the memory store runs it under one lock.
 */
export interface SyncStore {
  readonly workspaceId: string;
  /** A job of the workspace; null when there's none. */
  job(jobId: string): Promise<SyncJob | null>;
  /** The session a proposal belongs to, and the user who recorded it. */
  sessionOf(
    proposalId: string,
  ): Promise<{ readonly sessionId: string; readonly userId: string } | null>;
  /** The session's log, in seq order; with `lock`, after taking the session's advisory lock. */
  log(sessionId: string, options?: { readonly lock?: boolean }): Promise<readonly EventEnvelope[]>;
  /**
   * The log part of a claim, record, failure, or conflict: the session's lock, the writers' rules
   * against the folded log, the append after the last seq, the projections, then one audit row an
   * event and one checkpoint (`request: "sync"`), last (ADR-0032's lock order).
   */
  appendSyncEvents(
    sessionId: string,
    events: readonly SyncAppend[],
    connectionId: string | null,
    options: SyncAppendOptions,
  ): Promise<SyncAppendOutcome>;
  /** Changes a job, only while it's in one of `expect.states` (and at `expect.attempt`). */
  updateJob(
    jobId: string,
    patch: SyncJobPatch,
    expect: { readonly states: readonly SyncJobState[]; readonly attempt?: number },
  ): Promise<boolean>;
  /**
   * Makes jobs, one per approval, keeping any that exist (`ON CONFLICT DO NOTHING`), and answers
   * the params of those it made.
   */
  insertJobs(items: readonly SyncJobItem[]): Promise<readonly SyncParams[]>;
  /** The mirror's rows with these ids. */
  mirror(entityIds: readonly string[]): Promise<readonly MirrorRow[]>;
  /** The CRMs the workspace can sync to now. */
  crm(): Promise<WorkspaceCrm>;
  /** A connection, with its schema and mapping; null when it's gone or not usable yet (WP5). */
  connection(connectionId: string): Promise<SyncConnection | null>;
  /** The demo CRM's store, in this transaction. */
  demo(): DemoStore;
  /** Writes live values into the mirror, with history (`source: "sync"`), for a conflict. */
  writeMirror(values: readonly MirrorLiveValue[], at: Date): Promise<void>;
  /**
   * Records in the mirror what a sync wrote to a CRM other than the demo CRM: the records it made
   * or changed, with history and arrivals (`source: "sync"`). WP7 fills it; until then it writes
   * nothing. The demo CRM's store writes the demo CRM's own rows as it writes them.
   */
  mirrorSynced(connectionId: string, records: readonly SyncedRecord[], at: Date): Promise<void>;
  /**
   * Approvals the sweep makes jobs for (§4.5): in a sealed session, still their proposal's latest
   * review, eligible more than 2 minutes ago but within a day, with no job, whose record is in a
   * CRM the workspace has, and not loaded as part of a sample session. Their sessions and
   * proposals.
   */
  missedApprovals(
    now: Date,
  ): Promise<readonly { readonly sessionId: string; readonly proposalId: string }[]>;
}

/** Who a write transaction runs as: the session's user, in its workspace. */
export interface SyncTenant {
  readonly userId: string;
  readonly workspaceId: string;
}

/**
 * The outside world, as a job's steps reach it: the database (as the session's user, or read-only
 * for a job's load), adapters, a connection's `fetch` (through `ConnectionDO` in the edge Worker;
 * direct for tests), the audit signer, the clock, and ids. The demo CRM needs no connection: its
 * context is its store, in a transaction (`demoContext`).
 */
export interface SyncIO {
  /** A transaction as the session's user, in its workspace. */
  withTenant<T>(tenant: SyncTenant, fn: (store: SyncStore) => Promise<T>): Promise<T>;
  /**
   * A read-only transaction pinned to the workspace, before the job knows its session's user. It
   * exposes only the load and retry lookups. Postgres enforces READ ONLY alongside workspace RLS.
   */
  read<T>(workspaceId: string, fn: (store: SyncReader) => Promise<T>): Promise<T>;
  /** The adapter for a CRM; null when this deployment has none for it. */
  adapter(provider: CrmProvider): CrmAdapter | null;
  /** The context a connection's calls go through: its limiter, and its credential. */
  connect(connection: SyncConnection): CrmContext;
  /** Signs audit checkpoints; null without a usable key, and then claims wait (failing closed). */
  signer(): Promise<AuditSigner | null>;
  now(): Date;
  newId(): string;
}

/** What a job's run ended in, for the Workflow's output: codes only. */
export interface SyncRunResult {
  readonly outcome: "synced" | "failed" | "conflicted" | "canceled" | "skipped";
  readonly reason: string | null;
}
