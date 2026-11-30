// The development runner (Phase 6 WP3): under zero-setup `next dev`, the web app runs a sync job in
// process after the commit that made it, on the same orchestration and Postgres world as the edge
// Worker's SyncWorkflow. Here on PGlite with every migration, the demo CRM, and the demo adapter:
// a demo approval synced end to end, and a second start of the same job run once.

import { uuidv7 } from "@earshot/core";
import { claimJob, failJob, loadJob, type SyncParams } from "@earshot/crm/outbox";
import { approvalPayload, debriefDrafts, type FixtureProposal } from "@earshot/crm/testing";
import {
  appendEvents,
  loadDemoCrm,
  postgresSyncIO,
  readEvents,
  rebuildProjections,
  schema,
  withTenant,
  writeSessionReviews,
} from "@earshot/db";
import { defaultProjections, NO_EVENTS, replay } from "@earshot/events";
import { type AuditSigner, loadAuditSigningKey } from "@earshot/keys/server";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { withViewerTenant } from "@/lib/auth/viewer";
import type { Viewer } from "@/lib/auth/viewer-core";
import { runSyncInProcess } from "@/lib/sync/dev-runner";
import { retryRoute } from "@/lib/sync/retry";
import { cloneDb, memoryLogger, migratedTemplate, type TestDb } from "./support/harness";

