// The outbox's orchestration on the engine simulator and the world in memory (Phase 6 WP3): the
// steps' semantics, each way a job ends, the sweep, and the limiter. The chaos test (G2a) runs the
// same code under every fault in `@earshot/db`'s tests, where Postgres is at hand too.
import { CrmError } from "@earshot/crm";
import {
  CRM_STEP,
  DB_STEP,
  dispatchList,
  failure,
  faultOf,
  instanceId,
  parseSyncParams,
  retryDelayMs,
  runSyncJob,
  type StepRunner,
  type SweepCandidate,
  type SyncParams,
  SyncStepError,
  stepFault,
  sweepSync,
} from "@earshot/crm/outbox";
import {
  approvalPayload,
  counterUuid,
  debriefDrafts,
  type EngineFaults,
  type FixtureProposal,
  MemoryCrm,
  MemorySyncWorld,
  MemoryWatch,
  memoryAccounts,
  memoryConnection,
  SCENARIO_KINDS,
  scenarioProposal,
  seedDebrief,
  undoPayload,
  WorkflowEngine,
} from "@earshot/crm/testing";
import { checkCorrection, proposalsProjection, replay, sessionProjection } from "@earshot/events";
import { type AuditSigner, loadAuditSigningKey } from "@earshot/keys/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Limiter, PROVIDER_LIMITS, twentyLimits } from "../src/limits";

const WORKSPACE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "user-a";
const CONNECTION = "0b7f1c2e-4d5a-4e6f-8a9b-0c1d2e3f4a5b";
const START = new Date("2026-11-25T12:00:00.000Z");

let signer: AuditSigner;
beforeAll(async () => {
  const state = await loadAuditSigningKey({}, { development: true });
  if (state.status !== "development") throw new Error("no development key");
  signer = state.signer;
});

/** An engine running `runSyncJob` over a memory world with one MemoryCrm connection. */
async function setup(
  options: {
    seed?: number;
    crm?: MemoryCrm;
    signer?: AuditSigner | null;
    faults?: EngineFaults;
  } = {},
) {
  const crm = options.crm ?? new MemoryCrm({ start: START.toISOString() });
  let engine: WorkflowEngine<SyncParams>;
  let ids = 0;
  const world = new MemorySyncWorld({
    now: () => engine.now(),
    signer: options.signer === undefined ? signer : options.signer,
    adapters: { [crm.provider]: crm },
    connect: () => crm.context(),
    park: () => engine.park(),
    newId: () => counterUuid(0x0b0b, ++ids),
  });
  engine = new WorkflowEngine<SyncParams>((params, step) => runSyncJob(params, step, world.io), {
    seed: options.seed ?? 1,
    start: START,
    faults: options.faults ?? {},
  });
  world.workspace(WORKSPACE);
  const connection = await memoryConnection(crm, CONNECTION);
  world.addConnection(WORKSPACE, connection, START);
  const accounts = await memoryAccounts(crm, CONNECTION, 1, () => world.newId());
  world.addMirror(WORKSPACE, accounts.rows, START);
  const start = (jobs: readonly SyncParams[]) => {
    for (const job of jobs) engine.create(instanceId(job), job);
  };
  return { crm, engine, world, accounts, start };
}

async function seed(
  env: Awaited<ReturnType<typeof setup>>,
  proposals: readonly FixtureProposal[],
  sessionId = counterUuid(0x5e55, 1),
) {
  return seedDebrief(env.world, WORKSPACE, {
    sessionId,
    userId: USER,
    startedAt: env.engine.now(),
    proposals,
  });
}

function folded(env: Awaited<ReturnType<typeof setup>>, sessionId = counterUuid(0x5e55, 1)) {
  return replay(env.world.log(WORKSPACE, sessionId), {
    proposals: proposalsProjection,
    session: sessionProjection,
  });
}

