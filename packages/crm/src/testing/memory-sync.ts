// The outbox's world in memory (Phase 6 WP3; docs/adr/0040): `SyncIO` and `SyncStore` over plain
// maps, with the same rules as Postgres's (`checkSyncAppend`, `prepareAppend`'s checks, one audit
// row an event, a signed checkpoint an append), for the tests that can't reach Postgres: the edge
// Worker's workerd tests, which run the real `SyncWorkflow`, and the chaos test's thousand-job runs
// on the engine simulator. Worker-safe: no Node APIs and no Vitest.
//
// Each workspace is a database of its own: a transaction takes the workspace's lock, works on a
// copy, and keeps the copy only if it returns, so a transaction that throws changes nothing, and
// two never interleave. The engine simulator's `park` runs before each transaction and each CRM
// call, never inside a transaction, so its schedules interleave jobs only where Postgres could.
// The audit chain is hashed as `audit_entry_canonical` defines it (form 1, a JSON array), so an
// export of it verifies with `verifyAuditExport` as Postgres's does.
import type { CrmProvider, ProposalReviewedV3, SyncedRecord } from "@earshot/core";
import {
  checkReview,
  type EventDraft,
  type EventEnvelope,
  prepareAppend,
  proposalsProjection,
  replay,
  sessionProjection,
} from "@earshot/events";
import {
  type AuditPublicKey,
  type AuditSigner,
  signCheckpoint,
  toBase64Url,
} from "@earshot/keys/server";
import { tierOf as defaultTierOf } from "@earshot/understanding/tiers";
import type { CrmAdapter, CrmContext } from "../adapter";
import type { DemoStore } from "../demo/store";
import type {
  MirrorRow,
  SyncAppendOutcome,
  SyncConnection,
  SyncIO,
  SyncJob,
  SyncJobItem,
  SyncParams,
  SyncStore,
  SyncTenant,
  WorkspaceCrm,
} from "../outbox/io";
import {
  isDemoRow,
  isSampleSession,
  isSyncableApproval,
  makeSyncJobs,
  syncDestination,
} from "../outbox/jobs";
import { checkSyncAppend, syncAuditEntries } from "../outbox/log";
import { syncReader } from "../outbox/reader";
import type { SweepCandidate } from "../outbox/sweep";

/** An audit chain row, exactly as `exportAuditChain` exports one. */
export interface MemoryAuditEntry {
  readonly id: string;
  readonly workspaceId: string;
  readonly chainSeq: number;
  readonly actorUserId: string | null;
  readonly action: string;
  readonly subjectType: string | null;
  readonly subjectId: string | null;
  readonly detail: Record<string, unknown>;
  readonly at: string;
  readonly prevHash: string;
  readonly entryHash: string;
  readonly canonical: string;
}

/** A checkpoint, as exported. */
export interface MemoryCheckpoint {
  readonly id: string;
  readonly workspaceId: string;
  readonly chainSeq: number;
  readonly entryHash: string;
  readonly signedAt: string;
  readonly kid: string;
  readonly signature: string;
  readonly request: string;
}

/** A change the mirror's history keeps (`crm_entity_changes`). */
export interface MemoryMirrorChange {
  readonly entityId: string;
  readonly field: string;
  readonly old: unknown;
  readonly new: unknown;
  readonly at: string;
  readonly source: "sync";
}

interface SessionState {
  userId: string;
  log: EventEnvelope[];
}

interface WorkspaceState {
  readonly id: string;
  sessions: Map<string, SessionState>;
  jobs: Map<string, SyncJob>;
  mirror: Map<string, MirrorRow>;
  connections: Map<string, SyncConnection & { createdAt: string }>;
  /** When the workspace first had a CRM to sync to (the demo CRM loaded, or a connection made). */
  crmSince: string | null;
  audit: MemoryAuditEntry[];
  checkpoints: MemoryCheckpoint[];
  history: MemoryMirrorChange[];
  /** What syncs wrote to connections' CRMs, as the mirror's store (WP7) would record it. */
  synced: { connectionId: string; record: SyncedRecord; at: string }[];
}

