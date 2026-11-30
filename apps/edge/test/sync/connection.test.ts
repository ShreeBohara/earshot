// ConnectionDO in workerd (Phase 6 WP3, spec §4.6): its limiter, the credential it adds, a 429's
// pause, `needs_reauth` on a 401, and its health; and the canary: a credential built at runtime
// never reaches a Workflow's params, a step's result, an event, the job's row, the audit chain, a
// log, or a response, even when the CRM quotes it back.

import { introspectWorkflowInstance } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { instanceId, MAX_DISPATCH, type SyncParams } from "@earshot/crm/outbox";
import {
  counterUuid,
  MemoryCrm,
  MemorySyncWorld,
  memoryAccounts,
  memoryConnection,
  scenarioProposal,
  seedDebrief,
} from "@earshot/crm/testing";
import { type AuditSigner, loadAuditSigningKey } from "@earshot/keys/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { runSweep } from "../../src/sync/cron";
import { connectionContext } from "../../src/sync/io";
import { testSync } from "./worker";

const WORKSPACE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

let signer: AuditSigner;
beforeAll(async () => {
  const state = await loadAuditSigningKey({}, { development: true });
  if (state.status !== "development") throw new Error("no development key");
  signer = state.signer;
});

/** Every introspector a test made, disposed after it. */
const introspectors: { dispose(): Promise<void> }[] = [];

afterEach(async () => {
  await Promise.all(introspectors.splice(0).map((introspector) => introspector.dispose()));
  testSync.world = null;
  testSync.crm = null;
  testSync.credential = null;
  vi.restoreAllMocks();
});

let n = 0;
/** A canary credential, built at runtime from parts so no literal in the repo looks like one. */
function canary(): string {
  n += 1;
  return ["canary", "crm", String(n), crypto.randomUUID().replaceAll("-", "")].join("_");
}

function stubFor(connectionId: string) {
  return env.CONNECTION.get(env.CONNECTION.idFromName(connectionId));
}

