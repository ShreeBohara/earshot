// The chaos test (Phase 6 gate G2a, spec §6; docs/adr/0040): the outbox on the engine simulator,
// with faults by seed at every point of every job, and nothing lost or doubled.
//
// - 1,000 jobs (target) on MemoryCrm in each idempotency mode (`upsert`, `client_id`, `readback`),
//   on the outbox's world in memory;
// - about 100 jobs through PGlite and the demo adapter, so the SQL paths are covered too (the log
//   writer, the jobs, migration 0021's function, and the demo store).
//
// Faults: a request failing before it reaches the CRM, after the CRM committed and before it
// answered, and after its answer's status (MemoryCrm's, by seed); an instance restarting at every
// step boundary and mid-step, after a step's work and before its result is kept, and a step timing
// out after its work (the engine's); every job started twice, and some starts lost; two of the edge
// Worker's watches (docs/adr/0075) sweeping at once, some requests never reaching either, with only
// the hourly sweep behind them; a 429 storm (windows clustered on a CRM with a low rate limit); undos
// racing the claim; CRM values moved before the check; stages no mapping reads.
//
// Asserts: zero duplicate records; zero jobs lost (each synced, conflicted, canceled, or failed with
// a reason), and then nothing left looking, so the database can sleep; every session replays, and
// its log agrees with its jobs; every audit export verifies; no proposal text in any Workflow step's
// result. A failure names its seed: `CHAOS_SEED=<n> pnpm
// --filter @earshot/db exec vitest run test/sync-chaos.test.ts` replays it.
import { uuidv7 } from "@earshot/core";
import type { CrmAdapter, IdempotencyMode } from "@earshot/crm";
import { demoAdapter } from "@earshot/crm/demo";
import {
  instanceId,
  runSyncJob,
  type SyncIO,
  type SyncJob,
  type SyncParams,
  sweepSync,
  type WatchCheck,
} from "@earshot/crm/outbox";
import {
  approvalPayload,
  counterUuid,
  debriefDrafts,
  type FixtureProposal,
  type LinkedTarget,
  MemoryCrm,
  MemorySyncWorld,
  MemoryWatch,
  memoryAccounts,
  memoryConnection,
  parkedIO,
  SCENARIO_KINDS,
  scenarioProposal,
  seeded,
  undoPayload,
  WorkflowEngine,
} from "@earshot/crm/testing";
import { defaultProjections, type EventEnvelope, NO_EVENTS, replay } from "@earshot/events";
import { type AuditSigner, loadAuditSigningKey } from "@earshot/keys/server";
import type { PGlite } from "@electric-sql/pglite";
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exportAuditChain, verifyAuditExport } from "../src/audit-chain";
import { loadDemoCrm, moveDemoField } from "../src/demo-crm";
import { appendEvents, readEvents } from "../src/event-store";
import { rebuildProjections } from "../src/projections";
import { writeSessionReviews } from "../src/reviews";
import { crmDemoActivities, crmEntities, syncJobs } from "../src/schema";
import { insertSealSyncJobs, postgresSyncIO } from "../src/sync-store";
import { syncSweepCandidates } from "../src/sync-sweep";
import { withTenant } from "../src/tenant";
import { settledWorkspaces } from "../src/watch";
import { cloneDb, migratedDb } from "./db";
import { createTenant } from "./tenants";

const START = new Date("2026-11-25T12:00:00.000Z");
const SETTLED: ReadonlySet<string> = new Set(["synced", "conflicted", "canceled", "failed"]);
const SEED = Number(process.env.CHAOS_SEED ?? 0x0c4a05);

let signer: AuditSigner;
beforeAll(async () => {
  const state = await loadAuditSigningKey({}, { development: true });
  if (state.status !== "development") throw new Error("no development key");
  signer = state.signer;
});

/** Every marker a record or activity holds: its marker property, or its activity line. */
function markersIn(properties: Readonly<Record<string, unknown>>): string[] {
  const found = new Set<string>();
  for (const value of Object.values(properties)) {
    if (typeof value !== "string") continue;
    for (const match of value.matchAll(/es_[a-z2-7]{20}/g)) found.add(match[0]);
  }
  return [...found];
}

