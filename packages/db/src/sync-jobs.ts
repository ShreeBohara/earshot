// Sync jobs in Postgres (Phase 6 WP3, spec decisions 1 and 2, §4.5; docs/adr/0040): the outbox's
// rows, one per approval, made in the transaction that makes the approval eligible, and read and
// changed by the job's steps, the sweep, and Retry. Every function takes a transaction from
// `withTenant`, so row-level security confines it to one workspace.
import type { CrmProvider, SyncErrorKind, SyncedRecord } from "@earshot/core";
import type {
  MirrorRow,
  SyncJob,
  SyncJobItem,
  SyncJobPatch,
  SyncJobState,
  SyncParams,
  WorkspaceCrm,
} from "@earshot/crm/outbox";
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  like,
  or,
  sql,
  type TablesRelationalConfig,
} from "drizzle-orm";
import type { PgQueryResultHKT, PgTransaction } from "drizzle-orm/pg-core";
import { DEMO_CRM_EXTERNAL_ID_PREFIX } from "./demo-crm";
import { crmConnections, crmEntities, proposals, syncJobs } from "./schema";
import { currentTenant } from "./tenant";

type Tx<
  TQueryResult extends PgQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
> = PgTransaction<TQueryResult, TFullSchema, TSchema>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const JOB_COLUMNS = {
  id: syncJobs.id,
  workspaceId: syncJobs.workspaceId,
  proposalId: syncJobs.proposalId,
  reviewId: syncJobs.reviewId,
  provider: syncJobs.provider,
  connectionId: syncJobs.connectionId,
  idempotencyKey: syncJobs.idempotencyKey,
  attempt: syncJobs.attempt,
  state: syncJobs.state,
  notBefore: syncJobs.notBefore,
  mappingVersion: syncJobs.mappingVersion,
  approvalHash: syncJobs.approvalHash,
  planHash: syncJobs.planHash,
  progress: syncJobs.progress,
  errorKind: syncJobs.errorKind,
  lastError: syncJobs.lastError,
  records: syncJobs.records,
  startedAt: syncJobs.startedAt,
  finishedAt: syncJobs.finishedAt,
};

type JobRow = {
  [K in keyof typeof JOB_COLUMNS]: (typeof JOB_COLUMNS)[K]["_"]["data"];
};