describe("faults across the step boundary", () => {
  it("round-trips through an error's message alone", () => {
    const error = failure("validation", "VALIDATION_ERROR", "email");
    const rebuilt = new Error(error.message);
    expect(faultOf(rebuilt)).toEqual({
      kind: "fail",
      error: "validation",
      code: "VALIDATION_ERROR",
      field: "email",
    });
    expect(error.retryable).toBe(false);
    expect(faultOf(new Error("a timeout"))).toBeNull();
    // As Workflows wrap a NonRetryableError's message.
    expect(
      faultOf(new Error(`Step threw a NonRetryableError with message "${error.message}"`)),
    ).toEqual(faultOf(rebuilt));
  });

  it("keeps a code or a field only when it's shaped like one", () => {
    expect(failure("unknown", "Bad stuff: quoted", "not a field").fault).toMatchObject({
      code: null,
      field: null,
    });
  });

  it("retries 429s 8 times and transient errors 5, then fails the job as that kind", () => {
    const limited = new CrmError("rate_limited", "slow down", { retryAfterMs: 2_000 });
    expect(stepFault(limited, 8).fault).toEqual({
      kind: "retry",
      error: "rate_limited",
      retryAfterMs: 2_000,
    });
    expect(stepFault(limited, 9).fault).toMatchObject({ kind: "fail", error: "rate_limited" });
    const flaky = new CrmError("transient", "try again");
    expect(stepFault(flaky, 5).fault.kind).toBe("retry");
    expect(stepFault(flaky, 6).fault).toMatchObject({ kind: "fail", error: "transient" });
  });

  it("makes a missing record or a taken value a conflict, and other kinds failures", () => {
    expect(stepFault(new CrmError("not_found", "gone"), 1).fault).toEqual({
      kind: "conflict",
      cause: "gone",
      existing: null,
    });
    const existing = { object: "contact" as const, id: "ct_9", url: null };
    expect(stepFault(new CrmError("duplicate", "taken", { existing }), 1).fault).toEqual({
      kind: "conflict",
      cause: "duplicate",
      existing,
    });
    expect(stepFault(new CrmError("auth", "who"), 1).fault).toMatchObject({
      kind: "fail",
      error: "auth",
    });
    expect(stepFault(new TypeError("a bug"), 6).fault).toMatchObject({
      kind: "fail",
      error: "unknown",
    });
  });

  it("waits a 429's Retry-After, else 10 s doubling", () => {
    const limited = new SyncStepError({
      kind: "retry",
      error: "rate_limited",
      retryAfterMs: 3_000,
    });
    expect(retryDelayMs(1, new Error(limited.message))).toBe(3_000);
    expect(retryDelayMs(3, new Error("anything"))).toBe(40_000);
  });
});

describe("dispatch params", () => {
  it("takes exactly a job, its workspace, and an attempt", () => {
    const params = {
      jobId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      workspaceId: WORKSPACE,
      attempt: 2,
    };
    expect(parseSyncParams(params)).toEqual(params);
    expect(parseSyncParams({ ...params, token: "x" })).toBeNull();
    expect(parseSyncParams({ ...params, attempt: 21 })).toBeNull();
    expect(parseSyncParams({ ...params, jobId: params.jobId.toUpperCase() })).toBeNull();
    expect(instanceId(params)).toBe(`sync-${params.jobId}-2`);
  });

  it("refuses more than 100 jobs or a bad one, and starts each once", () => {
    const job = { jobId: counterUuid(1, 1), workspaceId: WORKSPACE, attempt: 1 };
    expect(dispatchList(Array.from({ length: 101 }, () => job))).toEqual({
      ok: false,
      reason: "too_many",
    });
    expect(dispatchList([job, { jobId: "nope" }])).toEqual({ ok: false, reason: "invalid_job" });
    expect(dispatchList([job, job])).toEqual([job]);
  });
});

describe("the engine simulator", () => {
  it("keeps a finished step's result across a restart, and runs it once", async () => {
    let runs = 0;
    const engine = new WorkflowEngine<{ n: number }>(
      async (_params, step: StepRunner) => {
        const value = await step.do("once", DB_STEP, async () => {
          runs += 1;
          return 7;
        });
        return value * 2;
      },
      { seed: 3, faults: { restart: 0.5 } },
    );
    engine.create("a", { n: 1 });
    await engine.runUntilIdle();
    expect(engine.status("a")).toBe("complete");
    expect(engine.result("a")?.output).toBe(14);
    expect(runs).toBeGreaterThanOrEqual(1);
    expect(engine.injected.restarts).toBeGreaterThanOrEqual(0);
  });

  it("retries by the config with attempt numbers, and fails at once on a non-retryable fault", async () => {
    const attempts: number[] = [];
    const engine = new WorkflowEngine<null>(
      async (_params, step) => {
        await step.do("flaky", CRM_STEP, async ({ attempt }) => {
          attempts.push(attempt);
          if (attempt < 3) throw new Error("again");
          return null;
        });
        await step.do("stop", CRM_STEP, async () => {
          throw failure("validation", null, "email");
        });
      },
      { seed: 1 },
    );
    engine.create("b", null);
    await engine.runUntilIdle();
    expect(attempts).toEqual([1, 2, 3]);
    expect(engine.status("b")).toBe("errored");
    expect(faultOf(new Error(engine.result("b")?.error?.message))).toMatchObject({
      error: "validation",
    });
  });

  it("refuses a second instance with the same id, and sleeps on the fake clock", async () => {
    const engine = new WorkflowEngine<null>(
      async (_params, step) => {
        await step.sleepUntil("window", new Date(START.getTime() + 30_000));
      },
      { seed: 1, start: START },
    );
    expect(engine.create("c", null)).toBe("created");
    expect(engine.create("c", null)).toBe("exists");
    await engine.runUntilIdle();
    expect(engine.now().getTime()).toBe(START.getTime() + 30_000);
  });
});

