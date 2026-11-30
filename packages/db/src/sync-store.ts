// The outbox's world on Postgres (Phase 6 WP3; docs/adr/0040): `SyncStore` over a `withTenant`
// transaction, and `SyncIO` over a database, so `runSyncJob` and `sweepSync` (`@earshot/crm/outbox`)
// run against Postgres in the edge Worker's `SyncWorkflow`, the web app's development runner, and
// the PGlite tests. Each transaction runs as the session's user under row-level security; a job's
// load reads as no member of the workspace, before it knows its session's user.
import type { CrmProvider } from "@earshot/core";
import type { CrmAdapter, CrmContext } from "@earshot/crm";
import { demoAdapter } from "@earshot/crm/demo";
import {
  makeSyncJobs,
  type SyncConnection,
  type SyncIO,
  type SyncParams,
  type SyncStore,
  syncReader,
} from "@earshot/crm/outbox";
import { proposalsProjection, replay } from "@earshot/events";
import type { AuditSigner } from "@earshot/keys/server";
import { and, eq, isNotNull, sql, type TablesRelationalConfig } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT, PgTransaction } from "drizzle-orm/pg-core";
import { storedConnection } from "./crm-connections";
import { asFieldValue, recordCrmChanges } from "./crm-history";
import { createDemoStore } from "./demo-store";
import { lockSession, readEvents } from "./event-store";
import { wakeMirror } from "./mirror/poll";
import { crmEntities, proposals, sessions } from "./schema";
import {
  insertSyncJobs,
  mirrorRows,
  missedApprovals,
  readSyncJob,
  updateSyncJob,
  workspaceCrm,
} from "./sync-jobs";
import { appendSyncEvents } from "./sync-log";
import { withTenant } from "./tenant";

type Tx<
  TQueryResult extends PgQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
> = PgTransaction<TQueryResult, TFullSchema, TSchema>;

/**
 * The user a job's load reads as: no member of any workspace, so row-level security lets it read
 * this workspace's rows. The loader runs in a READ ONLY transaction.
 */
export const SYNC_READER = "earshot:sync-load";

/** Where a connection's schema and mapping come from (WP5 stores them); none by default yet. */
export type ConnectionSource = <
  TQueryResult extends PgQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
>(
  tx: Tx<TQueryResult, TFullSchema, TSchema>,
  connectionId: string,
) => Promise<SyncConnection | null>;

/** Until WP5 stores connections' schemas and mappings, no connection is usable for a sync. */
export const noConnections: ConnectionSource = async () => null;

export interface PostgresStoreOptions {
  readonly now?: () => Date;
  readonly newId?: () => string;
  readonly connections?: ConnectionSource;
}

/** The outbox's view of one `withTenant` transaction. */
export function postgresSyncStore<
  TQueryResult extends PgQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
>(
  tx: Tx<TQueryResult, TFullSchema, TSchema>,
  workspaceId: string,
  options: PostgresStoreOptions = {},
): SyncStore {
  const connections = options.connections ?? storedConnection;
  return {
    workspaceId,
    job: (jobId) => readSyncJob(tx, jobId),
    async sessionOf(proposalId) {
      const [row] = await tx
        .select({ sessionId: proposals.sessionId, userId: sessions.userId })
        .from(proposals)
        .innerJoin(
          sessions,
          and(
            eq(sessions.workspaceId, proposals.workspaceId),
            eq(sessions.id, proposals.sessionId),
          ),
        )
        .where(eq(proposals.id, proposalId))
        .limit(1);
      return row ?? null;
    },
    async log(sessionId, logOptions) {
      if (logOptions?.lock) await lockSession(tx, sessionId);
      return readEvents(tx, sessionId);
    },
    appendSyncEvents: (sessionId, events, connectionId, append) =>
      appendSyncEvents(tx, sessionId, events, connectionId, append),
    updateJob: (jobId, patch, expect) => updateSyncJob(tx, jobId, patch, expect),
    insertJobs: (items) => insertSyncJobs(tx, items),
    mirror: (entityIds) => mirrorRows(tx, entityIds),
    crm: () => workspaceCrm(tx),
    connection: (connectionId) => connections(tx, connectionId),
    demo: () =>
      createDemoStore(tx, {
        ...(options.now ? { now: options.now } : {}),
        ...(options.newId ? { newId: options.newId } : {}),
      }),
    async writeMirror(values, at) {
      for (const { entityId, field, value } of values) {
        const [row] = await tx
          .select({ properties: crmEntities.properties })
          .from(crmEntities)
          .where(and(eq(crmEntities.id, entityId), isNotNull(crmEntities.connectionId)))
          .limit(1)
          .for("update");
        if (!row) continue;
        const old = asFieldValue(row.properties[field]);
        if (old === value) continue;
        await tx
          .update(crmEntities)
          .set({
            properties: sql`${crmEntities.properties} || ${JSON.stringify({ [field]: value })}::jsonb`,
          })
          .where(eq(crmEntities.id, entityId));
        await recordCrmChanges(tx, [
          { entityId, field, old, new: value, source: "sync", changedAt: at },
        ]);
      }
    },
    mirrorSynced: (id, records, at) =>
      records.some(
        (r) => r.ref.object === "company" || r.ref.object === "contact" || r.ref.object === "deal",
      )
        ? wakeMirror(tx, workspaceId, id, at)
        : Promise.resolve(),
    missedApprovals: (now) => missedApprovals(tx, now),
  };
}