function toJob(row: JobRow): SyncJob {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    proposalId: row.proposalId,
    reviewId: row.reviewId,
    provider: row.provider as CrmProvider,
    connectionId: row.connectionId,
    idempotencyKey: row.idempotencyKey,
    attempt: row.attempt,
    state: row.state as SyncJobState,
    notBefore: row.notBefore.toISOString(),
    mappingVersion: row.mappingVersion,
    approvalHash: row.approvalHash,
    planHash: row.planHash,
    progress: row.progress,
    errorKind: (row.errorKind as SyncErrorKind | null) ?? null,
    lastError: row.lastError,
    records: row.records as unknown as SyncedRecord[],
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

/**
 * Makes one job per approval, in the caller's transaction: `ON CONFLICT (idempotency_key) DO
 * NOTHING`, so a second insert for the same approval keeps the first job. Each job is `pending`, at
 * attempt 1, waiting for `not_before` (the review's `syncEligibleAt`). Answers the params of the
 * jobs it made, for their Workflow instances.
 */
export async function insertSyncJobs<
  TQueryResult extends PgQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
>(
  tx: Tx<TQueryResult, TFullSchema, TSchema>,
  items: readonly SyncJobItem[],
): Promise<SyncParams[]> {
  if (items.length === 0) return [];
  const { workspaceId } = await currentTenant(tx, "insertSyncJobs");
  const rows = await tx
    .insert(syncJobs)
    .values(
      items.map((item) => ({
        workspaceId,
        proposalId: item.proposalId,
        reviewId: item.reviewId,
        provider: item.provider,
        connectionId: item.connectionId,
        idempotencyKey: item.idempotencyKey,
        notBefore: new Date(item.notBefore),
        approvalHash: item.approvalHash ?? null,
      })),
    )
    .onConflictDoNothing({ target: syncJobs.idempotencyKey })
    .returning({ jobId: syncJobs.id, attempt: syncJobs.attempt });
  return rows.map((row) => ({ jobId: row.jobId, workspaceId, attempt: row.attempt }));
}

/** A job of the transaction's workspace, or null. */
export async function readSyncJob<
  TQueryResult extends PgQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
>(tx: Tx<TQueryResult, TFullSchema, TSchema>, jobId: string): Promise<SyncJob | null> {
  if (!UUID.test(jobId)) return null;
  const [row] = await tx.select(JOB_COLUMNS).from(syncJobs).where(eq(syncJobs.id, jobId)).limit(1);
  return row ? toJob(row as JobRow) : null;
}

/** Changes a job only while it's in one of `expect.states` (and at `expect.attempt`). */
export async function updateSyncJob<
  TQueryResult extends PgQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
>(
  tx: Tx<TQueryResult, TFullSchema, TSchema>,
  jobId: string,
  patch: SyncJobPatch,
  expect: { readonly states: readonly SyncJobState[]; readonly attempt?: number },
): Promise<boolean> {
  const set: Partial<typeof syncJobs.$inferInsert> = {};
  if (patch.state !== undefined) set.state = patch.state;
  if (patch.attempt !== undefined) set.attempt = patch.attempt;
  if (patch.planHash !== undefined) set.planHash = patch.planHash;
  if (patch.progress !== undefined) set.progress = patch.progress;
  if (patch.mappingVersion !== undefined) set.mappingVersion = patch.mappingVersion;
  if (patch.errorKind !== undefined) set.errorKind = patch.errorKind;
  if (patch.lastError !== undefined) set.lastError = patch.lastError;
  if (patch.records !== undefined) {
    set.records = patch.records.map((record) => ({ ...record })) as Record<string, unknown>[];
  }
  if (patch.startedAt !== undefined) set.startedAt = patch.startedAt;
  if (patch.finishedAt !== undefined) set.finishedAt = patch.finishedAt;
  const changed = await tx
    .update(syncJobs)
    .set(set)
    .where(
      and(
        eq(syncJobs.id, jobId),
        inArray(syncJobs.state, [...expect.states]),
        expect.attempt === undefined ? undefined : eq(syncJobs.attempt, expect.attempt),
      ),
    )
    .returning({ id: syncJobs.id });
  return changed.length > 0;
}

/** The mirror's rows with these ids, in the transaction's workspace. */
export async function mirrorRows<
  TQueryResult extends PgQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
>(tx: Tx<TQueryResult, TFullSchema, TSchema>, entityIds: readonly string[]): Promise<MirrorRow[]> {
  const ids = [...new Set(entityIds.map((id) => id.toLowerCase()))].filter((id) => UUID.test(id));
  if (ids.length === 0) return [];
  const rows = await tx
    .select({
      updatedAt: crmEntities.updatedAt,
      entityId: crmEntities.id,
      connectionId: crmEntities.connectionId,
      kind: crmEntities.kind,
      externalId: crmEntities.externalId,
      name: crmEntities.name,
      properties: crmEntities.properties,
    })
    .from(crmEntities)
    .where(inArray(crmEntities.id, ids));
  return rows.map((row) => ({
    ...row,
    kind: row.kind as MirrorRow["kind"],
    updatedAt: row.updatedAt.toISOString(),
  }));
}

/** The CRMs the transaction's workspace can sync to now: the demo CRM, and an active connection. */
export async function workspaceCrm<
  TQueryResult extends PgQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
>(tx: Tx<TQueryResult, TFullSchema, TSchema>): Promise<WorkspaceCrm> {
  const [demo] = await tx
    .select({ id: crmEntities.id })
    .from(crmEntities)
    .where(
      and(
        isNull(crmEntities.connectionId),
        like(crmEntities.externalId, `${DEMO_CRM_EXTERNAL_ID_PREFIX}%`),
      ),
    )
    .limit(1);
  const { userId } = await currentTenant(tx, "workspaceCrm");
  const connections = await tx
    .select({
      id: crmConnections.id,
      provider: crmConnections.provider,
      createdAt: crmConnections.createdAt,
    })
    .from(crmConnections)
    .where(
      and(
        eq(crmConnections.status, "active"),
        or(isNull(crmConnections.grantOwnerId), eq(crmConnections.grantOwnerId, userId)),
      ),
    )
    .orderBy(asc(crmConnections.createdAt), asc(crmConnections.id));
  return {
    demo: demo !== undefined,
    connections: connections.map((row) => ({
      id: row.id,
      provider: row.provider as Exclude<CrmProvider, "demo">,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}

/**
 * The session's jobs still waiting to start, for a start that may have been lost (the flush starts
 * them again on a redelivery of the seal: an instance can't start twice).
 */
export async function pendingSyncJobs<
  TQueryResult extends PgQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
>(tx: Tx<TQueryResult, TFullSchema, TSchema>, sessionId: string): Promise<SyncParams[]> {
  if (!UUID.test(sessionId)) return [];
  const rows = await tx
    .select({ jobId: syncJobs.id, workspaceId: syncJobs.workspaceId, attempt: syncJobs.attempt })
    .from(syncJobs)
    .innerJoin(
      proposals,
      and(eq(proposals.workspaceId, syncJobs.workspaceId), eq(proposals.id, syncJobs.proposalId)),
    )
    .where(and(eq(proposals.sessionId, sessionId), eq(syncJobs.state, "pending")))
    .orderBy(asc(syncJobs.notBefore), asc(syncJobs.id));
  return rows;
}

/**
 * The approvals in the transaction's workspace the sweep makes jobs for, by session and proposal:
 * the same rule as migration 0021's function's `missing` rows (see there), under row-level
 * security. A test holds the two to one another.
 */
export async function missedApprovals<
  TQueryResult extends PgQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
>(
  tx: Tx<TQueryResult, TFullSchema, TSchema>,
  now: Date,
): Promise<{ sessionId: string; proposalId: string }[]> {
  const at = now.toISOString();
  const result: unknown = await tx.execute(sql`
    select p.session_id::text as "sessionId", p.id::text as "proposalId"
      from proposals p
      join sessions s on s.workspace_id = p.workspace_id and s.id = p.session_id
      cross join lateral (
        select case
                 when jsonb_typeof(p.review -> 'target') = 'object'
                   then p.review -> 'target' ->> 'entityId'
                 when p.target ->> 'decision' = 'linked' then p.target ->> 'entityId'
               end as entity_id,
               case
                 when jsonb_typeof(p.review -> 'target') = 'object'
                   then jsonb_typeof(p.review -> 'target' -> 'entityId') = 'null'
                 else p.target ->> 'decision' = 'new'
               end as new_record,
               p.target -> 'company' ->> 'entityId' as company_id
      ) t
     where s.sealed_at is not null
       and p.status in ('approved', 'edited')
       and p.review_id is not null
       and p.sync_eligible_at < ${at}::timestamptz - interval '2 minutes'
       and p.sync_eligible_at > ${at}::timestamptz - interval '1 day'
       and not exists (
         select 1 from sync_jobs j where j.workspace_id = p.workspace_id and j.review_id = p.review_id
       )
       and not exists (
         select 1 from session_events e
          where e.workspace_id = p.workspace_id and e.session_id = p.session_id
            and e.type = 'session.sealed'
            and (e.payload ->> 'by' = 'import' or substr(s.id::text, 15, 1) = '8')
            and e.seq > p.reviewed_seq
       )
       and (
         exists (
           select 1 from crm_entities ce
            where ce.workspace_id = p.workspace_id
              and ce.id::text = coalesce(t.entity_id, case when t.new_record then t.company_id end)
              and (not t.new_record or ce.kind = 'company')
              and ((ce.connection_id is null and ce.external_id like 'demo:%')
                   or (substr(s.id::text, 15, 1) <> '8' and exists (
                     select 1 from crm_connections c
                      where c.workspace_id = ce.workspace_id and c.id = ce.connection_id
                        and c.status = 'active'))))
         or (t.new_record and t.company_id is null and (
           ((substr(s.id::text, 15, 1) = '8' or not exists (
                select 1 from crm_connections c
                 where c.workspace_id = p.workspace_id and c.status = 'active'))
            and exists (
                select 1 from crm_entities ce where ce.workspace_id = p.workspace_id
                   and ce.connection_id is null and ce.external_id like 'demo:%')
            and exists (
                select 1 from audit_log a where a.workspace_id = p.workspace_id
                   and a.action = 'demo_crm.loaded' and a.at <= p.reviewed_at))
           or (substr(s.id::text, 15, 1) <> '8' and (
                select count(*) = 1 and min(c.created_at) <= p.reviewed_at
                  from crm_connections c
                 where c.workspace_id = p.workspace_id and c.status = 'active'))))
       )
     order by p.sync_eligible_at, p.id
  `);
  const rows = Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? []);
  return rows as { sessionId: string; proposalId: string }[];
}
