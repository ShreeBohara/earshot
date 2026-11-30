import { instanceId, runSyncJob, type SyncParams, syncDestination } from "@earshot/crm/outbox";
import {
  counterUuid,
  MemoryCrm,
  MemorySyncWorld,
  memoryAccounts,
  memoryConnection,
  mirrorRef,
  proposalView,
  scenarioProposal,
  seedDebrief,
  WorkflowEngine,
} from "@earshot/crm/testing";
import { loadAuditSigningKey } from "@earshot/keys/server";
import { describe, expect, it, vi } from "vitest";

const WORKSPACE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONNECTION = "0b7f1c2e-4d5a-4e6f-8a9b-0c1d2e3f4a5b";
const START = new Date("2026-11-25T12:00:00Z");

async function setup() {
  const signing = await loadAuditSigningKey({}, { development: true });
  if (signing.status !== "development") throw new Error("missing test signer");
  const crm = new MemoryCrm({ start: START.toISOString() });
  const world = new MemorySyncWorld({
    now: () => engine.now(),
    signer: signing.signer,
    adapters: { [crm.provider]: crm },
    connect: () => crm.context(),
  });
  const engine: WorkflowEngine<SyncParams> = new WorkflowEngine(
    (params, step) => runSyncJob(params, step, world.io),
    { seed: 1, start: START },
  );
  world.workspace(WORKSPACE);
  world.addConnection(WORKSPACE, await memoryConnection(crm, CONNECTION), START);
  const accounts = await memoryAccounts(crm, CONNECTION, 1, () => world.newId());
  world.addMirror(WORKSPACE, accounts.rows, START);
  return { crm, world, engine, accounts };
}

describe("CRM destinations", () => {
  it("binds a new contact to its linked company's CRM and refuses foreign, wrong-kind and missing companies", async () => {
    const env = await setup();
    const sid = counterUuid(0x5e55, 1);
    const demoSid = "12345678-0000-8000-8000-000000000000";
    const company = env.accounts.rows.find((row) => row.kind === "company");
    if (!company) throw new Error("missing company fixture");
    const ref = mirrorRef(
      { object: "company", id: company.externalId, url: null },
      company.name,
      company.entityId,
    );
    const p = proposalView(
      "contact",
      { name: "Example" },
      { new: { kind: "contact", words: "Example" } },
      { company: ref },
    );
    const crm = {
      demo: true,
      connections: [{ id: CONNECTION, provider: env.crm.provider, createdAt: START.toISOString() }],
    };
    const rows = new Map([[company.entityId, company]]);
    expect(syncDestination(p, rows, crm, sid)?.connectionId).toBe(CONNECTION);
    expect(syncDestination(p, rows, crm, demoSid)).toBeNull();
    rows.set(company.entityId, { ...company, connectionId: null, externalId: "demo:co_001" });
    expect(syncDestination(p, rows, crm, sid)?.provider).toBe("demo");
    rows.set(company.entityId, { ...company, connectionId: counterUuid(9, 9) });
    expect(syncDestination(p, rows, crm, sid)).toBeNull();
    rows.set(company.entityId, { ...company, kind: "contact" });
    expect(syncDestination(p, rows, crm, sid)).toBeNull();
    expect(syncDestination(p, new Map(), crm, sid)).toBeNull();
  });

  it.each(["note.linked", "contact.new"] as const)(
    "stops %s before contacting the CRM if its target or company changed connection",
    async (kind) => {
      const env = await setup();
      const generated = scenarioProposal(kind, env.accounts, 1, () => env.world.newId());
      const proposal =
        "new" in generated.target
          ? { ...generated, target: { ...generated.target, company: env.accounts.company } }
          : generated;
      const jobs = await seedDebrief(env.world, WORKSPACE, {
        sessionId: counterUuid(0x5e55, 1),
        userId: "user-a",
        startedAt: START,
        proposals: [proposal],
      });
      expect(jobs).toHaveLength(1);
      const anchor = env.accounts.rows.find(
        (row) => row.kind === (kind === "note.linked" ? "deal" : "company"),
      );
      if (!anchor) throw new Error("missing mirror fixture");
      env.world.addMirror(WORKSPACE, [{ ...anchor, connectionId: counterUuid(9, 9) }]);
      const connect = vi.spyOn(env.world.io, "connect");
      for (const job of jobs) env.engine.create(instanceId(job), job);
      await env.engine.runUntilIdle();
      expect(env.world.jobs()[0]?.state).toBe("conflicted");
      expect(connect).not.toHaveBeenCalled();
    },
  );
});