describe("ConnectionDO", () => {
  it("adds the credential, and keeps the connection's health", async () => {
    const credential = canary();
    testSync.crm = new MemoryCrm({ token: credential });
    testSync.credential = credential;
    const connectionId = counterUuid(0xd0, 1);
    const response = await stubFor(connectionId).fetchCrm(
      new Request("https://memory-crm.test/v1/account"),
      { kind: "read", provider: "twenty", connectionId },
    );
    expect(response.status).toBe(200);
    const health = await stubFor(connectionId).health();
    expect(health).toMatchObject({ needsReauth: false, lastErrorKind: null });
    expect(health.lastSuccessAt).not.toBeNull();
    expect(JSON.stringify(health)).not.toContain(credential);
  });

  it("rejects an RPC for another object or origin before sending a credential", async () => {
    const credential = canary();
    testSync.crm = new MemoryCrm({ token: credential });
    testSync.credential = credential;
    const connectionId = counterUuid(0xd0, 90);
    const object = stubFor(connectionId);
    const apiBase = "https://memory-crm.test";
    const request = () => new Request(`${apiBase}/v1/account`);
    const call = { kind: "read" as const, provider: "twenty" as const, connectionId, apiBase };
    expect(
      (await object.fetchCrm(request(), { ...call, connectionId: counterUuid(0xd0, 91) })).status,
    ).toBe(401);
    expect((await object.fetchCrm(new Request("https://other.test/v1/account"), call)).status).toBe(
      401,
    );
    expect((await object.health()).lastSuccessAt).toBeNull();
    expect((await object.fetchCrm(request(), call)).status).toBe(200);
  });

  it("pauses on a 429, honoring Retry-After, and marks needs_reauth on a 401, then refuses calls", async () => {
    const credential = canary();
    const crm = new MemoryCrm({ token: credential });
    testSync.crm = crm;
    testSync.credential = credential;
    const connectionId = counterUuid(0xd0, 2);
    const call = { kind: "read" as const, provider: "attio" as const, connectionId };
    crm.inject({
      status: 429,
      headers: { "retry-after": "3" },
      body: { error: { code: "rate_limited" } },
    });
    const limited = await stubFor(connectionId).fetchCrm(
      new Request("https://memory-crm.test/v1/account"),
      call,
    );
    expect(limited.status).toBe(429);
    const paused = await stubFor(connectionId).health();
    expect(paused.lastErrorKind).toBe("rate_limited");
    expect(Date.parse(paused.pausedUntil ?? "") - Date.now()).toBeGreaterThan(1_500);

    crm.inject({ status: 401, body: { error: { code: "unauthorized" } } });
    expect(
      (
        await stubFor(connectionId).fetchCrm(
          new Request("https://memory-crm.test/v1/account"),
          call,
        )
      ).status,
    ).toBe(401);
    expect(await stubFor(connectionId).health()).toMatchObject({
      needsReauth: true,
      lastErrorKind: "auth",
    });
    const before = crm.calls.length;
    const refused = await stubFor(connectionId).fetchCrm(
      new Request("https://memory-crm.test/v1/account"),
      call,
    );
    expect(refused.status).toBe(401);
    expect(await refused.json()).toEqual({ error: { code: "needs_reauth" } });
    expect(crm.calls.length).toBe(before);
  });

  it("refuses a call it has no credential for, and marks the connection", async () => {
    testSync.crm = new MemoryCrm();
    const connectionId = counterUuid(0xd0, 3);
    const refused = await stubFor(connectionId).fetchCrm(
      new Request("https://memory-crm.test/v1/account"),
      {
        kind: "read",
        provider: "hubspot",
        connectionId,
      },
    );
    expect(refused.status).toBe(401);
    expect(await stubFor(connectionId).health()).toMatchObject({ needsReauth: true });
  });

  it("spaces calls past a bucket's burst", async () => {
    const credential = canary();
    testSync.crm = new MemoryCrm({ token: credential });
    testSync.credential = credential;
    const connectionId = counterUuid(0xd0, 4);
    expect(await stubFor(connectionId).configure({ perMinute: 2 })).toEqual({ ok: true });
    const call = { kind: "read" as const, provider: "twenty" as const, connectionId };
    const started = Date.now();
    for (let index = 0; index < 4; index++) {
      expect(
        (
          await stubFor(connectionId).fetchCrm(
            new Request("https://memory-crm.test/v1/account"),
            call,
          )
        ).status,
      ).toBe(200);
    }
    // Two a minute: the third and fourth calls wait (the test entry caps each wait at 50 ms).
    expect(Date.now() - started).toBeGreaterThanOrEqual(90);
    expect(await stubFor(connectionId).configure({ perMinute: 0 })).toEqual({
      ok: false,
      reason: "invalid_rate",
    });
  });
});

