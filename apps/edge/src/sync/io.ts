// The edge Worker's side of the outbox (Phase 6 WP3; docs/adr/0040): the Postgres world a job's
// steps run on (a pool per step, ended when the step ends: a Worker's WebSocket can't outlive its
// request; ADR-0018), the context a connection's calls go through (its `ConnectionDO`, so the
// credential never enters a Workflow), and starting instances and reading their status.
import type { CrmContext } from "@earshot/crm";
import { demoAdapter } from "@earshot/crm/demo";
import {
  INSTANCE_EXISTS,
  type InstanceState,
  instanceId,
  MAX_DISPATCH,
  type StartReport,
  type SyncConnection,
  type SyncInstances,
  type SyncIO,
  type SyncParams,
} from "@earshot/crm/outbox";
import { externalAdapters } from "@earshot/crm/providers";
import { createPoolDb, type PoolDb, postgresSyncIO, storedConnection } from "@earshot/db";
import { auditSecrets, readAuditSigner } from "../config";
import { createLogger } from "../log";
import type { CheckDeps } from "./check";

/**
 * The database a job's steps run on: a pool opened at a step's first transaction and ended when the
 * step ends, so no connection outlives the invocation that opened it.
 */
export class StepPools {
  readonly #url: string;
  #db: PoolDb | null = null;

  constructor(url: string) {
    this.#url = url;
  }

  db(): PoolDb {
    this.#db ??= createPoolDb(this.#url);
    return this.#db;
  }

  async end(): Promise<void> {
    const db = this.#db;
    this.#db = null;
    if (db) await db.$client.end();
  }
}

/**
 * A connection's calls, through its `ConnectionDO` (one per connection, named by its id): the
 * limiter's token, the credential, and the connection's health are the object's, never the
 * Workflow's.
 */
export function connectionContext(env: Env, connection: SyncConnection): CrmContext {
  const stub = env.CONNECTION.get(env.CONNECTION.idFromName(connection.id));
  return {
    connection: { id: connection.id, accountId: connection.accountId, apiBase: connection.apiBase },
    fetch: (request, cost) =>
      stub.fetchCrm(request, {
        kind: cost.kind,
        provider: connection.provider,
        connectionId: connection.id,
        workspaceId: connection.workspaceId,
        accountId: connection.accountId,
        apiBase: connection.apiBase,
        configuredAt: connection.configuredAt,
        privateGrant: connection.privateGrant,
      }),
  };
}

/**
 * The outbox's world in the edge Worker: Postgres through `db` (the step's pool, or the sweep's),
 * the demo and external adapters, connections through their
 * `ConnectionDO` with their verified schemas, mappings and scoped credentials, and the audit
 * signing key, without which claims wait.
 */
export function edgeSyncIO(env: Env, db: () => PoolDb): SyncIO {
  return postgresSyncIO({
    db,
    adapters: { demo: demoAdapter, ...externalAdapters },
    connect: (connection) => connectionContext(env, connection),
    connections: storedConnection,
    signer: () => readAuditSigner(env),
  });
}

/** The error a Workflow binding throws for an instance id it doesn't have. */
function isMissing(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return /not[_ .-]?found/i.test(text);
}

/**
 * Starts jobs' instances with `createBatch`, at most 100 a call (its limit), each with its params
 * and nothing else, and counts each one created, already there (10405, started before), or not.
 */
export async function startJobs(
  binding: Workflow<SyncParams>,
  jobs: readonly SyncParams[],
): Promise<StartReport> {
  let started = 0;
  let existing = 0;
  let failed = 0;
  for (let at = 0; at < jobs.length; at += MAX_DISPATCH) {
    const chunk = jobs.slice(at, at + MAX_DISPATCH);
    const result = await binding.createBatch({
      instances: chunk.map((params) => ({
        id: instanceId(params),
        params: { jobId: params.jobId, workspaceId: params.workspaceId, attempt: params.attempt },
      })),
    });
    started += result.created.length;
    for (const error of result.errors) {
      if (error.code === INSTANCE_EXISTS || /already[_ .-]?exists/i.test(error.message))
        existing += 1;
      else failed += 1;
    }
  }
  return { started, existing, failed };
}

/** The sweep's view of the Workflow: an instance's status (`missing` when there's none), and starts. */
export function workflowInstances(binding: Workflow<SyncParams>): SyncInstances {
  return {
    async status(params) {
      let instance: WorkflowInstance;
      try {
        instance = await binding.get(instanceId(params));
      } catch (error) {
        if (isMissing(error)) return "missing";
        throw error;
      }
      try {
        return (await instance.status()).status as InstanceState;
      } catch (error) {
        if (isMissing(error)) return "missing";
        throw error;
      }
    },
    start: (jobs) => startJobs(binding, jobs),
  };
}

/**
 * Runs the sweep, or one of the watch's checks, on a pool of its own, ended after it (ADR-0018);
 * null without `DATABASE_URL`.
 */
export async function onPool<T>(
  env: Env,
  work: (deps: CheckDeps) => Promise<T>,
): Promise<T | null> {
  const url = env.DATABASE_URL?.trim();
  if (!url) return null;
  const db = createPoolDb(url);
  try {
    return await work({
      db,
      io: edgeSyncIO(env, () => db),
      instances: workflowInstances(env.SYNC),
      connect: (connection) => connectionContext(env, connection),
      log: createLogger([url, ...auditSecrets(env)]),
    });
  } finally {
    await db.$client.end();
  }
}