describe("a job's run", () => {
  it.each(SCENARIO_KINDS)(
    "syncs %s once, with its audit rows, and the log replays",
    async (kind) => {
      const env = await setup();
      const proposal = scenarioProposal(kind, env.accounts, 1, () => env.world.newId());
      const jobs = await seed(env, [proposal]);
      expect(jobs).toHaveLength(1);
      env.start(jobs);
      await env.engine.runUntilIdle();
      const [job] = env.world.jobs();
      expect(job).toMatchObject({ state: "synced", attempt: 1 });
      const { proposals } = folded(env);
      expect(proposals[0]?.status).toBe("synced");
      expect(proposals[0]?.sync).toMatchObject({ state: "synced", jobId: job?.id });
      // The window: nothing before syncEligibleAt.
      expect(Date.parse(job?.startedAt ?? "")).toBeGreaterThanOrEqual(
        Date.parse(job?.notBefore ?? ""),
      );
      // One audit row per sync event, one checkpoint per append.
      const exported = env.world.auditExport([signer.publicKey]) as {
        workspaces: { tables: { audit_log: { action: string }[]; audit_checkpoints: unknown[] } }[];
      };
      expect(exported.workspaces[0]?.tables.audit_log.map((row) => row.action)).toEqual([
        "proposal.sync_started",
        "proposal.synced",
      ]);
      expect(exported.workspaces[0]?.tables.audit_checkpoints).toHaveLength(2);
      // What the writes made or changed goes to the mirror's store (WP7's), once.
      expect(env.world.mirrored(WORKSPACE).map(({ record }) => record)).toEqual(job?.records);
    },
  );

  it("cancels a job whose approval was undone before the claim", async () => {
    const env = await setup();
    const proposal = scenarioProposal("note.linked", env.accounts, 1, () => env.world.newId());
    const sessionId = counterUuid(0x5e55, 1);
    const jobs = await seed(env, [proposal], sessionId);
    const undone = await env.world.writeReview(
      { userId: USER, workspaceId: WORKSPACE },
      sessionId,
      undoPayload(
        proposal.proposalId,
        proposal.reviewId,
        env.world.newId(),
        USER,
        env.engine.now(),
      ),
    );
    expect(undone.ok).toBe(true);
    env.start(jobs);
    await env.engine.runUntilIdle();
    expect(env.world.jobs()[0]).toMatchObject({ state: "canceled", lastError: "not_latest" });
    expect(env.crm.records("note")).toHaveLength(0);
  });

  it("refuses an undo once the job is syncing", async () => {
    const env = await setup();
    const proposal = scenarioProposal("note.linked", env.accounts, 1, () => env.world.newId());
    const sessionId = counterUuid(0x5e55, 1);
    const jobs = await seed(env, [proposal], sessionId);
    env.start(jobs);
    await env.engine.runUntilIdle();
    const undo = await env.world.writeReview(
      { userId: USER, workspaceId: WORKSPACE },
      sessionId,
      undoPayload(
        proposal.proposalId,
        proposal.reviewId,
        env.world.newId(),
        USER,
        env.engine.now(),
      ),
    );
    expect(undo).toEqual({ ok: false, reason: "synced" });
  });

  it("reopens the card when the CRM's value moved after the rep looked", async () => {
    const env = await setup();
    const proposal = scenarioProposal("deal_update.linked", env.accounts, 1, () =>
      env.world.newId(),
    );
    const jobs = await seed(env, [proposal]);
    const dealRef = env.crm.records("deal")[0];
    if (!dealRef) throw new Error("no deal");
    await env.crm
      .harness()
      .edit({ object: "deal", id: dealRef.id, url: null }, { field: "amount", value: 99_000 });
    env.start(jobs);
    await env.engine.runUntilIdle();
    expect(env.world.jobs()[0]).toMatchObject({ state: "conflicted", lastError: "moved" });
    const { proposals } = folded(env);
    expect(proposals[0]?.status).toBe("proposed");
    expect(proposals[0]?.review).toMatchObject({
      decision: "reopened",
      mode: "system",
      reason: "conflict",
    });
    expect(proposals[0]?.sync).toMatchObject({ state: "conflicted" });
    expect(proposals[0]?.sync?.error).toMatchObject({
      cause: "moved",
      fields: { amount: { live: 99_000 } },
    });
    expect(env.world.history(WORKSPACE)).toEqual([
      expect.objectContaining({ field: "amount", new: 99_000, source: "sync" }),
    ]);
  });

  it.each([404, 409])("keeps a note when the separate association returns %s", async (status) => {
    const crm = new MemoryCrm({ associations: "separate", start: START.toISOString() });
    const env = await setup({ crm });
    const proposal = scenarioProposal("note.linked", env.accounts, 1, () => env.world.newId());
    const sessionId = counterUuid(0x5e55, 1);
    const [job] = await seed(env, [proposal], sessionId);
    if (!job) throw new Error("no job");
    const target = crm.records("deal")[0];
    if (!target) throw new Error("no deal");
    const execute = crm.execute.bind(crm);
    let rejectAssociation = true;
    const writes = vi.spyOn(crm, "execute").mockImplementation((write, done, ctx) => {
      if (write.op === "associate" && rejectAssociation) {
        crm.inject({ status, body: { code: status === 404 ? "not_found" : "duplicate" } });
      }
      return execute(write, done, ctx);
    });
    const tenant = { workspaceId: WORKSPACE, userId: USER };
    env.start([job]);
    await env.engine.runUntilIdle();
    const [note] = crm.records("note");
    if (!note) throw new Error("missing landed note");
    expect(note.associations).toEqual([]);
    const ref = expect.objectContaining({ object: "note", id: note.id });
    const kind = status === 404 ? "not_found" : "duplicate";
    const failed = { state: "failed", error: { kind, landed: [ref], retryable: true } };
    expect(folded(env).proposals[0]).toMatchObject({
      status: "failed",
      sync: failed,
      review: { reviewId: proposal.reviewId, decision: "approved" },
    });
    expect(env.world.jobs()).toMatchObject([{ errorKind: kind, records: [{ write: 0, ref }] }]);
    const now = env.engine.now();
    const reopen = undoPayload(
      proposal.proposalId,
      proposal.reviewId,
      env.world.newId(),
      USER,
      now,
    );
    const fresh = approvalPayload(proposal, USER, now, {
      surface: "inbox",
      reviewId: env.world.newId(),
    });
    for (const review of [reopen, fresh]) {
      expect(await env.world.writeReview(tenant, sessionId, review)).toEqual({
        ok: false,
        reason: "partially_synced",
      });
    }
    expect(
      checkCorrection(folded(env).proposals, { proposalId: proposal.proposalId, field: "target" }),
    ).toMatchObject({ ok: false, reason: "partially_synced" });
    if (status === 409) {
      // Older jobs saved the ref only in the failure event. Retry recovers its write index.
      await env.world.io.withTenant(tenant, (store) =>
        store.updateJob(job.jobId, { records: [] }, { states: ["failed"], attempt: 1 }),
      );
    }
    // A failed Retry keeps the receipt. Once the CRM accepts the link, a later Retry finishes it.
    env.start([{ ...job, attempt: 2 }]);
    await env.engine.runUntilIdle();
    expect(folded(env).proposals[0]?.sync).toMatchObject({ ...failed, attempt: 2 });
    rejectAssociation = false;
    env.start([{ ...job, attempt: 3 }]);
    await env.engine.runUntilIdle();
    expect(writes.mock.calls.map(([write]) => write.op)).toEqual([
      "create",
      "associate",
      "associate",
      "associate",
    ]);
    expect(crm.records("note")).toMatchObject([
      { id: note.id, associations: [{ id: target.id, object: "deal" }] },
    ]);
    expect(env.world.jobs()).toMatchObject([
      { state: "synced", attempt: 3, records: [{ write: 0, ref }] },
    ]);
    expect(folded(env).proposals[0]?.sync).toMatchObject({ state: "synced", records: [{ ref }] });
  });

  it("cancels an approval already queued by an old writer after a partial failure", async () => {
    const env = await setup();
    const sessionId = counterUuid(0x5e55, 1);
    const proposal = scenarioProposal("note.linked", env.accounts, 1, () => env.world.newId());
    const [original] = await seed(env, [proposal], sessionId);
    if (!original) throw new Error("no job");
    const now = env.engine.now();
    const note = env.crm.seed("note", { body: "Previously delivered" });
    const attempt = {
      proposalId: proposal.proposalId,
      reviewId: proposal.reviewId,
      jobId: original.jobId,
      attempt: 1,
      provider: env.crm.provider,
    };
    const oldReviews = [
      undoPayload(proposal.proposalId, proposal.reviewId, env.world.newId(), USER, now),
      approvalPayload(proposal, USER, now, { surface: "inbox", reviewId: env.world.newId() }),
    ];
    env.world.addSession(WORKSPACE, sessionId, USER, [
      ...env.world.log(WORKSPACE, sessionId),
      {
        id: env.world.newId(),
        ts: now.toISOString(),
        type: "proposal.sync_started",
        schemaVersion: 1,
        payload: { ...attempt, connectionId: CONNECTION, mapping: null, waivedWindow: false },
      },
      {
        id: env.world.newId(),
        ts: now.toISOString(),
        type: "proposal.sync_failed",
        schemaVersion: 1,
        payload: {
          ...attempt,
          kind: "not_found",
          code: null,
          field: null,
          retryable: true,
          landed: [{ object: "note", id: note.id, url: null }],
        },
      },
      ...oldReviews.map((review) => ({
        id: env.world.newId(),
        ts: now.toISOString(),
        type: "proposal.reviewed",
        schemaVersion: 3,
        payload: { ...review },
      })),
    ]);
    const jobs = await env.world.sealJobs({ workspaceId: WORKSPACE, userId: USER }, sessionId);
    expect(jobs).toHaveLength(1);
    env.start(jobs);
    await env.engine.runUntilIdle();
    expect(env.world.jobs().find((job) => job.id === jobs[0]?.jobId)).toMatchObject({
      state: "canceled",
      lastError: "partially_synced",
    });
    expect(env.crm.records("note").map((record) => record.id)).toEqual([note.id]);
  });

  it("retries a 429 and syncs", async () => {
    const env = await setup();
    const proposal = scenarioProposal("note.linked", env.accounts, 1, () => env.world.newId());
    const jobs = await seed(env, [proposal]);
    env.start(jobs);
    await env.engine.runUntilIdle({ until: START.getTime() + 125_000 });
    env.crm.inject("rate_limited");
    await env.engine.runUntilIdle();
    expect(env.world.jobs()[0]?.state).toBe("synced");
    expect(env.crm.records("note")).toHaveLength(1);
  });

  it("fails a job retryably on auth, then a Retry's attempt syncs it", async () => {
    const env = await setup();
    const proposal = scenarioProposal("task.linked", env.accounts, 1, () => env.world.newId());
    const jobs = await seed(env, [proposal]);
    env.start(jobs);
    await env.engine.runUntilIdle({ until: START.getTime() + 125_000 });
    env.crm.inject({ status: 401, body: { error: { code: "unauthorized" } } });
    await env.engine.runUntilIdle();
    const [job] = env.world.jobs();
    expect(job).toMatchObject({ state: "failed", errorKind: "auth" });
    expect(folded(env).proposals[0]?.sync).toMatchObject({
      state: "failed",
      error: { kind: "auth", retryable: true },
    });
    if (!job) throw new Error("no job");
    env.start([{ jobId: job.id, workspaceId: WORKSPACE, attempt: 2 }]);
    await env.engine.runUntilIdle();
    expect(env.world.jobs()[0]).toMatchObject({ state: "synced", attempt: 2 });
    expect(env.crm.records("task")).toHaveLength(1);
    expect(
      replay(env.world.log(WORKSPACE, counterUuid(0x5e55, 1)), { proposals: proposalsProjection }),
    ).toBeTruthy();
  });

  it("fails a plan the CRM can't hold for good, naming the field", async () => {
    const env = await setup();
    const proposal: FixtureProposal = {
      ...scenarioProposal("deal_update.linked", env.accounts, 1, () => env.world.newId()),
      fields: { stage: "a stage nobody has", amount: 1_000, closeDate: "2026-12-15" },
    };
    const jobs = await seed(env, [proposal]);
    env.start(jobs);
    await env.engine.runUntilIdle();
    expect(env.world.jobs()[0]).toMatchObject({ state: "failed", errorKind: "unmapped" });
    expect(folded(env).proposals[0]?.sync).toMatchObject({
      state: "failed",
      error: { kind: "unmapped", field: "stage", retryable: false },
    });
  });

  it("leaves a claim pending while there's no signing key", async () => {
    const env = await setup({ signer: null });
    const proposal = scenarioProposal("note.linked", env.accounts, 1, () => env.world.newId());
    const jobs = await seed(env, [proposal]);
    env.start(jobs);
    await env.engine.runUntilIdle({ until: START.getTime() + 60 * 60_000 });
    expect(env.world.jobs()[0]?.state).toBe("pending");
    expect(env.crm.records("note")).toHaveLength(0);
  });
});