export interface MemorySyncOptions {
  /** The clock; the engine simulator's, in its runs. */
  readonly now: () => Date;
  /** Signs checkpoints; null for a deployment without a usable key. */
  readonly signer: AuditSigner | null;
  /** The adapter for each CRM. */
  readonly adapters: Partial<Record<CrmProvider, CrmAdapter>>;
  /** The context a connection's calls go through: a test's CRM. */
  readonly connect?: (connection: SyncConnection) => CrmContext;
  /** The demo CRM's store, when a test syncs to it (kept outside the transactions). */
  readonly demo?: DemoStore;
  /** Runs before each transaction and each CRM call: the engine simulator's scheduling point. */
  readonly park?: () => Promise<void>;
  /** Event and row ids. */
  readonly newId?: () => string;
}

const ISO_MS = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3})Z$/;

/** A time as the canonical text renders `at`: microseconds, in UTC. */
function microIso(date: Date): string {
  const match = ISO_MS.exec(date.toISOString());
  return match ? `${match[1]}000Z` : date.toISOString();
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(text: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(text.length / 2);
  for (let index = 0; index < bytes.length; index++) {
    bytes[index] = Number.parseInt(text.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

/** A UUID-shaped id from a counter, so a seeded run names everything the same way. */
export function counterUuid(prefix: number, n: number): string {
  const tail = n.toString(16).padStart(12, "0");
  return `${prefix.toString(16).padStart(8, "0")}-0000-7000-8000-${tail}`;
}

/**
 * The outbox's world in memory: workspaces with their sessions' logs, jobs, mirror rows,
 * connections, and audit chains. `io` is the `SyncIO` a job's steps run on.
 */
export class MemorySyncWorld {
  readonly #options: MemorySyncOptions;
  readonly #workspaces = new Map<string, WorkspaceState>();
  readonly #locks = new Map<string, Promise<void>>();
  /** Idempotency keys are unique across every workspace, as `sync_jobs.idempotency_key` is. */
  readonly #keys = new Set<string>();
  #ids = 0;

  constructor(options: MemorySyncOptions) {
    this.#options = options;
  }

  /** A new id: the options' generator, or a counter. */
  newId(): string {
    if (this.#options.newId) return this.#options.newId();
    this.#ids += 1;
    return counterUuid(0x5eed, this.#ids);
  }

  /** The `SyncIO` a job's steps run on. */
  readonly io: SyncIO = {
    withTenant: (tenant, fn) => this.#transaction(tenant.workspaceId, tenant.userId, fn),
    read: (workspaceId, fn) =>
      this.#transaction(workspaceId, null, (store) => fn(syncReader(store))),
    adapter: (provider) => this.#options.adapters[provider] ?? null,
    connect: (connection) => {
      const connect = this.#options.connect;
      if (!connect) throw new Error("the memory world has no CRM for connections");
      const context = connect(connection);
      const park = this.#options.park;
      if (!park) return context;
      return {
        connection: context.connection,
        fetch: async (request, cost) => {
          await park();
          return context.fetch(request, cost);
        },
      };
    },
    signer: async () => this.#options.signer,
    now: () => this.#options.now(),
    newId: () => this.newId(),
  };

  // ── Seeding and reading, for tests ──

  /** Adds a workspace, if it's new. */
  workspace(workspaceId: string): void {
    if (this.#workspaces.has(workspaceId)) return;
    this.#workspaces.set(workspaceId, {
      id: workspaceId,
      sessions: new Map(),
      jobs: new Map(),
      mirror: new Map(),
      connections: new Map(),
      crmSince: null,
      audit: [],
      checkpoints: [],
      history: [],
      synced: [],
    });
  }

  #state(workspaceId: string): WorkspaceState {
    const state = this.#workspaces.get(workspaceId);
    if (!state) throw new Error(`no workspace ${workspaceId} in the memory world`);
    return state;
  }

  /** Adds a session with its log, as the flush would have stored it. */
  addSession(
    workspaceId: string,
    sessionId: string,
    userId: string,
    drafts: readonly EventDraft[],
  ): void {
    const state = this.#state(workspaceId);
    const log = prepareAppend({
      sessionId,
      expectedLastSeq: -1,
      actualLastSeq: -1,
      events: drafts,
      existingIds: new Set(),
    });
    replay(log, { proposals: proposalsProjection, session: sessionProjection });
    state.sessions.set(sessionId, { userId, log: [...log] });
  }

  /** Adds mirror rows; a demo row or a connection's row makes the workspace have a CRM from `since`. */
  addMirror(
    workspaceId: string,
    rows: readonly MirrorRow[],
    since: Date = this.#options.now(),
  ): void {
    const state = this.#state(workspaceId);
    for (const row of rows)
      state.mirror.set(row.entityId, { ...row, updatedAt: since.toISOString() });
    if (
      state.crmSince === null &&
      rows.some((row) => isDemoRow(row) || row.connectionId !== null)
    ) {
      state.crmSince = since.toISOString();
    }
  }

  /** Adds a connection; it gives the workspace a CRM from `since`. */
  addConnection(
    workspaceId: string,
    connection: SyncConnection,
    since: Date = this.#options.now(),
  ): void {
    const state = this.#state(workspaceId);
    state.connections.set(connection.id, {
      ...connection,
      configuredAt: since.toISOString(),
      createdAt: state.connections.get(connection.id)?.createdAt ?? since.toISOString(),
    });
    state.crmSince ??= since.toISOString();
  }

  /** A session's log. */
  log(workspaceId: string, sessionId: string): readonly EventEnvelope[] {
    return this.#state(workspaceId).sessions.get(sessionId)?.log ?? [];
  }

  /** Every session, by workspace. */
  sessions(): readonly {
    readonly workspaceId: string;
    readonly sessionId: string;
    readonly log: readonly EventEnvelope[];
  }[] {
    return [...this.#workspaces.values()].flatMap((state) =>
      [...state.sessions.entries()].map(([sessionId, session]) => ({
        workspaceId: state.id,
        sessionId,
        log: session.log,
      })),
    );
  }

  /** Every job, across workspaces. */
  jobs(): readonly SyncJob[] {
    return [...this.#workspaces.values()].flatMap((state) => [...state.jobs.values()]);
  }

  /**
   * The sweep's candidates, as migration 0021's function finds them in Postgres: pending jobs more
   * than 2 minutes past `not_before`, jobs claimed more than 2 minutes ago, and users with approvals
   * missing their jobs; due and stuck jobs first, oldest first, at most `limit`.
   */
  async sweepCandidates(now: Date, limit: number): Promise<SweepCandidate[]> {
    const cutoff = now.getTime() - 2 * 60_000;
    const due: (SweepCandidate & { at: number })[] = [];
    const missing: (SweepCandidate & { at: number })[] = [];
    for (const state of [...this.#workspaces.values()]) {
      for (const job of state.jobs.values()) {
        const pending = job.state === "pending" && Date.parse(job.notBefore) < cutoff;
        const stuck =
          job.state === "syncing" && job.startedAt !== null && Date.parse(job.startedAt) < cutoff;
        if (!pending && !stuck) continue;
        const session = [...state.sessions.values()].find((candidate) =>
          candidate.log.some(
            (event) =>
              event.type === "proposal.created" &&
              (event.payload as { proposalId?: unknown }).proposalId === job.proposalId,
          ),
        );
        if (!session) continue;
        due.push({
          workspaceId: state.id,
          userId: session.userId,
          jobId: job.id,
          state: job.state as "pending" | "syncing",
          at: Date.parse(job.notBefore),
        });
      }
      const users = new Set(
        (await this.#transaction(state.id, null, (store) => store.missedApprovals(now))).map(
          ({ sessionId }) => state.sessions.get(sessionId)?.userId,
        ),
      );
      for (const userId of users) {
        if (userId !== undefined)
          missing.push({ workspaceId: state.id, userId, jobId: null, state: "missing", at: 0 });
      }
    }
    due.sort((a, b) => a.at - b.at || (a.jobId ?? "").localeCompare(b.jobId ?? ""));
    return [...due, ...missing]
      .slice(0, Math.max(0, Math.min(limit, 500)))
      .map(({ at: _at, ...candidate }) => candidate);
  }

  /** A workspace's mirror history. */
  history(workspaceId: string): readonly MemoryMirrorChange[] {
    return this.#state(workspaceId).history;
  }

  /** What syncs handed the mirror's store for a workspace's connections (WP7 fills the real one). */
  mirrored(
    workspaceId: string,
  ): readonly { readonly connectionId: string; readonly record: SyncedRecord }[] {
    return this.#state(workspaceId).synced;
  }

  /**
   * An account export's audit sections for every workspace, as `/api/account/export` writes them,
   * for `verifyAuditExport`.
   */
  auditExport(keys: readonly AuditPublicKey[]): Record<string, unknown> {
    return {
      format: "earshot.account-export",
      audit: { form: 1, keys },
      workspaces: [...this.#workspaces.values()].map((state) => ({
        id: state.id,
        tables: { audit_log: state.audit, audit_checkpoints: state.checkpoints },
      })),
    };
  }

  /**
   * A person's review through the web route's writer, after the seal: checked from the `client`
   * origin against the folded log, appended, and its job made for an approval, in one transaction.
   * Answers the jobs it made, or the refusal. (Its audit row is the review route's business, which
   * this world leaves out: only the sync's rows are chained here.)
   */
  async writeReview(
    tenant: SyncTenant,
    sessionId: string,
    review: ProposalReviewedV3,
  ): Promise<
    | { readonly ok: true; readonly jobs: readonly SyncParams[] }
    | { readonly ok: false; readonly reason: string }
  > {
    return this.#transaction(tenant.workspaceId, tenant.userId, async (store, state) => {
      const session = state.sessions.get(sessionId);
      if (!session) return { ok: false as const, reason: "not_found" };
      const { proposals } = replay(session.log, { proposals: proposalsProjection });
      const check = checkReview(proposals, review, { tierOf: defaultTierOf, from: "client" });
      if (!check.ok) return { ok: false as const, reason: check.reason };
      const lastSeq = session.log.at(-1)?.seq ?? -1;
      const appended = prepareAppend({
        sessionId,
        expectedLastSeq: lastSeq,
        actualLastSeq: lastSeq,
        existingIds: new Set(session.log.map((event) => event.id)),
        events: [
          {
            id: this.newId(),
            ts: this.#options.now().toISOString(),
            type: "proposal.reviewed",
            schemaVersion: 3,
            payload: { ...review } as Record<string, unknown>,
          },
        ],
      });
      session.log.push(...appended);
      const folded = replay(session.log, { proposals: proposalsProjection }).proposals;
      const jobs = await makeSyncJobs(
        store,
        sessionId,
        folded.filter((proposal) => proposal.review?.reviewId === review.reviewId),
      );
      return { ok: true as const, jobs };
    });
  }

  /** Makes the jobs the seal owes a session: every syncable approval's, as the flush does. */
  async sealJobs(tenant: SyncTenant, sessionId: string): Promise<readonly SyncParams[]> {
    return this.#transaction(tenant.workspaceId, tenant.userId, async (store, state) => {
      const session = state.sessions.get(sessionId);
      if (!session) return [];
      const { proposals } = replay(session.log, { proposals: proposalsProjection });
      return makeSyncJobs(store, sessionId, proposals);
    });
  }

  // ── Transactions ──

  async #transaction<T>(
    workspaceId: string,
    userId: string | null,
    fn: (store: SyncStore, state: WorkspaceState) => Promise<T>,
  ): Promise<T> {
    await this.#options.park?.();
    const previous = this.#locks.get(workspaceId) ?? Promise.resolve();
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.#locks.set(
      workspaceId,
      previous.then(() => held),
    );
    await previous;
    try {
      const committed = this.#state(workspaceId);
      const working = structuredClone(committed);
      const keys = new Set<string>();
      const result = await fn(this.#store(working, userId, keys), working);
      for (const key of keys) this.#keys.add(key);
      this.#workspaces.set(workspaceId, working);
      return result;
    } finally {
      release();
    }
  }

  #store(state: WorkspaceState, userId: string | null, keys: Set<string>): SyncStore {
    const world = this;
    const options = this.#options;
    const writer = (): string => {
      if (userId === null) throw new Error("a read transaction can't write");
      return userId;
    };
    return {
      workspaceId: state.id,
      async job(jobId) {
        return state.jobs.get(jobId) ?? null;
      },
      async sessionOf(proposalId) {
        for (const [sessionId, session] of state.sessions) {
          if (
            session.log.some(
              (event) =>
                event.type === "proposal.created" &&
                (event.payload as { proposalId?: unknown }).proposalId === proposalId,
            )
          ) {
            return { sessionId, userId: session.userId };
          }
        }
        return null;
      },
      async log(sessionId) {
        return [...(state.sessions.get(sessionId)?.log ?? [])];
      },
      async appendSyncEvents(sessionId, events, connectionId, append): Promise<SyncAppendOutcome> {
        const actor = writer();
        const session = state.sessions.get(sessionId);
        if (!session) throw new Error(`no session ${sessionId}`);
        const check = checkSyncAppend(sessionId, session.log, events, {
          now: append.now,
          newId: append.newId,
          tierOf: append.tierOf ?? defaultTierOf,
        });
        if (!check.ok) return check;
        const lastSeq = session.log.at(-1)?.seq ?? -1;
        const appended = prepareAppend({
          sessionId,
          expectedLastSeq: lastSeq,
          actualLastSeq: lastSeq,
          events: check.drafts,
          existingIds: new Set(session.log.map((event) => event.id)),
        });
        session.log.push(...appended);
        const entries = await syncAuditEntries(appended, connectionId);
        for (const entry of entries) {
          const prev = state.audit.at(-1);
          const seq = (prev?.chainSeq ?? 0) + 1;
          const prevHash = prev?.entryHash ?? "0".repeat(64);
          const at = microIso(
            new Date(Math.max(append.now.getTime(), prev ? Date.parse(prev.at) : 0)),
          );
          const canonical = JSON.stringify([
            1,
            state.id,
            seq,
            actor,
            entry.action,
            entry.subjectType,
            entry.subjectId,
            entry.detail,
            at,
          ]);
          const entryHash = await sha256Hex(
            new Uint8Array([...fromHex(prevHash), ...new TextEncoder().encode(canonical)]),
          );
          state.audit.push({
            id: world.newId(),
            workspaceId: state.id,
            chainSeq: seq,
            actorUserId: actor,
            action: entry.action,
            subjectType: entry.subjectType,
            subjectId: entry.subjectId,
            detail: JSON.parse(JSON.stringify(entry.detail)) as Record<string, unknown>,
            at,
            prevHash,
            entryHash,
            canonical,
          });
        }
        const head = state.audit.at(-1);
        if (head) {
          const signed = await signCheckpoint(
            append.signer,
            { workspaceId: state.id, seq: head.chainSeq, head: head.entryHash },
            append.now,
          );
          state.checkpoints.push({
            id: world.newId(),
            workspaceId: state.id,
            chainSeq: head.chainSeq,
            entryHash: head.entryHash,
            signedAt: signed.ts,
            kid: signed.kid,
            signature: toBase64Url(signed.signature),
            request: "sync",
          });
        }
        return { ok: true, appended };
      },
      async updateJob(jobId, patch, expect) {
        writer();
        const job = state.jobs.get(jobId);
        if (!job || !expect.states.includes(job.state)) return false;
        if (expect.attempt !== undefined && job.attempt !== expect.attempt) return false;
        const iso = (value: Date | null | undefined, prior: string | null) =>
          value === undefined ? prior : value === null ? null : value.toISOString();
        state.jobs.set(jobId, {
          ...job,
          ...(patch.state !== undefined ? { state: patch.state } : {}),
          ...(patch.attempt !== undefined ? { attempt: patch.attempt } : {}),
          ...(patch.planHash !== undefined ? { planHash: patch.planHash } : {}),
          ...(patch.progress !== undefined ? { progress: patch.progress } : {}),
          ...(patch.mappingVersion !== undefined ? { mappingVersion: patch.mappingVersion } : {}),
          ...(patch.errorKind !== undefined ? { errorKind: patch.errorKind } : {}),
          ...(patch.lastError !== undefined ? { lastError: patch.lastError } : {}),
          ...(patch.records !== undefined ? { records: [...patch.records] } : {}),
          startedAt: iso(patch.startedAt, job.startedAt),
          finishedAt: iso(patch.finishedAt, job.finishedAt),
        });
        return true;
      },
      async insertJobs(items: readonly SyncJobItem[]) {
        writer();
        const made: SyncParams[] = [];
        for (const item of items) {
          if (world.#keys.has(item.idempotencyKey) || keys.has(item.idempotencyKey)) continue;
          keys.add(item.idempotencyKey);
          const id = world.newId();
          state.jobs.set(id, {
            id,
            workspaceId: state.id,
            proposalId: item.proposalId,
            reviewId: item.reviewId,
            provider: item.provider,
            connectionId: item.connectionId,
            idempotencyKey: item.idempotencyKey,
            attempt: 1,
            state: "pending",
            notBefore: new Date(item.notBefore).toISOString(),
            mappingVersion: null,
            approvalHash: item.approvalHash ?? null,
            planHash: null,
            progress: { next: 0, sender: null },
            errorKind: null,
            lastError: null,
            records: [],
            startedAt: null,
            finishedAt: null,
          });
          made.push({ jobId: id, workspaceId: state.id, attempt: 1 });
        }
        return made;
      },
      async mirror(entityIds) {
        return entityIds.flatMap((id) => {
          const row = state.mirror.get(id);
          return row ? [row] : [];
        });
      },
      async crm(): Promise<WorkspaceCrm> {
        const connections = [...state.connections.values()].filter(
          (item) => item.status === "active",
        );
        return {
          demo: [...state.mirror.values()].some(isDemoRow),
          connections,
        };
      },
      async connection(connectionId) {
        return state.connections.get(connectionId) ?? null;
      },
      demo() {
        if (!options.demo) throw new Error("the memory world has no demo CRM");
        return options.demo;
      },
      async writeMirror(values, at) {
        writer();
        for (const { entityId, field, value } of values) {
          const row = state.mirror.get(entityId);
          if (!row) continue;
          const old = row.properties[field] ?? null;
          if (old === value) continue;
          state.mirror.set(entityId, { ...row, properties: { ...row.properties, [field]: value } });
          state.history.push({
            entityId,
            field,
            old,
            new: value,
            at: at.toISOString(),
            source: "sync",
          });
        }
      },
      async mirrorSynced(connectionId, records, at) {
        writer();
        for (const record of records) {
          state.synced.push({ connectionId, record, at: at.toISOString() });
        }
      },
      async missedApprovals(now) {
        const missed: { sessionId: string; proposalId: string }[] = [];
        const crm = await this.crm();
        const reviewed = new Set([...state.jobs.values()].map((job) => job.reviewId));
        const newest = now.getTime() - 2 * 60_000;
        const oldest = now.getTime() - 24 * 60 * 60_000;
        for (const [sessionId, session] of state.sessions) {
          const { proposals, session: view } = replay(session.log, {
            proposals: proposalsProjection,
            session: sessionProjection,
          });
          if (view?.sealedAt === null || view === null) continue;
          const importSeal = session.log.find(
            (event) =>
              event.type === "session.sealed" &&
              ((event.payload as { by?: unknown }).by === "import" || isSampleSession(sessionId)),
          );
          for (const proposal of proposals) {
            const review = proposal.review;
            if (
              !isSyncableApproval(proposal) ||
              review === null ||
              review.syncEligibleAt === null
            ) {
              continue;
            }
            const eligible = Date.parse(review.syncEligibleAt);
            if (eligible >= newest || eligible <= oldest || reviewed.has(review.reviewId)) continue;
            if (importSeal !== undefined && importSeal.seq > review.seq) continue;
            if (syncDestination(proposal, state.mirror, crm, sessionId) === null) continue;
            const entityId = proposal.review?.target
              ? proposal.review.target.entityId
              : proposal.target.decision === "linked"
                ? proposal.target.entityId
                : null;
            if (entityId === null && (state.crmSince === null || state.crmSince > review.ts))
              continue;
            missed.push({ sessionId, proposalId: proposal.proposalId });
          }
        }
        return missed;
      },
    };
  }
}
