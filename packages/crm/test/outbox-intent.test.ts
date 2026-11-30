import { instanceId, runSyncJob, type SyncParams, sweepSync } from "@earshot/crm/outbox";
import {
  approvalPayload,
  counterUuid,
  MemoryCrm,
  MemorySyncWorld,
  memoryAccounts,
  memoryConnection,
  scenarioProposal,
  seedDebrief,
  undoPayload,
  WorkflowEngine,
} from "@earshot/crm/testing";
import { checkCorrection, proposalsProjection, replay } from "@earshot/events";
import { loadAuditSigningKey } from "@earshot/keys/server";
import { describe, expect, it, vi } from "vitest";

const workspaceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const connectionId = "0b7f1c2e-4d5a-4e6f-8a9b-0c1d2e3f4a5b";
const start = new Date("2026-11-25T12:00:00.000Z");
const tenant = { workspaceId, userId: "rep" };
const sid = counterUuid(1, 1);

async function setup(activities: "upsert" | "readback" = "readback") {
  const key = await loadAuditSigningKey({}, { development: true });
  if (key.status !== "development") throw new Error("missing fixture key");
  const crm = new MemoryCrm({ start: start.toISOString(), idempotency: { activities } });
  let engine: WorkflowEngine<SyncParams>;
  const world = new MemorySyncWorld({
    signer: key.signer,
    adapters: { [crm.provider]: crm },
    now: () => engine.now(),
    connect: () => crm.context(),
    park: () => engine.park(),
  });
  engine = new WorkflowEngine((params, step) => runSyncJob(params, step, world.io), {
    seed: 21,
    start,
  });
  world.workspace(workspaceId);
  const connection = await memoryConnection(crm, connectionId);
  world.addConnection(workspaceId, connection, start);
  const accounts = await memoryAccounts(crm, connectionId, 1, () => world.newId());
  world.addMirror(workspaceId, accounts.rows, start);
  const proposal = scenarioProposal("note.linked", accounts, 1, () => world.newId());
  const [job] = await seedDebrief(world, workspaceId, {
    sessionId: sid,
    userId: tenant.userId,
    startedAt: start,
    proposals: [proposal],
  });
  if (!job) throw new Error("missing fixture job");
  const run = async (attempt: number, until?: number) => {
    const params = { ...job, attempt };
    engine.create(instanceId(params), params);
    await engine.runUntilIdle(until === undefined ? {} : { until });
  };
  const view = () =>
    replay(world.log(workspaceId, sid), { proposals: proposalsProjection }).proposals;
  return { world, crm, engine, connection, accounts, job, proposal, run, view };
}

describe("an interrupted remote write", () => {
  it.each([true, false])(
    "locks an unacknowledged create to its job (reached CRM: %s)",
    async (delivered) => {
      const { world, crm, engine, job, proposal, run, view } = await setup();
      const execute = vi.spyOn(crm, "execute");
      // Leave the intent committed and the Workflow waiting to retry. In one case the
      // CRM accepted the POST. In the other the connection failed before sending it.
      let interrupt = true;
      const connect = vi.spyOn(world.io, "connect").mockImplementation(() => {
        const ctx = crm.context();
        return {
          ...ctx,
          async fetch(request, cost) {
            if (cost.kind === "write" && interrupt) {
              if (delivered) await ctx.fetch(request, cost);
              throw new Error("lost connection");
            }
            return ctx.fetch(request, cost);
          },
        };
      });
      await run(1, start.getTime() + 150_500);
      expect(world.jobs()[0]).toMatchObject({
        state: "syncing",
        records: [],
        progress: { next: 0, sender: expect.any(String) },
      });
      expect(crm.records("note")).toHaveLength(delivered ? 1 : 0);
      engine.vanish(instanceId(job));
      const report = await sweepSync({
        io: world.io,
        candidates: async () => [{ ...job, ...tenant, state: "syncing" }],
        instances: {
          status: async () => "missing",
          start: async () => ({ started: 0, existing: 0, failed: 0 }),
        },
      });
      expect(report.failed).toBe(1);
      const unresolved = {
        state: "failed",
        error: { landed: [], kind: "unknown", code: "delivery_unknown", retryable: true },
      };
      expect(view()[0]?.sync).toMatchObject(unresolved);
      expect(world.jobs()[0]?.lastError).toBe("delivery_unknown");
      const now = engine.now();
      for (const review of [
        undoPayload(proposal.proposalId, proposal.reviewId, world.newId(), tenant.userId, now),
        approvalPayload(proposal, tenant.userId, now, {
          surface: "inbox",
          reviewId: world.newId(),
        }),
      ]) {
        expect(await world.writeReview(tenant, sid, review)).toMatchObject({
          ok: false,
          reason: "delivery_unknown",
        });
      }
      expect(
        checkCorrection(view(), { proposalId: proposal.proposalId, field: "target" }),
      ).toMatchObject({ ok: false, reason: "delivery_unknown" });
      interrupt = false;
      const lookup = vi.spyOn(crm, "reconcile").mockResolvedValue(null);
      await run(2);
      expect(view()[0]?.sync).toMatchObject(unresolved);
      expect(execute).toHaveBeenCalledTimes(1);
      lookup.mockRestore();
      connect.mockRestore();
      await run(3);
      expect(view()[0]?.sync?.state).toBe(delivered ? "synced" : "failed");
      expect(crm.records("note")).toHaveLength(delivered ? 1 : 0);
      expect(execute).toHaveBeenCalledTimes(1);
    },
  );

  it("uses provider-enforced identity after a lost acknowledgment", async () => {
    const { crm, world, run } = await setup("upsert");
    const execute = vi.spyOn(crm, "execute");
    const fetch = crm.context();
    let dropped = false;
    vi.spyOn(world.io, "connect").mockReturnValue({
      ...fetch,
      async fetch(request, cost) {
        const response = await fetch.fetch(request, cost);
        if (cost.kind === "write" && !dropped) {
          dropped = true;
          throw new Error("dropped response");
        }
        return response;
      },
    });
    await run(1);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(world.jobs()[0]).toMatchObject({ state: "synced", progress: { next: 1, sender: null } });
    expect(crm.records("note")).toHaveLength(1);
  });
});