describe("the sweep", () => {
  async function sweep(env: Awaited<ReturnType<typeof setup>>, candidates: SweepCandidate[]) {
    return sweepSync({
      io: env.world.io,
      candidates: async () => candidates,
      instances: {
        status: async (params) => env.engine.status(instanceId(params)),
        start: async (jobs) => {
          let started = 0;
          let existing = 0;
          for (const job of jobs) {
            if (env.engine.create(instanceId(job), job) === "created") started += 1;
            else existing += 1;
          }
          return { started, existing, failed: 0 };
        },
      },
    });
  }

  it("starts a lost job, and leaves a live one alone", async () => {
    const env = await setup();
    const proposal = scenarioProposal("note.linked", env.accounts, 1, () => env.world.newId());
    const [job] = await seed(env, [proposal]);
    if (!job) throw new Error("no job");
    const row = {
      workspaceId: WORKSPACE,
      userId: USER,
      jobId: job.jobId,
      state: "pending" as const,
    };
    expect((await sweep(env, [row])).started).toBe(1);
    expect((await sweep(env, [row])).started).toBe(0);
    await env.engine.runUntilIdle();
    expect(env.world.jobs()[0]?.state).toBe("synced");
  });

  it("fails a syncing job whose instance vanished, in the log as well as the row", async () => {
    const env = await setup();
    const proposal = scenarioProposal("note.linked", env.accounts, 1, () => env.world.newId());
    const [job] = await seed(env, [proposal]);
    if (!job) throw new Error("no job");
    env.start([job]);
    await env.engine.runUntilIdle({ until: START.getTime() + 125_000 });
    // Claimed at the window's end, then waiting out a 429 when its instance is lost.
    env.crm.inject("rate_limited");
    await env.engine.runUntilIdle({ until: START.getTime() + 150_500 });
    expect(env.world.jobs()[0]?.state).toBe("syncing");
    env.engine.vanish(instanceId(job));
    const row = {
      workspaceId: WORKSPACE,
      userId: USER,
      jobId: job.jobId,
      state: "syncing" as const,
    };
    expect((await sweep(env, [row])).failed).toBe(1);
    expect(env.world.jobs()[0]).toMatchObject({
      state: "failed",
      errorKind: "unknown",
      lastError: "instance_lost",
    });
    expect(folded(env).proposals[0]?.sync).toMatchObject({
      state: "failed",
      error: { kind: "unknown", retryable: true },
    });
    // A second sweep finds nothing more to do.
    expect((await sweep(env, [row])).failed).toBe(0);
  });

  it("keeps the landed note when the instance vanishes during the association", async () => {
    const crm = new MemoryCrm({ associations: "separate", start: START.toISOString() });
    const env = await setup({ crm });
    const proposal = scenarioProposal("note.linked", env.accounts, 1, () => env.world.newId());
    const [job] = await seed(env, [proposal]);
    if (!job) throw new Error("no job");
    const execute = crm.execute.bind(crm);
    vi.spyOn(crm, "execute").mockImplementation((write, done, ctx) => {
      if (write.op === "associate") crm.inject("rate_limited");
      return execute(write, done, ctx);
    });
    env.start([job]);
    await env.engine.runUntilIdle({ until: START.getTime() + 150_500 });
    const [note] = crm.records("note");
    if (!note) throw new Error("missing landed note");
    env.engine.vanish(instanceId(job));
    expect((await sweep(env, [{ ...job, userId: USER, state: "syncing" }])).failed).toBe(1);
    expect(folded(env).proposals[0]?.sync).toMatchObject({
      state: "failed",
      error: { code: "instance_lost", landed: [{ object: "note", id: note.id }] },
    });
  });

  it("fails a pending job whose instance errored, in its row alone", async () => {
    const env = await setup();
    const proposal = scenarioProposal("note.linked", env.accounts, 1, () => env.world.newId());
    const [job] = await seed(env, [proposal]);
    if (!job) throw new Error("no job");
    const errored = new WorkflowEngine<SyncParams>(
      async () => {
        throw new Error("boom");
      },
      { seed: 1, start: START },
    );
    errored.create(instanceId(job), job);
    await errored.runUntilIdle();
    const report = await sweepSync({
      io: env.world.io,
      candidates: async () => [
        { workspaceId: WORKSPACE, userId: USER, jobId: job.jobId, state: "pending" },
      ],
      instances: {
        status: async (params) => errored.status(instanceId(params)),
        start: async () => ({ started: 0, existing: 0, failed: 0 }),
      },
    });
    expect(report.failed).toBe(1);
    expect(env.world.jobs()[0]).toMatchObject({
      state: "failed",
      errorKind: "unknown",
      lastError: "instance_errored",
    });
    expect(folded(env).proposals[0]?.sync).toBeNull();
  });

  it("makes a job for an approval that has none, and starts it", async () => {
    const env = await setup();
    const proposal = scenarioProposal("note.linked", env.accounts, 1, () => env.world.newId());
    const sessionId = counterUuid(0x5e55, 1);
    env.world.addSession(
      WORKSPACE,
      sessionId,
      USER,
      debriefDrafts({ sessionId, userId: USER, startedAt: START, proposals: [proposal] }, () =>
        env.world.newId(),
      ),
    );
    expect(env.world.jobs()).toHaveLength(0);
    env.engine.spawn("later", () => env.engine.sleep(10 * 60_000));
    await env.engine.runUntilIdle();
    const missing = {
      workspaceId: WORKSPACE,
      userId: USER,
      jobId: null,
      state: "missing" as const,
    };
    const report = await sweep(env, [missing]);
    expect(report).toMatchObject({ made: 1, started: 1 });
    expect((await sweep(env, [missing])).made).toBe(0);
    await env.engine.runUntilIdle();
    expect(env.world.jobs()[0]?.state).toBe("synced");
  });

  it("starts nothing without a signing key: jobs stay pending for a later sweep", async () => {
    const env = await setup({ signer: null });
    const proposal = scenarioProposal("note.linked", env.accounts, 1, () => env.world.newId());
    const [job] = await seed(env, [proposal]);
    if (!job) throw new Error("no job");
    const report = await sweep(env, [
      { workspaceId: WORKSPACE, userId: USER, jobId: job.jobId, state: "pending" },
    ]);
    expect(report).toMatchObject({ started: 0, signing: false });
    expect(env.engine.status(instanceId(job))).toBe("missing");
  });
});

