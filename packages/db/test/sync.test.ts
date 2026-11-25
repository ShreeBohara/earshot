// The outbox on Postgres (Phase 6 WP3): jobs made once per approval, at the seal, through the review
// route's writer, and at the repair path's seal; the log writer's audit rows and checkpoint, which
// verify; a job run end to end on PGlite with the demo adapter on the engine simulator; every
// session replaying after each kind of result; and the sweep, with migration 0021's function. On
// PGlite with every migration and row-level security.
import { uuidv7 } from "@earshot/core";
import { type CrmAdapter, CrmError, idempotencyKey } from "@earshot/crm";
import { demoAdapter } from "@earshot/crm/demo";
import {
  DEMO_ROW_PREFIX,
  eventLineSha256,
  instanceId,
  runSyncJob,
  type SyncIO,
  type SyncParams,
  sweepSync,
} from "@earshot/crm/outbox";
import {
  debriefDrafts,
  type FixtureProposal,
  type LinkedTarget,
  parkedIO,
  undoPayload,
  WorkflowEngine,
} from "@earshot/crm/testing";
import { defaultProjections, NO_EVENTS, replay } from "@earshot/events";
import { type AuditSigner, loadAuditSigningKey } from "@earshot/keys/server";
import type { PGlite } from "@electric-sql/pglite";
import { eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { exportAuditChain, verifyAuditExport } from "../src/audit-chain";
import { DEMO_CRM_EXTERNAL_ID_PREFIX, loadDemoCrm, moveDemoField } from "../src/demo-crm";
import { appendEvents, readEvents } from "../src/event-store";
import { rebuildProjections } from "../src/projections";
import { eventSha256, sealSessionLog, writeSessionReviews } from "../src/reviews";
import { auditLog, crmDemoActivities, crmEntities, syncJobs } from "../src/schema";
import { insertSyncJobs, missedApprovals } from "../src/sync-jobs";
import { insertSealSyncJobs, postgresSyncIO } from "../src/sync-store";
import { syncSweepCandidates } from "../src/sync-sweep";
import { withTenant } from "../src/tenant";
import { A, B, cloneDb, migratedDb } from "./db";
import { createTenant } from "./tenants";

type Db = Awaited<ReturnType<typeof migratedDb>>["db"];

const START = new Date("2026-11-25T12:00:00.000Z");
const SESSIONS = Array.from(
  { length: 6 },
  (_, index) => `5e550000-0000-4000-8000-00000000000${index + 1}`,
);
const B_SESSION = "5e55bbbb-0000-4000-8000-000000000001";

let template: PGlite;
let signer: AuditSigner;
const opened: PGlite[] = [];

beforeAll(async () => {
  const state = await loadAuditSigningKey({}, { development: true });
  if (state.status !== "development") throw new Error("no development key");
  signer = state.signer;
  const { client, db } = await migratedDb();
  await createTenant(db, A, SESSIONS);
  await createTenant(db, B, [B_SESSION]);
  await withTenant(db, A, (tx) => loadDemoCrm(tx));
  template = client;
}, 60_000);

afterEach(async () => {
  await Promise.all(opened.splice(0).map((client) => client.close()));
});

afterAll(async () => {
  await template.close();
});

async function fresh(): Promise<Db> {
  const copy = await cloneDb(template);
  opened.push(copy.client);
  return copy.db;
}

/** The demo CRM's first company, contact, and deal in A, with what a card shows of each. */
async function demoTargets(db: Db): Promise<Record<"company" | "contact" | "deal", LinkedTarget>> {
  const rows = await db
    .select({
      id: crmEntities.id,
      externalId: crmEntities.externalId,
      name: crmEntities.name,
      properties: crmEntities.properties,
      kind: crmEntities.kind,
    })
    .from(crmEntities)
    .where(inArray(crmEntities.externalId, ["demo:co_001", "demo:ct_001", "demo:deal_001"]));
  const of = (externalId: string): LinkedTarget => {
    const row = rows.find((candidate) => candidate.externalId === externalId);
    if (!row) throw new Error(`no ${externalId}`);
    const seen = Object.fromEntries(
      Object.entries(row.properties).filter(
        ([, value]) => typeof value === "string" || typeof value === "number" || value === null,
      ),
    ) as Record<string, string | number | null>;
    return { entityId: row.id, kind: row.kind as LinkedTarget["kind"], name: row.name, seen };
  };
  return { company: of("demo:co_001"), contact: of("demo:ct_001"), deal: of("demo:deal_001") };
}

const newId = () => uuidv7();

/** A sealed debrief in A, stored as the flush stores it, with the jobs its seal makes. */
async function seedSealed(
  db: Db,
  sessionId: string,
  proposals: readonly FixtureProposal[],
  options: { readonly startedAt?: Date; readonly tenant?: typeof A; readonly seal?: boolean } = {},
) {
  const tenant = options.tenant ?? A;
  const drafts = debriefDrafts(
    { sessionId, userId: tenant.userId, startedAt: options.startedAt ?? START, proposals },
    newId,
  );
  const events = options.seal === false ? drafts.slice(0, -1) : drafts;
  return withTenant(db, tenant, async (tx) => {
    await appendEvents(tx, sessionId, NO_EVENTS, events);
    await rebuildProjections(tx, sessionId);
    return options.seal === false ? [] : insertSealSyncJobs(tx, tenant.workspaceId, sessionId);
  });
}

function note(target: LinkedTarget, body = "Security review first."): FixtureProposal {
  return { proposalId: uuidv7(), reviewId: uuidv7(), type: "note", fields: { body }, target };
}

function dealUpdate(target: LinkedTarget, stage = "Contract sent"): FixtureProposal {
  return {
    proposalId: uuidv7(),
    reviewId: uuidv7(),
    type: "deal_update",
    fields: { stage, amount: 52_000, closeDate: "2026-12-20" },
    target,
  };
}

/** An engine running jobs on Postgres with the demo adapter (or a test's copy of it). */
function engineOn(db: Db, seed = 1, start = START, adapter: CrmAdapter = demoAdapter) {
  let engine: WorkflowEngine<SyncParams>;
  const base = postgresSyncIO({
    db: () => db,
    signer: async () => signer,
    now: () => engine.now(),
    newId,
    adapters: { demo: adapter },
  });
  const io: SyncIO = parkedIO(base, () => engine.park());
  engine = new WorkflowEngine<SyncParams>((params, step) => runSyncJob(params, step, io), {
    seed,
    start,
  });
  return {
    engine,
    io,
    start: (jobs: readonly SyncParams[]) => {
      for (const job of jobs) engine.create(instanceId(job), job);
    },
    instances: {
      status: async (params: SyncParams) => engine.status(instanceId(params)),
      start: async (jobs: readonly SyncParams[]) => {
        let started = 0;
        for (const job of jobs) if (engine.create(instanceId(job), job) === "created") started += 1;
        return { started, existing: jobs.length - started, failed: 0 };
      },
    },
  };
}

async function jobRows(db: Db) {
  return db.select().from(syncJobs).orderBy(syncJobs.notBefore);
}

async function replays(db: Db, sessionId: string, tenant = A) {
  const log = await withTenant(db, tenant, (tx) => readEvents(tx, sessionId));
  return replay(log, defaultProjections);
}

async function exportOf(db: Db, tenant = A) {
  const chain = await withTenant(db, tenant, (tx) => exportAuditChain(tx));
  return {
    format: "earshot.account-export",
    audit: { form: 1, keys: [signer.publicKey] },
    workspaces: [
      {
        id: tenant.workspaceId,
        tables: { audit_log: chain.entries, audit_checkpoints: chain.checkpoints },
      },
    ],
  };
}

describe("jobs", () => {
  it("makes one job per approval at the seal, and none twice", async () => {
    const db = await fresh();
    const { deal } = await demoTargets(db);
    const approved = note(deal);
    const rejected = { ...note(deal, "Not this one."), decision: "rejected" as const };
    const jobs = await seedSealed(db, SESSIONS[0] as string, [approved, rejected]);
    expect(jobs).toHaveLength(1);
    const [row] = await jobRows(db);
    expect(row).toMatchObject({
      proposalId: approved.proposalId,
      reviewId: approved.reviewId,
      provider: "demo",
      connectionId: null,
      attempt: 1,
      state: "pending",
      idempotencyKey: await idempotencyKey(approved.proposalId, approved.reviewId),
      notBefore: new Date(START.getTime() + 150_000),
    });
    const again = await withTenant(db, A, (tx) =>
      insertSealSyncJobs(tx, A.workspaceId, SESSIONS[0] as string),
    );
    expect(again).toEqual([]);
    expect(await jobRows(db)).toHaveLength(1);
  });

  it("keeps one job per key whoever inserts it", async () => {
    const db = await fresh();
    const { deal } = await demoTargets(db);
    const proposal = note(deal);
    await seedSealed(db, SESSIONS[0] as string, [proposal]);
    const item = {
      proposalId: proposal.proposalId,
      reviewId: proposal.reviewId,
      provider: "demo" as const,
      connectionId: null,
      notBefore: START.toISOString(),
      idempotencyKey: await idempotencyKey(proposal.proposalId, proposal.reviewId),
    };
    expect(await withTenant(db, A, (tx) => insertSyncJobs(tx, [item, item]))).toEqual([]);
  });

  it("makes no job in a workspace with no CRM to sync to", async () => {
    const db = await fresh();
    const proposal: FixtureProposal = {
      proposalId: uuidv7(),
      reviewId: uuidv7(),
      type: "note",
      fields: { body: "A new company." },
      target: { new: "company", words: "Northwind" },
    };
    expect(await seedSealed(db, B_SESSION, [proposal], { tenant: B })).toEqual([]);
  });

  it("makes a job for each approval the review route's writer appends after the seal", async () => {
    const db = await fresh();
    const { deal } = await demoTargets(db);
    const waiting = { ...note(deal), decision: null };
    const rejecting = { ...note(deal, "No."), decision: null };
    await seedSealed(db, SESSIONS[0] as string, [waiting, rejecting]);
    expect(await jobRows(db)).toHaveLength(0);
    const { approvalPayload } = await import("@earshot/crm/testing");
    const now = new Date(START.getTime() + 600_000);
    const outcome = await withTenant(db, A, (tx) =>
      writeSessionReviews(
        tx,
        SESSIONS[0] as string,
        {
          reviews: [
            { ...approvalPayload(waiting, A.userId, now, { surface: "inbox" }) },
            {
              ...approvalPayload({ ...rejecting, decision: "rejected" }, A.userId, now, {
                surface: "inbox",
              }),
            },
          ],
          snoozes: [],
        },
        { signer, now, newId },
      ),
    );
    expect(outcome.ok && outcome.jobs).toHaveLength(1);
    const [row] = await jobRows(db);
    expect(row).toMatchObject({ reviewId: waiting.reviewId, state: "pending" });
  });

  it("makes the jobs a repaired seal owes", async () => {
    const db = await fresh();
    const { deal } = await demoTargets(db);
    await seedSealed(db, SESSIONS[0] as string, [note(deal)], { seal: false });
    expect(
      await withTenant(db, A, (tx) =>
        sealSessionLog(tx, SESSIONS[0] as string, { now: START, newId }),
      ),
    ).toBe("sealed");
    expect(await jobRows(db)).toHaveLength(1);
  });

  it("names a demo row the way the store does, and hashes events as the review audit does", async () => {
    expect(DEMO_ROW_PREFIX).toBe(DEMO_CRM_EXTERNAL_ID_PREFIX);
    const db = await fresh();
    const { deal } = await demoTargets(db);
    await seedSealed(db, SESSIONS[0] as string, [note(deal)]);
    const log = await withTenant(db, A, (tx) => readEvents(tx, SESSIONS[0] as string));
    for (const event of log) expect(await eventLineSha256(event)).toBe(await eventSha256(event));
  });
});

describe("a job on Postgres with the demo adapter", () => {
  it("syncs once, with audit rows and a checkpoint that verify, and the session replays", async () => {
    const db = await fresh();
    const { deal, company } = await demoTargets(db);
    const proposals = [
      note(deal),
      {
        ...note(company),
        type: "task" as const,
        fields: { title: "Send the quote", dueDate: "2026-12-04" },
      },
    ];
    const jobs = await seedSealed(db, SESSIONS[0] as string, proposals);
    const run = engineOn(db);
    run.start(jobs);
    run.start(jobs); // a second dispatch: the same instance ids
    await run.engine.runUntilIdle();
    const rows = await jobRows(db);
    expect(rows.map((row) => row.state)).toEqual(["synced", "synced"]);
    expect(await db.select().from(crmDemoActivities)).toHaveLength(2);
    const { proposals: folded } = await replays(db, SESSIONS[0] as string);
    expect(folded.map((proposal) => proposal.status)).toEqual(["synced", "synced"]);
    const actions = (
      await db
        .select({ action: auditLog.action, detail: auditLog.detail })
        .from(auditLog)
        .where(eq(auditLog.workspaceId, A.workspaceId))
    ).map((row) => row.action);
    expect(actions.filter((action) => action.startsWith("proposal.sync"))).toEqual(
      ["proposal.sync_started", "proposal.sync_started", "proposal.synced", "proposal.synced"].sort(
        (a, b) => actions.indexOf(a) - actions.indexOf(b),
      ),
    );
    const verified = await verifyAuditExport(await exportOf(db), { allowDevelopmentKey: true });
    expect(verified.problems).toEqual([]);
    expect(verified.ok).toBe(true);
    const synced = await db
      .select({ detail: auditLog.detail })
      .from(auditLog)
      .where(eq(auditLog.action, "proposal.synced"));
    expect(synced[0]?.detail).toMatchObject({
      provider: "demo",
      connectionId: null,
      records: [expect.objectContaining({ object: expect.any(String), id: expect.any(String) })],
    });
    expect(JSON.stringify(synced[0]?.detail)).not.toContain("Security review");
  });

  it("cancels a job whose approval was undone before the claim", async () => {
    const db = await fresh();
    const { deal } = await demoTargets(db);
    const proposal = note(deal);
    const jobs = await seedSealed(db, SESSIONS[0] as string, [proposal]);
    const now = new Date(START.getTime() + 140_000);
    const undone = await withTenant(db, A, (tx) =>
      writeSessionReviews(
        tx,
        SESSIONS[0] as string,
        {
          reviews: [undoPayload(proposal.proposalId, proposal.reviewId, uuidv7(), A.userId, now)],
          snoozes: [],
        },
        { signer, now, newId },
      ),
    );
    expect(undone.ok).toBe(true);
    const run = engineOn(db);
    run.start(jobs);
    await run.engine.runUntilIdle();
    expect(await jobRows(db)).toEqual([
      expect.objectContaining({ state: "canceled", lastError: "not_latest" }),
    ]);
    expect(await db.select().from(crmDemoActivities)).toHaveLength(0);
    await replays(db, SESSIONS[0] as string);
  });

  it("reopens the card on a conflict, fails an unmapped stage, and every session replays", async () => {
    const db = await fresh();
    const { deal, contact } = await demoTargets(db);
    const moved = dealUpdate(deal);
    const unmapped = dealUpdate(deal, "a stage nobody has");
    const jobsA = await seedSealed(db, SESSIONS[0] as string, [moved]);
    const jobsB = await seedSealed(db, SESSIONS[1] as string, [unmapped]);
    await withTenant(db, A, (tx) =>
      moveDemoField(tx, { entityId: deal.entityId, field: "amount", now: START }),
    );
    void contact;
    const run = engineOn(db);
    run.start([...jobsA, ...jobsB]);
    await run.engine.runUntilIdle();
    const rows = await jobRows(db);
    expect(rows.find((row) => row.proposalId === moved.proposalId)).toMatchObject({
      state: "conflicted",
      lastError: "moved",
    });
    expect(rows.find((row) => row.proposalId === unmapped.proposalId)).toMatchObject({
      state: "failed",
      errorKind: "unmapped",
    });
    const conflicted = (await replays(db, SESSIONS[0] as string)).proposals[0];
    expect(conflicted).toMatchObject({
      status: "proposed",
      review: { reason: "conflict", mode: "system" },
    });
    expect(conflicted?.sync).toMatchObject({ state: "conflicted", error: { cause: "moved" } });
    const failed = (await replays(db, SESSIONS[1] as string)).proposals[0];
    expect(failed).toMatchObject({
      status: "failed",
      sync: { state: "failed", error: { kind: "unmapped", field: "stage" } },
    });
    const verified = await verifyAuditExport(await exportOf(db), { allowDevelopmentKey: true });
    expect(verified.problems).toEqual([]);
  });
});

describe("the sweep on Postgres", () => {
  it("answers the same missing approvals from the function and from the workspace's own query", async () => {
    const db = await fresh();
    const { deal } = await demoTargets(db);
    const sessionId = SESSIONS[0] as string;
    // An approval stored without its job, as a seal that predates the outbox would leave it.
    await seedSealed(db, sessionId, [note(deal)]);
    await db.delete(syncJobs);
    const now = new Date(START.getTime() + 10 * 60_000);
    const fromFunction = await syncSweepCandidates(db, now, 100);
    const fromWorkspace = await withTenant(db, A, (tx) => missedApprovals(tx, now));
    expect(fromFunction).toEqual([
      { workspaceId: A.workspaceId, userId: A.userId, jobId: null, state: "missing" },
    ]);
    expect(fromWorkspace).toHaveLength(1);
    // Too soon, and too late.
    expect(await syncSweepCandidates(db, new Date(START.getTime() + 200_000), 100)).toEqual([]);
    expect(
      await withTenant(db, A, (tx) =>
        missedApprovals(tx, new Date(START.getTime() + 2 * 86_400_000)),
      ),
    ).toEqual([]);
  });

  it("makes a missed job and starts a lost one", async () => {
    const db = await fresh();
    const { deal } = await demoTargets(db);
    await seedSealed(db, SESSIONS[0] as string, [note(deal, "Missed.")]);
    await db.delete(syncJobs);
    await seedSealed(db, SESSIONS[1] as string, [note(deal, "Lost.")]);
    const run = engineOn(db, 2);
    run.engine.spawn("later", () => run.engine.sleep(10 * 60_000));
    await run.engine.runUntilIdle();
    const report = await sweepSync({
      io: run.io,
      candidates: (now, limit) => syncSweepCandidates(db, now, limit),
      instances: run.instances,
    });
    expect(report).toMatchObject({ made: 1, started: 2, errors: 0 });
    await run.engine.runUntilIdle();
    expect((await jobRows(db)).map((row) => row.state)).toEqual(["synced", "synced"]);
    for (const sessionId of SESSIONS.slice(0, 2)) await replays(db, sessionId);
  });

  it("fails a syncing job whose instance vanished, in the log as well as the row", async () => {
    const db = await fresh();
    const { deal } = await demoTargets(db);
    const [job] = await seedSealed(db, SESSIONS[0] as string, [note(deal)]);
    if (!job) throw new Error("no job");
    let calls = 0;
    const run = engineOn(db, 3, START, {
      ...demoAdapter,
      execute: (write, done, ctx) => {
        calls += 1;
        if (calls === 1) throw new CrmError("transient", "The demo CRM didn't answer");
        return demoAdapter.execute(write, done, ctx);
      },
    });
    run.start([job]);
    // Claimed at the window's end, then waiting out a retry when its instance is lost.
    await run.engine.runUntilIdle({ until: START.getTime() + 151_000 });
    expect((await jobRows(db))[0]?.state).toBe("syncing");
    run.engine.vanish(instanceId(job));
    run.engine.spawn("later", () => run.engine.sleep(5 * 60_000));
    await run.engine.runUntilIdle();
    const report = await sweepSync({
      io: run.io,
      candidates: (now, limit) => syncSweepCandidates(db, now, limit),
      instances: run.instances,
    });
    expect(report.failed).toBe(1);
    expect((await jobRows(db))[0]).toMatchObject({
      state: "failed",
      errorKind: "unknown",
      lastError: "instance_lost",
    });
    const { proposals } = await replays(db, SESSIONS[0] as string);
    expect(proposals[0]?.sync).toMatchObject({
      state: "failed",
      error: { kind: "unknown", retryable: true },
    });
    const verified = await verifyAuditExport(await exportOf(db), { allowDevelopmentKey: true });
    expect(verified.problems).toEqual([]);
  });
});