/** The markers more than one live record holds: a write that landed twice. */
function doubled(
  records: readonly {
    readonly id: string;
    readonly properties: Readonly<Record<string, unknown>>;
  }[],
): string[] {
  const holders = new Map<string, number>();
  for (const record of records) {
    for (const marker of markersIn(record.properties))
      holders.set(marker, (holders.get(marker) ?? 0) + 1);
  }
  return [...holders].filter(([, count]) => count > 1).map(([marker]) => marker);
}

/** The text a run's step results must never hold: every proposal's field values. */
function proposalText(proposals: readonly FixtureProposal[]): string[] {
  return proposals.flatMap((proposal) =>
    Object.values(proposal.fields).filter(
      (value): value is string => typeof value === "string" && value.length > 12,
    ),
  );
}

/**
 * What follows jobs up: two watches where production has one, so that checks overlap, and the hourly
 * sweep until every job has `settled`. A request puts its workspace on both, or now and then on one
 * or neither.
 */
function followUp(
  engine: WorkflowEngine<SyncParams>,
  random: () => number,
  check: WatchCheck,
  settled: () => boolean,
) {
  const watches = [new MemoryWatch(engine, check), new MemoryWatch(engine, check)];
  engine.spawn("hourly sweep", async () => {
    for (let hour = 0; hour < 3 * 24 && !settled(); hour++) {
      await engine.sleep(60 * 60_000);
      await check([]);
    }
  });
  return {
    watches,
    active: async (workspaceId: string) => {
      for (const watch of watches) if (random() < 0.8) await watch.active(workspaceId);
    },
  };
}

/** What every run checks of its jobs and logs, naming the seed. */
function checkSettled(
  seed: number,
  jobs: readonly Pick<
    SyncJob,
    "id" | "state" | "errorKind" | "lastError" | "proposalId" | "attempt"
  >[],
  logs: readonly { readonly log: readonly EventEnvelope[] }[],
): void {
  const label = `seed ${seed}`;
  const unsettled = jobs.filter((job) => !SETTLED.has(job.state));
  expect(
    unsettled.map((job) => `${job.id}:${job.state}`),
    `${label}: jobs not settled`,
  ).toEqual([]);
  expect(
    jobs.filter((job) => job.state === "failed" && job.errorKind === null).map((job) => job.id),
    `${label}: failed jobs without a reason`,
  ).toEqual([]);
  expect(
    jobs.filter((job) => job.state === "canceled" && job.lastError === null).map((job) => job.id),
    `${label}: canceled jobs without a reason`,
  ).toEqual([]);
  const byProposal = new Map(jobs.map((job) => [job.proposalId, job] as const));
  for (const { log } of logs) {
    const { proposals } = replay(log, defaultProjections);
    for (const proposal of proposals) {
      const job = byProposal.get(proposal.proposalId);
      if (!job || job.state === "canceled") continue;
      // The log agrees with the row: the job's latest attempt ended where its row says.
      if (proposal.sync?.jobId === job.id) {
        expect(proposal.sync.state, `${label}: proposal ${proposal.proposalId}'s log and job`).toBe(
          job.state,
        );
      } else {
        // Never claimed: only the sweep's failure of a lost instance leaves no attempt in the log.
        expect(job.state, `${label}: job ${job.id} has no attempt in its log`).toBe("failed");
      }
    }
  }
}

// ─── 1,000 jobs on MemoryCrm, in each idempotency mode ────────────────────────────────────────────

const JOBS = 1_000;
const PER_SESSION = 5;
const SESSIONS_PER_MINUTE = 20;