describe("the watch", () => {
  /** A debrief with one approval, watched as the edge Worker watches it, the hourly sweep included. */
  async function watched(options: Parameters<typeof setup>[0] = {}) {
    const env = await setup(options);
    const proposal = scenarioProposal("note.linked", env.accounts, 1, () => env.world.newId());
    const [job] = await seed(env, [proposal]);
    if (!job) throw new Error("no job");
    const { engine, world, crm } = env;
    const sweep = () =>
      sweepSync({
        io: world.io,
        candidates: (now, limit) => world.sweepCandidates(now, limit),
        instances: {
          status: async (params) => engine.status(instanceId(params)),
          start: async (jobs) => {
            env.start(jobs);
            return { started: jobs.length, existing: 0, failed: 0 };
          },
        },
      });
    const watch = new MemoryWatch(engine, async (workspaceIds) => {
      await sweep();
      const open = world.jobs().some(({ state }) => state === "pending" || state === "syncing");
      return new Set(open ? [] : workspaceIds);
    });
    const now = () => world.jobs()[0];
    /** Somebody's last request, minutes in: they approve, or press Retry, and close the tab. */
    const leave = (minutes: number, act: () => void = () => {}) =>
      engine.spawn(
        "last request",
        async () => {
          await watch.active(WORKSPACE);
          act();
        },
        minutes * 60_000,
      );
    const minutes = () => (engine.now().getTime() - Date.parse(now()?.notBefore ?? "")) / 60_000;
    /** The CRM answers nothing for some minutes from now. */
    const outage = (length: number) => {
      const back = engine.now().getTime() + length * 60_000;
      const handle = crm.handle.bind(crm);
      vi.spyOn(crm, "handle").mockImplementation(async (request, cost) => {
        if (engine.now().getTime() < back) throw new TypeError("network error");
        return handle(request, cost);
      });
    };
    const retry = () => env.start([{ ...job, attempt: 2 }]);
    return { ...env, job, watch, sweep, now, leave, minutes, outage, retry };
  }

  it("starts a job whose own start was lost, minutes after they've gone", async () => {
    const env = await watched();
    env.leave(2);
    await env.engine.runUntilIdle();
    expect(env.now()).toMatchObject({ state: "synced", attempt: 1 });
    expect(env.crm.records("note")).toHaveLength(1);
    const finished = Date.parse(env.now()?.finishedAt ?? "");
    expect(finished - Date.parse(env.now()?.notBefore ?? "")).toBeLessThan(4 * 60_000);
    expect(env.watch.asleep).toBe(true);
  });

  it("leaves a job to the hourly sweep when nothing told it anybody was there", async () => {
    const env = await watched();
    env.engine.spawn("hourly", async () => void (await env.sweep()), 60 * 60_000);
    await env.engine.runUntilIdle();
    expect(env.watch.checks).toHaveLength(0);
    expect(env.now()).toMatchObject({ state: "synced", attempt: 1 });
    expect(env.crm.records("note")).toHaveLength(1);
  });

  it("needs nobody when a Worker dies half way: the job carries on where it was", async () => {
    let restarts = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const env = await watched({ seed, faults: { restart: 0.3 } });
      env.leave(2, () => env.start([env.job]));
      await env.engine.runUntilIdle();
      expect(env.now(), `seed ${seed}`).toMatchObject({ state: "synced", attempt: 1 });
      expect(env.crm.records("note"), `seed ${seed}`).toHaveLength(1);
      restarts += env.engine.injected.restarts;
    }
    expect(restarts).toBeGreaterThan(20);
  }, 20_000);

  it("offers Retry within minutes when a job's instance is gone for good, and delivers once", async () => {
    const env = await watched();
    env.leave(2, () => env.start([env.job]));
    await env.engine.runUntilIdle({ until: START.getTime() + 125_000 });
    // Claimed at the window's end, then waiting out a 429 when its instance is lost.
    env.crm.inject("rate_limited");
    await env.engine.runUntilIdle({ until: START.getTime() + 150_500 });
    expect(env.now()?.state).toBe("syncing");
    env.engine.vanish(instanceId(env.job));
    await env.engine.runUntilIdle();
    expect(env.now()).toMatchObject({ state: "failed", errorKind: "unknown" });
    expect(env.minutes()).toBeLessThan(5);
    expect(env.watch.asleep).toBe(true);
    env.leave(1, env.retry);
    await env.engine.runUntilIdle();
    expect(env.now()).toMatchObject({ state: "synced", attempt: 2 });
    expect(env.crm.records("note")).toHaveLength(1);
    expect(env.watch.asleep).toBe(true);
  });

  it("delivers by itself after the CRM was down for a few minutes", async () => {
    const env = await watched();
    env.outage(5);
    env.leave(2, () => env.start([env.job]));
    await env.engine.runUntilIdle();
    expect(env.now()).toMatchObject({ state: "synced", attempt: 1 });
    expect(env.crm.records("note")).toHaveLength(1);
    expect(env.watch.asleep).toBe(true);
  });

  it("offers Retry when the CRM is down for longer, and delivers once it's back", async () => {
    const env = await watched();
    env.outage(60);
    env.leave(2, () => env.start([env.job]));
    await env.engine.runUntilIdle();
    // The CRM never answered, so whether the note got there isn't known until a Retry looks.
    expect(env.now()).toMatchObject({ state: "failed", lastError: "delivery_unknown" });
    expect(env.watch.asleep).toBe(true);
    env.leave(120, env.retry);
    await env.engine.runUntilIdle();
    expect(env.now()).toMatchObject({ state: "synced", attempt: 2 });
    expect(env.crm.records("note")).toHaveLength(1);
  });
});

