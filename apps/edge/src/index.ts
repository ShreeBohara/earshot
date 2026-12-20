// The edge Worker (docs/adr/0003): the session socket's front door, the Durable Objects that hold
// sessions, and the Queue consumer that flushes them to Postgres; from Phase 6 (WP3,
// docs/adr/0040) also the sync outbox: `SyncWorkflow`, one `ConnectionDO` per CRM connection, the
// sweep on a cron trigger, and the `dispatchSync` and `retrySync` RPCs; from Phase 7 (WP5a,
// docs/adr/0060) the calendar sync on the same trigger.
import { WorkerEntrypoint } from "cloudflare:workers";
import { PRICE_TABLE_DATE, priceStt } from "@earshot/voice/prices";
import { createApp } from "./app";
import { runCalendarCron } from "./calendar/cron";
import { runMirrorCron } from "./mirror/cron";
import {
  handleFlushQueue,
  type PurgeResult,
  purgeSessions,
  queueSink,
  type SealResult,
  sealSessions,
} from "./queue";
import { SessionRuntime } from "./session-do";
import { runSweep } from "./sync/cron";
import { type DispatchResult, dispatchSync, type RetryResult, retrySync } from "./sync/dispatch";

export { ConnectionDO } from "./sync/connection-do";
export { SyncWorkflow } from "./sync/workflow";

/** One per capture session, with production dependencies: `@earshot/agent` and the Queue. */
export class SessionDO extends SessionRuntime {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, {
      sink: queueSink(env.FLUSH),
      priceStt,
      priceTableDate: PRICE_TABLE_DATE,
    });
  }
}

const app = createApp();

/**
 * The default entrypoint: HTTP (`fetch`), the flush consumer (`queue`), the sync sweep
 * (`scheduled`), and RPC methods for the web app's `EDGE` service binding: `purgeSessions`,
 * `sealSessions`, `dispatchSync`, and `retrySync`. RPC methods aren't reachable over HTTP.
 */
export default class EdgeWorker extends WorkerEntrypoint<Env> {
  override fetch(request: Request): Promise<Response> | Response {
    return app.fetch(request, this.env, this.ctx);
  }

  override async queue(batch: MessageBatch): Promise<void> {
    await handleFlushQueue(batch, this.env, this.ctx);
  }

  /**
   * The minute tick (wrangler.jsonc's cron trigger): the sync sweep (docs/adr/0040), the CRM
   * mirror (docs/adr/0045), and a phase of the calendar sync (docs/adr/0060).
   */
  override async scheduled(_controller: ScheduledController): Promise<void> {
    const jobs = await Promise.allSettled([
      runSweep(this.env, this.ctx),
      runMirrorCron(this.env),
      runCalendarCron(this.env),
    ]);
    if (jobs.some((job) => job.status === "rejected")) throw new Error("Scheduled work failed");
  }

  /**
   * Deletes the sessions' Durable Object storage. The web app calls it before deleting the rows of
   * a session or an account (`env.EDGE.purgeSessions(ids)`), with at most 500 ids a call.
   */
  async purgeSessions(sessionIds: readonly string[]): Promise<PurgeResult> {
    return purgeSessions(this.env, sessionIds);
  }

  /**
   * Seals the sessions' Durable Objects now, for the web app's repair path: each answers `live`,
   * `sealing`, `sealed`, or `gone` (`env.EDGE.sealSessions(ids)`, at most 500 ids a call).
   */
  async sealSessions(sessionIds: readonly string[]): Promise<SealResult> {
    return sealSessions(this.env, sessionIds);
  }

  /**
   * Starts sync jobs' Workflow instances after the web app's review route commits them
   * (`env.EDGE.dispatchSync(jobs)`, at most 100 a call, each `{ jobId, workspaceId, attempt }`).
   */
  async dispatchSync(jobs: readonly unknown[]): Promise<DispatchResult> {
    return dispatchSync(this.env, jobs);
  }

  /** Retry: the next attempt of a failed job, if the caller saw the attempt that failed. */
  async retrySync(job: unknown): Promise<RetryResult> {
    return retrySync(this.env, job);
  }
}
