// SyncWorkflow in workerd (Phase 6 WP3, G2a's second half): the real Workflow class, run by the
// Workflows engine, inspected with @cloudflare/vitest-plugin's introspection, over the outbox's
// world in memory, with every CRM call going through the real ConnectionDO to MemoryCrm.

import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { instanceId, type SyncParams } from "@earshot/crm/outbox";
import {
  counterUuid,
  type FixtureProposal,
  MemoryCrm,
  MemorySyncWorld,
  memoryAccounts,
  memoryConnection,
  scenarioProposal,
  seedDebrief,
  undoPayload,
} from "@earshot/crm/testing";
import { proposalsProjection, replay } from "@earshot/events";
import { type AuditSigner, loadAuditSigningKey } from "@earshot/keys/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { connectionContext } from "../../src/sync/io";
import { testSync } from "./worker";

const WORKSPACE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "user-a";

let signer: AuditSigner;
beforeAll(async () => {
  const state = await loadAuditSigningKey({}, { development: true });
  if (state.status !== "development") throw new Error("no development key");
  signer = state.signer;
});

/** Every introspector a test made, disposed after it (removing its mocks). */
const introspectors: { dispose(): Promise<void> }[] = [];

afterEach(async () => {
  await Promise.all(introspectors.splice(0).map((introspector) => introspector.dispose()));
  testSync.world = null;
  testSync.crm = null;
  testSync.credential = null;
  vi.restoreAllMocks();
});

/** A canary credential, built at runtime from parts so no literal in the repo looks like one. */
function canary(tag: number): string {
  return ["canary", "tok", tag.toString(36), crypto.randomUUID().replaceAll("-", "")].join("_");
}

let worlds = 0;

/**
 * A world for one test: MemoryCrm behind the real ConnectionDO (a connection of its own, so no two
 * tests share one's limiter or health), and the outbox's world in memory as the Workflow's.
 */
async function setup() {
  worlds += 1;
  const credential = canary(worlds);
  const crm = new MemoryCrm({ token: credential, start: new Date().toISOString() });
  const connectionId = counterUuid(0xc0ec, worlds);
  let ids = 0;
  const world = new MemorySyncWorld({
    now: () => new Date(),
    signer,
    adapters: { [crm.provider]: crm },
    connect: (connection) => connectionContext(env, connection),
    newId: () => counterUuid(0x1000 + worlds, ++ids),
  });
  world.workspace(WORKSPACE);
  world.addConnection(WORKSPACE, await memoryConnection(crm, connectionId), new Date(0));
  const accounts = await memoryAccounts(crm, connectionId, worlds, () => world.newId());
  world.addMirror(WORKSPACE, accounts.rows, new Date(0));
  testSync.world = world.io;
  testSync.crm = crm;
  testSync.credential = credential;
  const sessionId = counterUuid(0x5e55, worlds);
  return {
    crm,
    world,
    accounts,
    credential,
    sessionId,
    proposal: (kind: Parameters<typeof scenarioProposal>[0]) =>
      scenarioProposal(kind, accounts, worlds, () => world.newId()),
    /** A sealed debrief whose windows ended a while ago, unless `startedAt` says otherwise. */
    seed: (proposals: readonly FixtureProposal[], startedAt = new Date(Date.now() - 10 * 60_000)) =>
      seedDebrief(world, WORKSPACE, { sessionId, userId: USER, startedAt, proposals }),
    folded: () =>
      replay(world.log(WORKSPACE, sessionId), { proposals: proposalsProjection }).proposals,
  };
}

async function run(
  job: SyncParams,
  modify?: Parameters<Awaited<ReturnType<typeof introspectWorkflowInstance>>["modify"]>[0],
) {
  const instance = await introspectWorkflowInstance(env.SYNC, instanceId(job));
  introspectors.push(instance);
  if (modify) await instance.modify(modify);
  await env.SYNC.create({ id: instanceId(job), params: job });
  return instance;
}