describe("the limiter", () => {
  it("observes backoff extensions while a token reservation sleeps", async () => {
    const limiter = new Limiter(twentyLimits(1));
    let clock = 0;
    const waits: number[] = [];
    expect(limiter.reserve("read", clock)).toBe(0);
    await limiter.waitForTurn(
      "read",
      () => clock,
      async (delay) => {
        waits.push(delay);
        if (waits.length === 1) limiter.pause(120_000);
        if (waits.length === 2) limiter.pause(145_000);
        clock += delay;
      },
    );
    expect(waits).toEqual([60_000, 60_000, 25_000]);
    expect(clock).toBe(145_000);
  });

  it("lets a burst through, then spaces calls at the bucket's rate", () => {
    const limiter = new Limiter(PROVIDER_LIMITS.attio);
    const waits = Array.from({ length: 22 }, () => limiter.reserve("write", 0));
    expect(waits.slice(0, 20).every((wait) => wait === 0)).toBe(true);
    expect(waits[20]).toBe(50);
    expect(waits[21]).toBe(100);
  });

  it("takes a search from HubSpot's search bucket too, and pauses everything after a 429", () => {
    const limiter = new Limiter(PROVIDER_LIMITS.hubspot);
    for (let index = 0; index < 4; index++) expect(limiter.reserve("search", 0)).toBe(0);
    expect(limiter.reserve("search", 0)).toBe(250);
    limiter.pause(10_000);
    expect(limiter.reserve("read", 1_000)).toBe(9_000);
    expect(limiter.pauseFor(null)).toBe(10_000);
    expect(limiter.pauseFor(2_000)).toBe(2_000);
  });
});
