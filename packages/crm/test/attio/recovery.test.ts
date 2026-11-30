import { loadAuditSigningKey } from "@earshot/keys/server";
import { describe, expect, it } from "vitest";
import { attioAdapter } from "../../src/attio";
import { instanceId, runSyncJob, type SyncParams, sweepSync } from "../../src/outbox";
import { defaultMapping } from "../../src/plan/mapping";
import {
  counterUuid,
  MemorySyncWorld,
  seedDebrief,
  undoPayload,
  WorkflowEngine,
} from "../../src/testing";
import { connection, FakeAttio, goldenSchema } from "./fixture";

describe("Attio delivery through the durable outbox", () => {
  it.each(["note", "task"] as const)(
    "keeps one %s through a lost acknowledgment and invisible link",
    async (kind) => {
      const crm = new FakeAttio(),
        adapter = attioAdapter();
      const start = new Date("2026-11-25T12:00:00Z"),
        workspaceId = counterUuid(1, 1),
        sessionId = counterUuid(2, 1);
      const key = await loadAuditSigningKey({}, { development: true });
      if (key.status !== "development") throw Error("missing fixture key");
      let engine: WorkflowEngine<SyncParams>;
      const world = new MemorySyncWorld({
        signer: key.signer,
        adapters: { attio: adapter },
        now: () => engine.now(),
        connect: () => crm.context(),
        park: () => engine.park(),
      });
      engine = new WorkflowEngine((params, step) => runSyncJob(params, step, world.io), {
        seed: 21,
        start,
      });
      world.workspace(workspaceId);
      world.addConnection(
        workspaceId,
        {
          ...connection,
          status: "active",
          provider: "attio",
          schema: goldenSchema,
          mapping: {
            version: 1,
            sha256: "0".repeat(64),
            mapping: defaultMapping(goldenSchema, adapter.capabilities),
          },
        },
        start,
      );
      const name = "Review company",
        entityId = world.newId(),
        company = await crm.make({ object: "company", name });
      if (kind === "note") for (let i = 0; i < 50; i++) crm.seedNote(company.ref);
      world.addMirror(
        workspaceId,
        [
          {
            entityId,
            kind: "company",
            externalId: company.ref.id,
            connectionId: connection.id,
            name,
            properties: {},
          },
        ],
        start,
      );
      const proposalId = world.newId(),
        reviewId = world.newId();
      const [job] = await seedDebrief(world, workspaceId, {
        sessionId,
        userId: "rep",
        startedAt: start,
        proposals: [
          {
            proposalId,
            reviewId,
            type: kind,
            fields: kind === "note" ? { body: "Follow up" } : { title: "Follow up" },
            target: { entityId, name, kind: "company" },
          },
        ],
      });
      if (!job) throw Error("missing sync job");
      const run = async (attempt: number, until?: number) => {
        const params = { ...job, attempt };
        engine.create(instanceId(params), params);
        await engine.runUntilIdle(until === undefined ? {} : { until });
      };
      crm.drop = true;
      crm.hide = true;
      await run(1, start.getTime() + 150500);
      expect(world.jobs()[0]).toMatchObject({ state: "syncing", records: [] });
      engine.vanish(instanceId(job));
      await sweepSync({
        io: world.io,
        candidates: async () => [{ ...job, workspaceId, userId: "rep", state: "syncing" }],
        instances: {
          status: async () => "missing",
          start: async () => ({ started: 0, existing: 0, failed: 0 }),
        },
      });
      const undo = undoPayload(proposalId, reviewId, world.newId(), "rep", engine.now());
      expect(
        await world.writeReview({ workspaceId, userId: "rep" }, sessionId, undo),
      ).toMatchObject({
        ok: false,
        reason: "delivery_unknown",
      });
      crm.drop = false;
      await run(2);
      expect(world.jobs()[0]).toMatchObject({
        state: "failed",
        lastError: "delivery_unknown",
        records: [],
      });
      crm.hide = false;
      await run(3);
      expect(world.jobs()[0]).toMatchObject({ state: "synced" });
      expect(
        crm.calls.filter((r) => r.method === "POST" && r.path === `/v2/${kind}s`),
      ).toHaveLength(1);
      expect(
        [...crm.rows.values()].filter(
          (r) =>
            r.ref.object === kind && String(r.properties.content).includes("via Earshot · ref "),
        ),
      ).toHaveLength(1);
      if (kind === "note")
        expect(crm.activityReads).toContainEqual({ kind: "note", offset: 50, limit: 50 });
    },
  );
});