async function memoryRun(mode: IdempotencyMode, seed: number) {
  const random = seeded(seed);
  const crm = new MemoryCrm({
    idempotency: { records: mode, activities: mode },
    associations: mode === "readback" ? "separate" : "inline",
    start: START.toISOString(),
    // A 429 storm: twenty sessions' windows end in each minute, on a CRM that takes 25 calls a second.
    rateLimit: { limit: 25, windowMs: 1_000 },
    faults: { seed, before: 0.03, afterCommit: 0.03, afterResponse: 0.03 },
  });
  let engine: WorkflowEngine<SyncParams>;
  let ids = 0;
  const connectionId = counterUuid(0xc0, 1);
  const world = new MemorySyncWorld({
    now: () => engine.now(),
    signer,
    adapters: { [crm.provider]: crm },
    connect: () => {
      const context = crm.context();
      return {
        connection: context.connection,
        fetch: (request, cost) => {
          // MemoryCrm's clock follows the engine's, so its rate limit's windows pass.
          const behind = engine.now().getTime() - crm.now();
          if (behind > 0) crm.advance(behind);
          return context.fetch(request, cost);
        },
      };
    },
    park: () => engine.park(),
    newId: () => counterUuid(0xab, ++ids),
  });
  engine = new WorkflowEngine<SyncParams>((params, step) => runSyncJob(params, step, world.io), {
    seed,
    start: START,
    faults: { restart: 0.02, timeout: 0.02 },
  });
  const instances = {
    status: async (params: SyncParams) => engine.status(instanceId(params)),
    start: async (jobs: readonly SyncParams[]) => {
      let started = 0;
      for (const job of jobs) if (engine.create(instanceId(job), job) === "created") started += 1;
      return { started, existing: jobs.length - started, failed: 0 };
    },
  };
  const connection = await memoryConnection(crm, connectionId);
  const proposals: FixtureProposal[] = [];
  const sessionCount = JOBS / PER_SESSION;
  const unsettled = () => world.jobs().filter((job) => !SETTLED.has(job.state));
  const { watches, active } = followUp(
    engine,
    random,
    async (workspaceIds) => {
      await sweepSync({
        io: world.io,
        candidates: (now, limit) => world.sweepCandidates(now, limit),
        instances,
      });
      const open = new Set(unsettled().map((job) => job.workspaceId));
      return new Set(workspaceIds.filter((id) => !open.has(id)));
    },
    () => world.jobs().length > 0 && unsettled().length === 0,
  );
  for (let s = 0; s < sessionCount; s++) {
    const workspaceId = counterUuid(0x3a0000, Math.floor(s / 4) + 1).replace(/-7000-/, "-4000-");
    const userId = `user-${Math.floor(s / 4) + 1}`;
    world.workspace(workspaceId);
    world.addConnection(workspaceId, connection, START);
    const accounts = await memoryAccounts(crm, connectionId, s + 1, () => world.newId());
    world.addMirror(workspaceId, accounts.rows, START);
    const startedAt = new Date(START.getTime() + Math.floor(s / SESSIONS_PER_MINUTE) * 60_000);
    const sessionProposals = Array.from({ length: PER_SESSION }, (_, p) => {
      const n = s * PER_SESSION + p + 1;
      const kind = SCENARIO_KINDS[Math.floor(random() * SCENARIO_KINDS.length)] ?? "note.linked";
      const proposal = scenarioProposal(kind, accounts, n, () => world.newId());
      // A few stages no mapping reads: those jobs fail for good, before any write.
      const read =
        kind === "deal_update.linked" && random() < 0.05
          ? { ...proposal, fields: { ...proposal.fields, stage: "a stage nobody has" } }
          : proposal;
      // A fifth waits for the inbox, after the seal.
      return random() < 0.2 ? { ...read, decision: null } : read;
    });
    proposals.push(...sessionProposals);
    const sessionId = counterUuid(0x5e5500, s + 1);
    world.addSession(
      workspaceId,
      sessionId,
      userId,
      debriefDrafts({ sessionId, userId, startedAt, proposals: sessionProposals }, () =>
        world.newId(),
      ),
    );
    const tenant = { userId, workspaceId };
    const sealAt = startedAt.getTime() + 190_000 - START.getTime();
    // A start, twice and now and then not at all (the sweep finds those).
    const start = async (jobs: readonly SyncParams[]) => {
      if (random() < 0.05) return;
      await instances.start(jobs);
      if (random() < 0.5) await instances.start(jobs);
    };
    // The flush makes the seal's jobs, then starts them.
    engine.spawn(
      `seal ${s}`,
      async () => {
        const jobs = await world.sealJobs(tenant, sessionId);
        await active(workspaceId);
        await start(jobs);
      },
      sealAt,
    );
    for (const proposal of sessionProposals) {
      // The inbox's approvals after the seal, each with its job, whose window then runs.
      let window = sealAt;
      if (proposal.decision === null) {
        const approveAt = sealAt + 10_000 + Math.floor(random() * 60_000);
        window = approveAt + 30_000;
        engine.spawn(
          `approve ${proposal.proposalId}`,
          async () => {
            await active(workspaceId);
            const approved = await world.writeReview(
              tenant,
              sessionId,
              approvalPayload({ ...proposal, decision: "approved" }, userId, engine.now(), {
                surface: "inbox",
              }),
            );
            if (approved.ok) await start(approved.jobs);
          },
          approveAt,
        );
      }
      // Undos racing the claim: either side of the window's end, or of the seal's start.
      if (random() < 0.1) {
        engine.spawn(
          `undo ${proposal.proposalId}`,
          async () => {
            await active(workspaceId);
            await world.writeReview(
              tenant,
              sessionId,
              undoPayload(
                proposal.proposalId,
                proposal.reviewId,
                world.newId(),
                userId,
                engine.now(),
              ),
            );
          },
          window + Math.floor((random() - 0.4) * 4_000),
        );
      }
      // A CRM user moving a deal's amount after the rep looked.
      if (proposal.type === "deal_update" && "entityId" in proposal.target && random() < 0.1) {
        const deal = crm
          .records("deal")
          .find((record) =>
            accounts.rows.some((row) => row.externalId === record.id && row.kind === "deal"),
          );
        if (deal) {
          engine.spawn(
            `move ${proposal.proposalId}`,
            async () => {
              await crm
                .harness()
                .edit(
                  { object: "deal", id: deal.id, url: null },
                  { field: "amount", value: 1 + Math.floor(random() * 9_999) },
                );
            },
            sealAt - 5_000,
          );
        }
      }
    }
  }
  await engine.runUntilIdle();
  return { crm, world, engine, proposals, watches };
}