describe("the approval's destination and effective write plan", () => {
  it.each(["account", "base", "mapping", "target", "content"] as const)(
    "stops a Retry on a changed %s and can finish with the approved inputs restored",
    async (change) => {
      const { world, crm, connection, accounts, run } = await setup("upsert");
      crm.inject({ status: 401, body: { error: { code: "unauthorized" } } });
      await run(1);
      const original = world.jobs()[0];
      expect(original).toMatchObject({
        state: "failed",
        errorKind: "auth",
        approvalHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        planHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        progress: { next: 0, sender: null },
      });
      const target = accounts.rows.find((row) => row.kind === "deal");
      if (!target) throw new Error("missing deal");
      const plan = crm.plan.bind(crm);
      const drift = vi.spyOn(crm, "plan").mockImplementation((input) => {
        const result = plan(input);
        if (!result.ok || change !== "content") return result;
        return {
          ...result,
          plan: {
            ...result.plan,
            writes: result.plan.writes.map((w) => ({
              ...w,
              properties: { ...w.properties, body: "unapproved edit" },
            })),
          },
        };
      });
      if (change === "target")
        world.addMirror(workspaceId, [{ ...target, externalId: "different_deal" }]);
      if (change === "account")
        world.addConnection(workspaceId, { ...connection, accountId: "other" });
      if (change === "base")
        world.addConnection(workspaceId, { ...connection, apiBase: "https://other.test/api" });
      if (change === "mapping")
        world.addConnection(workspaceId, {
          ...connection,
          mapping: { ...connection.mapping, version: 2 },
        });
      const calls = crm.calls.length;
      await run(2);
      expect(crm.calls).toHaveLength(calls);
      expect(world.jobs()[0]).toMatchObject({
        state: "failed",
        lastError: change === "content" ? "plan_changed" : "approval_changed",
        planHash: original?.planHash,
      });
      drift.mockRestore();
      world.addMirror(workspaceId, [target]);
      // This schema change does not affect the writes or checks.
      world.addConnection(workspaceId, {
        ...connection,
        schema: { ...connection.schema, owners: [] },
      });
      await run(3);
      expect(world.jobs()[0]?.state).toBe("synced");
      expect(crm.records("note")).toHaveLength(1);
    },
  );

  it.each(["mirror", "connection"])(
    "refuses a %s changed after the tray decision and before its seal",
    async (changed) => {
      const { world, crm, engine, connection, accounts, proposal } = await setup();
      const since = new Date(start.getTime() + 121_000); // The tray approved 120 s into the debrief.
      const target = accounts.rows.find((row) => row.kind === "deal");
      if (!target) throw new Error("missing deal");
      if (changed === "mirror")
        world.addMirror(workspaceId, [{ ...target, externalId: "replacement" }], since);
      else world.addConnection(workspaceId, { ...connection, accountId: "replacement" }, since);
      const later = { ...proposal, reviewId: world.newId(), proposalId: world.newId() };
      const [job] = await seedDebrief(world, workspaceId, {
        sessionId: counterUuid(1, 2),
        userId: tenant.userId,
        startedAt: start,
        proposals: [later],
      });
      if (!job) throw new Error("missing fixture job");
      engine.create(instanceId(job), job);
      await engine.runUntilIdle();
      expect(world.jobs().find((row) => row.id === job.jobId)).toMatchObject({
        state: "failed",
        lastError: "approval_changed",
        approvalHash: null,
      });
      expect(crm.calls).toHaveLength(0);
    },
  );

  it("binds the target's external identity before the first claim", async () => {
    const { world, crm, accounts, run } = await setup();
    const target = accounts.rows.find((row) => row.kind === "deal");
    if (!target) throw new Error("missing deal");
    world.addMirror(workspaceId, [{ ...target, externalId: "same_connection_different_record" }]);
    await run(1);
    expect(world.jobs()[0]).toMatchObject({ state: "failed", lastError: "approval_changed" });
    expect(crm.calls).toHaveLength(0);
  });
});