describe("the canary", () => {
  it("never puts the credential in params, step results, events, rows, the audit chain, logs, or answers", async () => {
    const credential = canary();
    const crm = new MemoryCrm({ token: credential });
    testSync.crm = crm;
    testSync.credential = credential;
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        lines.push(
          args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "),
        );
      });
    }
    const connectionId = counterUuid(0xd0, 9);
    let ids = 0;
    const world = new MemorySyncWorld({
      now: () => new Date(),
      signer,
      adapters: { [crm.provider]: crm },
      connect: (connection) => connectionContext(env, connection),
      newId: () => counterUuid(0x9a, ++ids),
    });
    world.workspace(WORKSPACE);
    world.addConnection(WORKSPACE, await memoryConnection(crm, connectionId), new Date(0));
    const accounts = await memoryAccounts(crm, connectionId, 99, () => world.newId());
    world.addMirror(WORKSPACE, accounts.rows, new Date(0));
    testSync.world = world.io;
    const sessionId = counterUuid(0x5e, 99);
    const jobs = await seedDebrief(world, WORKSPACE, {
      sessionId,
      userId: "user-a",
      startedAt: new Date(Date.now() - 10 * 60_000),
      proposals: [
        scenarioProposal("note.linked", accounts, 991, () => world.newId()),
        scenarioProposal("task.linked", accounts, 992, () => world.newId()),
      ],
    });
    const [quoted, clean] = jobs as [SyncParams, SyncParams];
    // A careless CRM quotes the request's credential back in an error, on the first job's write.
    crm.inject("echo_credential");
    const answers: unknown[] = [];
    const first = await introspectWorkflowInstance(env.SYNC, instanceId(quoted));
    introspectors.push(first);
    answers.push(await exports.default.dispatchSync([quoted]));
    await first.waitForStatus("complete");
    // The quoting answer refused the credential, so the connection needs reauthorizing first.
    expect((await stubFor(connectionId).health()).needsReauth).toBe(true);
    await stubFor(connectionId).reauthorized();
    const second = await introspectWorkflowInstance(env.SYNC, instanceId(clean));
    introspectors.push(second);
    answers.push(await exports.default.dispatchSync([clean]));
    await second.waitForStatus("complete");

    const kept: unknown[] = [quoted, clean, await first.getOutput(), await second.getOutput()];
    for (const instance of [first, second]) {
      for (const name of ["load", "claim", "check", "write 0"]) {
        kept.push(
          await instance.waitForStepResult({ name }).catch((error: unknown) => String(error)),
        );
      }
    }
    const everything = JSON.stringify({
      kept,
      answers,
      events: world.sessions(),
      jobs: world.jobs(),
      audit: world.auditExport([signer.publicKey]),
      health: await stubFor(connectionId).health(),
      lines,
    });
    expect(everything).not.toContain(credential);
    expect(everything).not.toContain(credential.slice(-16));
    // The quoted error failed its job; the other synced.
    expect(
      world
        .jobs()
        .map((job) => job.state)
        .sort(),
    ).toEqual(["failed", "synced"]);
  });
});

describe("the edge Worker's sync RPCs", () => {
  it("answers a bad argument rather than throwing, and starts each job once", async () => {
    expect(await exports.default.dispatchSync("nope" as unknown as unknown[])).toEqual({
      ok: false,
      reason: "too_many",
    });
    expect(
      await exports.default.dispatchSync([{ jobId: "x", workspaceId: WORKSPACE, attempt: 1 }]),
    ).toEqual({
      ok: false,
      reason: "invalid_job",
    });
    const job = { jobId: counterUuid(0xe0, 1), workspaceId: WORKSPACE, attempt: 1 };
    expect(
      await exports.default.dispatchSync(
        Array.from({ length: MAX_DISPATCH + 1 }, (_, index) => ({
          ...job,
          attempt: (index % 20) + 1,
        })),
      ),
    ).toEqual({ ok: false, reason: "too_many" });
    // No world: the instance finds no database and ends; the second start finds it there.
    const firstStart = await exports.default.dispatchSync([job]);
    expect(firstStart).toMatchObject({ ok: true, started: 1, existing: 0, deferred: 0 });
    expect(await exports.default.dispatchSync([job, job])).toMatchObject({
      ok: true,
      started: 0,
      existing: 1,
    });
  });

  it("answers Retry without a database, and refuses anything that isn't a job's params", async () => {
    expect(
      await exports.default.retrySync({
        jobId: counterUuid(0xe0, 2),
        workspaceId: WORKSPACE,
        attempt: 1,
      }),
    ).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(
      await exports.default.retrySync({
        jobId: counterUuid(0xe0, 2),
        workspaceId: WORKSPACE,
        attempt: 1,
        extra: 1,
      }),
    ).toEqual({
      ok: false,
      reason: "invalid_job",
    });
  });

  it("skips the sweep without a database", async () => {
    const ctx = {
      waitUntil: () => {},
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;
    expect(await runSweep(env, ctx)).toBeNull();
  });
});