describe.each(["upsert", "client_id", "readback"] as const)("chaos on MemoryCrm, %s", (mode) => {
  it(`${JOBS} jobs: nothing lost, nothing doubled`, async () => {
    const seed = SEED + mode.length;
    const { crm, world, engine, proposals, watches } = await memoryRun(mode, seed);
    const jobs = world.jobs();
    const label = `seed ${seed} (${mode})`;
    expect(jobs.length, `${label}: jobs made`).toBeGreaterThan(JOBS * 0.9);
    // Zero duplicate records: each write's marker on one live record at most, whatever the mode.
    const records = crm
      .records()
      .map((record) => ({ id: record.id, properties: record.properties }));
    expect(doubled(records), `${label}: markers on more than one record`).toEqual([]);
    if (mode === "client_id") {
      const ids = crm.records().map((record) => record.id);
      expect(new Set(ids).size, `${label}: record ids`).toBe(ids.length);
    }
    // Every synced job's records are in the CRM.
    for (const job of jobs.filter((candidate) => candidate.state === "synced")) {
      for (const record of job.records) {
        const stored = crm.stored(record.ref.object, record.ref.id);
        expect(
          stored !== undefined && stored.deletedAt === null,
          `${label}: job ${job.id}'s ${record.ref.object}`,
        ).toBe(true);
      }
    }
    checkSettled(seed, jobs, world.sessions());
    expect(
      watches.map((watch) => watch.asleep),
      `${label}: watches asleep`,
    ).toEqual([true, true]);
    const verified = await verifyAuditExport(world.auditExport([signer.publicKey]), {
      allowDevelopmentKey: true,
    });
    expect(verified.problems, `${label}: audit export`).toEqual([]);
    expect(verified.ok, `${label}: audit export`).toBe(true);
    // Decision 15: no proposal text in what Workflows keep.
    const kept = engine
      .instanceIds()
      .map((id) => JSON.stringify([...engine.stepResults(id)]))
      .join("\n");
    for (const text of proposalText(proposals))
      expect(kept.includes(text), `${label}: "${text}" in a step result`).toBe(false);
    // The faults happened.
    expect(
      engine.injected.restarts + engine.injected.timeouts,
      `${label}: engine faults`,
    ).toBeGreaterThan(20);
    expect(
      crm.calls.filter((call) => call.fault !== null).length,
      `${label}: CRM faults`,
    ).toBeGreaterThan(20);
    expect(
      jobs.filter((job) => job.state === "synced").length,
      `${label}: most jobs sync`,
    ).toBeGreaterThan(JOBS * 0.5);
  }, 240_000);
});