const TENANT = { userId: "user-dev", workspaceId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" };

let template: PGlite;
let db: TestDb;
let signer: AuditSigner;

beforeAll(async () => {
  template = await migratedTemplate();
  const state = await loadAuditSigningKey({}, { development: true });
  if (state.status !== "development") throw new Error("no development key");
  signer = state.signer;
});

beforeEach(async () => {
  db = await cloneDb(template);
  await db
    .insert(schema.user)
    .values({ id: TENANT.userId, name: "Dev", email: "dev@example.test" });
  await db.insert(schema.workspaces).values({ id: TENANT.workspaceId, name: "Dev's" });
  await db.insert(schema.workspaceMembers).values({ ...TENANT, role: "owner" });
  await withTenant(db, TENANT, (tx) => loadDemoCrm(tx));
});

afterEach(async () => {
  await db.$client.close();
});

async function approvedJob() {
  const [deal] = await db
    .select({ id: schema.crmEntities.id, name: schema.crmEntities.name })
    .from(schema.crmEntities)
    .where(eq(schema.crmEntities.externalId, "demo:deal_001"));
  if (!deal) throw new Error("no demo deal");
  const sessionId = uuidv7();
  await db
    .insert(schema.sessions)
    .values({ id: sessionId, ...TENANT, mode: "debrief", engine: "cascaded" });
  const proposal: FixtureProposal = {
    proposalId: uuidv7(),
    reviewId: uuidv7(),
    type: "note",
    fields: { body: "Security review before legal signs." },
    target: { entityId: deal.id, kind: "deal", name: deal.name },
    decision: null,
  };
  const startedAt = new Date(Date.now() - 10 * 60_000);
  await withTenant(db, TENANT, async (tx) => {
    await appendEvents(
      tx,
      sessionId,
      NO_EVENTS,
      debriefDrafts({ sessionId, userId: TENANT.userId, startedAt, proposals: [proposal] }, uuidv7),
    );
    await rebuildProjections(tx, sessionId);
  });
  // The inbox's approval, through the review route's writer: its job, in its transaction.
  const now = new Date();
  const outcome = await withTenant(db, TENANT, (tx) =>
    writeSessionReviews(
      tx,
      sessionId,
      {
        reviews: [
          approvalPayload({ ...proposal, decision: "approved" }, TENANT.userId, now, {
            surface: "inbox",
          }),
        ],
        snoozes: [],
      },
      { signer, now, newId: uuidv7 },
    ),
  );
  if (!outcome.ok) throw new Error("the approval was refused");
  expect(outcome.jobs).toHaveLength(1);

  return { sessionId, outcome };
}
describe("the development runner", () => {
  it("syncs a demo approval end to end, in process, once", async () => {
    const { sessionId, outcome } = await approvedJob();
    const log = memoryLogger();
    const waits: number[] = [];
    const options = {
      db,
      log,
      signer: async () => signer,
      // The window's 30 s pass at once here; `next dev` waits them out.
      sleep: async (ms: number) => {
        waits.push(ms);
      },
    };
    await Promise.all([
      runSyncInProcess(outcome.jobs, options),
      runSyncInProcess(outcome.jobs, options),
    ]);

    expect(waits.some((ms) => ms > 25_000)).toBe(true);
    const [job] = await db.select().from(schema.syncJobs);
    expect(job).toMatchObject({ state: "synced", attempt: 1 });
    expect(await db.select().from(schema.crmDemoActivities)).toHaveLength(1);
    const events = await withTenant(db, TENANT, (tx) => readEvents(tx, sessionId));
    const { proposals } = replay(events, defaultProjections);
    expect(proposals[0]).toMatchObject({ status: "synced", sync: { state: "synced" } });
    expect(events.filter((event) => event.type === "proposal.sync_started")).toHaveLength(1);
    expect(log.lines.some((line) => line.includes("sync ran in process"))).toBe(true);
  });

  it("retries only the authenticated owner's exact failed attempt on its original job", async () => {
    const { sessionId, outcome } = await approvedJob();
    const [job] = outcome.jobs;
    if (!job) throw new Error("no job");
    const now = new Date(Date.now() + 60000);
    const io = postgresSyncIO({ db: () => db, signer: async () => signer, now: () => now });
    const loaded = await loadJob(job, io);
    if ("stop" in loaded) throw new Error("no load");
    await claimJob(job, loaded, io);
    await failJob(
      job,
      loaded,
      { kind: "fail", error: "transient", code: "timed_out", field: null },
      [],
      io,
    );
    const viewer = { workspaceId: TENANT.workspaceId, user: { id: TENANT.userId } } as Viewer;
    const tenant: typeof withViewerTenant = async (fn, as = viewer) =>
      withTenant(db, { workspaceId: as.workspaceId, userId: as.user.id }, (tx) => fn(tx, as));
    const attempts: SyncParams[] = [];
    const deps = {
      tenant,
      retry: async (params: SyncParams) => {
        attempts.push(params);
        await runSyncInProcess([{ ...params, attempt: params.attempt + 1 }], {
          db,
          signer: async () => signer,
          log: memoryLogger(),
          sleep: async () => {},
        });
        return { ok: true };
      },
    };
    const origin = "http://localhost:3100";
    const req = (body: unknown, from = origin) =>
      new Request(origin, {
        method: "POST",
        headers: { origin: from, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    expect(
      (
        await retryRoute(
          viewer,
          req({ attempt: 1 }, "https://invalid.example"),
          sessionId,
          job.jobId,
          deps,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await retryRoute(
          viewer,
          req({ attempt: 1, destination: "elsewhere" }),
          sessionId,
          job.jobId,
          deps,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await retryRoute(
          { ...viewer, user: { ...viewer.user, id: "another-rep" } },
          req({ attempt: 1 }),
          sessionId,
          job.jobId,
          deps,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await retryRoute(
          { ...viewer, workspaceId: uuidv7() },
          req({ attempt: 1 }),
          sessionId,
          job.jobId,
          deps,
        )
      ).status,
    ).toBe(404);
    expect((await retryRoute(viewer, req({ attempt: 1 }), uuidv7(), job.jobId, deps)).status).toBe(
      404,
    );
    expect((await retryRoute(viewer, req({ attempt: 2 }), sessionId, job.jobId, deps)).status).toBe(
      409,
    );
    expect(attempts).toEqual([]);
    expect((await retryRoute(viewer, req({ attempt: 1 }), sessionId, job.jobId, deps)).status).toBe(
      202,
    );
    expect((await retryRoute(viewer, req({ attempt: 1 }), sessionId, job.jobId, deps)).status).toBe(
      409,
    );
    expect(attempts).toEqual([job]);
    expect(await db.select().from(schema.syncJobs)).toMatchObject([
      { id: job.jobId, state: "synced", attempt: 2 },
    ]);
    expect(await db.select().from(schema.crmDemoActivities)).toHaveLength(1);
  });
});