export interface PostgresSyncOptions<
  TQueryResult extends PgQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
> extends PostgresStoreOptions {
  /** The database a transaction runs on: the edge Worker's pool for the current step. */
  readonly db: () => PgDatabase<TQueryResult, TFullSchema, TSchema>;
  /** The adapters this deployment has; the demo CRM's by default. */
  readonly adapters?: Partial<Record<CrmProvider, CrmAdapter>>;
  /** A connection's calls: through its `ConnectionDO` in the edge Worker. */
  readonly connect?: (connection: SyncConnection) => CrmContext;
  readonly signer: () => Promise<AuditSigner | null>;
}

/** The outbox's world on Postgres. */
export function postgresSyncIO<
  TQueryResult extends PgQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
>(options: PostgresSyncOptions<TQueryResult, TFullSchema, TSchema>): SyncIO {
  const adapters: Partial<Record<CrmProvider, CrmAdapter>> = options.adapters ?? {
    demo: demoAdapter,
  };
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? (() => crypto.randomUUID());
  const storeOptions = { ...options, now, newId };
  return {
    withTenant: (tenant, fn) =>
      withTenant(options.db(), tenant, (tx) =>
        fn(postgresSyncStore(tx, tenant.workspaceId, storeOptions)),
      ),
    read: (workspaceId, fn) =>
      withTenant(
        options.db(),
        { userId: SYNC_READER, workspaceId },
        (tx) => fn(syncReader(postgresSyncStore(tx, workspaceId, storeOptions))),
        "read only",
      ),
    adapter: (provider) => adapters[provider] ?? null,
    connect: (connection) => {
      if (!options.connect) throw new Error("this deployment can't reach a CRM connection yet");
      return options.connect(connection);
    },
    signer: options.signer,
    now,
    newId,
  };
}

/**
 * The jobs a session's seal owes (spec decision 2): one for each approval the log holds that is
 * still its proposal's latest review, policy approvals included, to the CRM its record is in.
 * Called by the flush in the transaction that appends `session.sealed`, and by the repair path's
 * seal. Answers the params of the jobs it made.
 */
export async function insertSealSyncJobs<
  TQueryResult extends PgQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
>(
  tx: Tx<TQueryResult, TFullSchema, TSchema>,
  workspaceId: string,
  sessionId: string,
  options: PostgresStoreOptions = {},
): Promise<readonly SyncParams[]> {
  const { proposals: folded } = replay(await readEvents(tx, sessionId), {
    proposals: proposalsProjection,
  });
  return makeSyncJobs(postgresSyncStore(tx, workspaceId, options), sessionId, folded);
}

/**
 * The jobs a web request's approvals owe (spec decision 2): one for each review among `reviewIds`
 * that is still its proposal's latest, an approval or an edit, in the transaction that appended
 * them. Answers the params of the jobs it made.
 */
export async function insertReviewSyncJobs<
  TQueryResult extends PgQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
>(
  tx: Tx<TQueryResult, TFullSchema, TSchema>,
  workspaceId: string,
  sessionId: string,
  reviewIds: readonly string[],
  options: PostgresStoreOptions = {},
): Promise<readonly SyncParams[]> {
  if (reviewIds.length === 0) return [];
  const wanted = new Set(reviewIds);
  const { proposals: folded } = replay(await readEvents(tx, sessionId), {
    proposals: proposalsProjection,
  });
  return makeSyncJobs(
    postgresSyncStore(tx, workspaceId, options),
    sessionId,
    folded.filter((proposal) => proposal.review !== null && wanted.has(proposal.review.reviewId)),
  );
}