// ─── About 100 jobs through PGlite and the demo adapter ───────────────────────────────────────────

describe("chaos on Postgres with the demo adapter", () => {
  const TENANTS = Array.from({ length: 4 }, (_, index) => ({
    userId: `user-chaos-${index + 1}`,
    workspaceId: `c4a05000-0000-4000-8000-00000000000${index + 1}`,
  }));
  const SESSION_COUNT = 20;
  const sessionIds = Array.from(
    { length: SESSION_COUNT },
    (_, index) => `c4a05e55-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
  );
  let client: PGlite;

  beforeAll(async () => {
    const { client: template, db } = await migratedDb();
    for (const [index, tenant] of TENANTS.entries()) {
      await createTenant(
        db,
        tenant,
        sessionIds.filter((_, s) => s % TENANTS.length === index),
      );
      await withTenant(db, tenant, (tx) => loadDemoCrm(tx));
    }
    client = (await cloneDb(template)).client;
    await template.close();
  }, 120_000);

  afterAll(async () => {
    await client?.close();
  });

  it("about 100 jobs: nothing lost, nothing doubled, and the SQL paths hold", async () => {
    const seed = SEED;
    const random = seeded(seed);
    const { drizzle } = await import("drizzle-orm/pglite");
    const schema = await import("../src/schema");
    const db = drizzle({ client, schema });
    let engine: WorkflowEngine<SyncParams>;
    // Seeded failures before the demo CRM's writes and reads (inside a transaction, a failure after
    // its work would roll the work back, so a commit whose answer is lost is the engine's restart).
    const flaky: CrmAdapter = {
      ...demoAdapter,
      execute: (write, done, ctx) => {
        if (random() < 0.08) throw new TypeError("network error: the demo CRM didn't answer");
        return demoAdapter.execute(write, done, ctx);
      },
      reconcile: (write, done, ctx) => {
        if (random() < 0.05) throw new TypeError("network error: the demo CRM didn't answer");
        return demoAdapter.reconcile(write, done, ctx);
      },
    };
    const io: SyncIO = parkedIO(
      postgresSyncIO({
        db: () => db,
        signer: async () => signer,
        now: () => engine.now(),
        newId: uuidv7,
        adapters: { demo: flaky },
      }),
      () => engine.park(),
    );
    engine = new WorkflowEngine<SyncParams>((params, step) => runSyncJob(params, step, io), {
      seed,
      start: START,
      faults: { restart: 0.03, timeout: 0.03 },
    });
    const instances = {
      status: async (params: SyncParams) => engine.status(instanceId(params)),
      start: async (jobs: readonly SyncParams[]) => {
        let started = 0;
        for (const job of jobs) if (engine.create(instanceId(job), job) === "created") started += 1;
        return { started, existing: jobs.length - started, failed: 0 };
      },
    };

    const rows = await db
      .select({
        id: crmEntities.id,
        workspaceId: crmEntities.workspaceId,
        externalId: crmEntities.externalId,
        name: crmEntities.name,
        kind: crmEntities.kind,
        properties: crmEntities.properties,
      })
      .from(crmEntities)
      .where(
        inArray(crmEntities.externalId, [
          "demo:co_001",
          "demo:co_002",
          "demo:ct_001",
          "demo:ct_002",
          "demo:deal_001",
          "demo:deal_002",
        ]),
      );
    const proposals: FixtureProposal[] = [];
    const jobsNow = () => db.select().from(syncJobs);
    let done = false;
    const { watches, active } = followUp(
      engine,
      random,
      async (workspaceIds) => {
        await engine.park();
        await sweepSync({
          io,
          candidates: (now, limit) => syncSweepCandidates(db, now, limit),
          instances,
        });
        const all = await jobsNow();
        done = all.length > 0 && all.every((job) => SETTLED.has(job.state));
        return settledWorkspaces(db, workspaceIds, engine.now());
      },
      () => done,
    );
    for (const [s, sessionId] of sessionIds.entries()) {
      const tenant = TENANTS[s % TENANTS.length] as (typeof TENANTS)[number];
      const mine = rows.filter((row) => row.workspaceId === tenant.workspaceId);
      const target = (externalId: string): LinkedTarget => {
        const row = mine.find((candidate) => candidate.externalId === externalId);
        if (!row) throw new Error(`no ${externalId}`);
        const seen = Object.fromEntries(
          Object.entries(row.properties).filter(
            ([, value]) => typeof value !== "object" || value === null,
          ),
        ) as Record<string, string | number | null>;
        return { entityId: row.id, kind: row.kind as LinkedTarget["kind"], name: row.name, seen };
      };
      const accounts = {
        company: target("demo:co_001"),
        contact: target("demo:ct_001"),
        deal: target(`demo:deal_00${1 + (s % 2)}`),
      };
      const startedAt = new Date(START.getTime() + Math.floor(s / 5) * 60_000);
      const sessionProposals = Array.from({ length: PER_SESSION }, (_, p) => {
        const n = s * PER_SESSION + p + 1;
        const kinds = [
          "note.linked",
          "task.linked",
          "meeting.linked",
          "note.new",
          "contact.new",
          "deal_update.linked",
        ] as const;
        const kind = kinds[Math.floor(random() * kinds.length)] ?? "note.linked";
        const made = scenarioProposal(kind, accounts, n, uuidv7);
        // The demo CRM's own stage names (HubSpot's defaults).
        const proposal =
          kind === "deal_update.linked"
            ? { ...made, fields: { ...made.fields, stage: "Contract sent" } }
            : made;
        return random() < 0.2 ? { ...proposal, decision: null } : proposal;
      });
      proposals.push(...sessionProposals);
      const drafts = debriefDrafts(
        { sessionId, userId: tenant.userId, startedAt, proposals: sessionProposals },
        uuidv7,
      );
      const sealAt = startedAt.getTime() + 190_000 - START.getTime();
      const start = async (jobs: readonly SyncParams[]) => {
        if (random() < 0.1) return;
        await instances.start(jobs);
        await instances.start(jobs);
      };
      engine.spawn(
        `seal ${s}`,
        async () => {
          await engine.park();
          const jobs = await withTenant(db, tenant, async (tx) => {
            await appendEvents(tx, sessionId, NO_EVENTS, drafts);
            await rebuildProjections(tx, sessionId);
            return insertSealSyncJobs(tx, tenant.workspaceId, sessionId);
          });
          await active(tenant.workspaceId);
          await start(jobs);
        },
        sealAt,
      );
      for (const proposal of sessionProposals) {
        let window = sealAt;
        if (proposal.decision === null) {
          const approveAt = sealAt + 10_000 + Math.floor(random() * 60_000);
          window = approveAt + 30_000;
          engine.spawn(
            `approve ${proposal.proposalId}`,
            async () => {
              await active(tenant.workspaceId);
              await engine.park();
              const now = engine.now();
              const outcome = await withTenant(db, tenant, (tx) =>
                writeSessionReviews(
                  tx,
                  sessionId,
                  {
                    reviews: [
                      approvalPayload({ ...proposal, decision: "approved" }, tenant.userId, now, {
                        surface: "inbox",
                      }),
                    ],
                    snoozes: [],
                  },
                  { signer, now, newId: uuidv7 },
                ),
              );
              if (outcome.ok) await start(outcome.jobs);
            },
            approveAt,
          );
        }
        if (random() < 0.15) {
          engine.spawn(
            `undo ${proposal.proposalId}`,
            async () => {
              await active(tenant.workspaceId);
              await engine.park();
              const now = engine.now();
              await withTenant(db, tenant, (tx) =>
                writeSessionReviews(
                  tx,
                  sessionId,
                  {
                    reviews: [
                      undoPayload(
                        proposal.proposalId,
                        proposal.reviewId,
                        uuidv7(),
                        tenant.userId,
                        now,
                      ),
                    ],
                    snoozes: [],
                  },
                  { signer, now, newId: uuidv7 },
                ),
              );
            },
            window + Math.floor((random() - 0.4) * 4_000),
          );
        }
        if (proposal.type === "deal_update" && "entityId" in proposal.target && random() < 0.2) {
          const entityId = proposal.target.entityId;
          engine.spawn(
            `move ${proposal.proposalId}`,
            async () => {
              await engine.park();
              await withTenant(db, tenant, (tx) =>
                moveDemoField(tx, { entityId, field: "amount", now: engine.now() }),
              );
            },
            sealAt - 5_000,
          );
        }
      }
    }
    await engine.runUntilIdle();

    const label = `seed ${seed} (Postgres)`;
    const jobs = (await jobsNow()).map((job) => ({
      ...job,
      errorKind: job.errorKind as SyncJob["errorKind"],
      state: job.state as SyncJob["state"],
    }));
    expect(jobs.length, `${label}: jobs made`).toBeGreaterThan(80);
    // Zero duplicate records: one activity per write marker (also a unique index), one demo record
    // per marker a create wrote.
    const activities = await db
      .select({ writeId: crmDemoActivities.writeId })
      .from(crmDemoActivities);
    expect(new Set(activities.map((row) => row.writeId)).size, `${label}: demo activities`).toBe(
      activities.length,
    );
    const added = await db
      .select({ id: crmEntities.id, properties: crmEntities.properties })
      .from(crmEntities);
    expect(
      doubled(added.map((row) => ({ id: row.id, properties: row.properties }))),
      `${label}: demo records`,
    ).toEqual([]);
    const logs = [];
    for (const [s, sessionId] of sessionIds.entries()) {
      const tenant = TENANTS[s % TENANTS.length] as (typeof TENANTS)[number];
      logs.push({ log: await withTenant(db, tenant, (tx) => readEvents(tx, sessionId)) });
    }
    checkSettled(seed, jobs, logs);
    expect(
      watches.map((watch) => watch.asleep),
      `${label}: watches asleep`,
    ).toEqual([true, true]);
    for (const tenant of TENANTS) {
      const chain = await withTenant(db, tenant, (tx) => exportAuditChain(tx));
      const verified = await verifyAuditExport(
        {
          format: "earshot.account-export",
          audit: { form: 1, keys: [signer.publicKey] },
          workspaces: [
            {
              id: tenant.workspaceId,
              tables: { audit_log: chain.entries, audit_checkpoints: chain.checkpoints },
            },
          ],
        },
        { allowDevelopmentKey: true },
      );
      expect(verified.problems, `${label}: ${tenant.workspaceId}'s audit export`).toEqual([]);
      expect(verified.ok, `${label}: ${tenant.workspaceId}'s audit export`).toBe(true);
    }
    const kept = engine
      .instanceIds()
      .map((id) => JSON.stringify([...engine.stepResults(id)]))
      .join("\n");
    for (const text of proposalText(proposals))
      expect(kept.includes(text), `${label}: "${text}" in a step result`).toBe(false);
    expect(
      engine.injected.restarts + engine.injected.timeouts,
      `${label}: engine faults`,
    ).toBeGreaterThan(5);
  }, 240_000);
});