describe("SyncWorkflow", () => {
  it("syncs an approval through ConnectionDO, once, and records it", async () => {
    const t = await setup();
    const [job] = await t.seed([t.proposal("note.linked")]);
    if (!job) throw new Error("no job");
    const instance = await run(job);
    await instance.waitForStatus("complete");
    expect(await instance.getOutput()).toEqual({ outcome: "synced", reason: null });
    expect(t.world.jobs()[0]).toMatchObject({ state: "synced", attempt: 1 });
    expect(t.crm.records("note")).toHaveLength(1);
    expect(t.folded()[0]).toMatchObject({ status: "synced", sync: { state: "synced" } });
    // Step results are ids only (decision 15).
    expect(await instance.waitForStepResult({ name: "write 0" })).toEqual({
      index: 0,
      op: "created",
      ref: expect.objectContaining({ object: "note" }),
    });
  });

  it("waits out the window, which disableSleeps skips", async () => {
    const t = await setup();
    const [job] = await t.seed([t.proposal("task.linked")], new Date());
    if (!job) throw new Error("no job");
    const instance = await run(job, async (m) => {
      await m.disableSleeps();
    });
    await instance.waitForStatus("complete");
    expect(t.world.jobs()[0]?.state).toBe("synced");
    expect(Date.parse(t.world.jobs()[0]?.notBefore ?? "")).toBeGreaterThan(Date.now());
  });

  it("cancels a job whose approval was undone before the claim", async () => {
    const t = await setup();
    const proposal = t.proposal("note.linked");
    const [job] = await t.seed([proposal]);
    if (!job) throw new Error("no job");
    const undo = await t.world.writeReview(
      { userId: USER, workspaceId: WORKSPACE },
      t.sessionId,
      undoPayload(proposal.proposalId, proposal.reviewId, t.world.newId(), USER, new Date()),
    );
    expect(undo.ok).toBe(true);
    const instance = await run(job);
    await instance.waitForStatus("complete");
    expect(await instance.getOutput()).toEqual({ outcome: "canceled", reason: "not_latest" });
    expect(t.world.jobs()[0]).toMatchObject({ state: "canceled", lastError: "not_latest" });
    expect(t.crm.records("note")).toHaveLength(0);
  });

  it("refuses a reopen once the claim is in the log", async () => {
    const t = await setup();
    const proposal = t.proposal("note.linked");
    const [job] = await t.seed([proposal]);
    if (!job) throw new Error("no job");
    // The write meets a 429, so the job sits in its retry, claimed.
    t.crm.inject({
      status: 429,
      headers: { "retry-after": "1" },
      body: { error: { code: "rate_limited" } },
    });
    const instance = await run(job);
    await instance.waitForStepResult({ name: "claim" });
    const undo = await t.world.writeReview(
      { userId: USER, workspaceId: WORKSPACE },
      t.sessionId,
      undoPayload(proposal.proposalId, proposal.reviewId, t.world.newId(), USER, new Date()),
    );
    expect(undo).toMatchObject({ ok: false });
    expect(["syncing", "synced"]).toContain((undo as { reason: string }).reason);
    await instance.waitForStatus("complete");
    expect(t.world.jobs()[0]?.state).toBe("synced");
  });

  it("reopens the card when the CRM's value moved after the rep looked", async () => {
    const t = await setup();
    const [job] = await t.seed([t.proposal("deal_update.linked")]);
    if (!job) throw new Error("no job");
    const deal = t.crm.records("deal")[0];
    if (!deal) throw new Error("no deal");
    await t.crm
      .harness()
      .edit({ object: "deal", id: deal.id, url: null }, { field: "amount", value: 77_000 });
    const instance = await run(job);
    await instance.waitForStatus("complete");
    expect(await instance.getOutput()).toEqual({ outcome: "conflicted", reason: "moved" });
    expect(t.folded()[0]).toMatchObject({
      status: "proposed",
      review: { reason: "conflict", mode: "system" },
    });
    expect(t.world.history(WORKSPACE)).toEqual([
      expect.objectContaining({ field: "amount", new: 77_000 }),
    ]);
  });

  it("retries a 429 and syncs", async () => {
    const t = await setup();
    const [job] = await t.seed([t.proposal("note.linked")]);
    if (!job) throw new Error("no job");
    t.crm.inject({
      status: 429,
      headers: { "retry-after": "1" },
      body: { error: { code: "rate_limited" } },
    });
    const instance = await run(job, async (m) => {
      await m.disableRetryDelays();
    });
    await instance.waitForStatus("complete");
    expect(t.world.jobs()[0]?.state).toBe("synced");
    expect(t.crm.records("note")).toHaveLength(1);
    const health = await env.CONNECTION.get(
      env.CONNECTION.idFromName(t.world.jobs()[0]?.connectionId ?? ""),
    ).health();
    expect(health).toMatchObject({ lastErrorKind: "rate_limited", needsReauth: false });
  });

  it("fails the job retryably on auth, and marks the connection", async () => {
    const t = await setup();
    const [job] = await t.seed([t.proposal("note.linked")]);
    if (!job) throw new Error("no job");
    t.crm.inject({ status: 401, body: { error: { code: "unauthorized" } } });
    const instance = await run(job);
    await instance.waitForStatus("complete");
    expect(await instance.getOutput()).toEqual({ outcome: "failed", reason: "auth" });
    expect(t.folded()[0]?.sync).toMatchObject({
      state: "failed",
      error: { kind: "auth", retryable: true },
    });
    const stub = env.CONNECTION.get(
      env.CONNECTION.idFromName(t.world.jobs()[0]?.connectionId ?? ""),
    );
    expect(await stub.health()).toMatchObject({ needsReauth: true, lastErrorKind: "auth" });
    await stub.reauthorized();
    expect((await stub.health()).needsReauth).toBe(false);
  });

  it("leaves one record when a write step errors or times out and runs again", async () => {
    const t = await setup();
    const [first, second] = await t.seed([t.proposal("note.linked"), t.proposal("task.linked")]);
    if (!first || !second) throw new Error("no jobs");
    const errored = await run(first, async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: "write 0" }, new Error("the step's worker went away"), 1);
    });
    const timedOut = await run(second, async (m) => {
      await m.disableRetryDelays();
      await m.forceStepTimeout({ name: "write 0" }, 1);
    });
    await errored.waitForStatus("complete");
    await timedOut.waitForStatus("complete");
    expect(t.world.jobs().map((job) => job.state)).toEqual(["synced", "synced"]);
    expect(t.crm.records("note")).toHaveLength(1);
    expect(t.crm.records("task")).toHaveLength(1);
  });
});
