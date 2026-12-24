// WatchDO in workerd (docs/adr/0075). When it looks and when it stops is packages/crm's rule, tested
// there on a clock; here, that the object keeps its state and its alarm, and who reaches it. Most
// tests set the clock to 2099, so the alarm never rings by itself, and ring it themselves.
import {
  createExecutionContext,
  createScheduledController,
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { counterUuid } from "@earshot/crm/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import EdgeWorker from "../../src/index";
import { startSealJobs } from "../../src/sync/dispatch";
import { watchWorkspace } from "../../src/sync/watch";
import { testSync } from "./worker";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const START = Date.parse("2099-01-01T00:00:00.000Z");
const MINUTE = 60_000;

const watch = () => env.WATCH.get(env.WATCH.idFromName("watch"));
const stored = () =>
  runInDurableObject(watch(), async (_, { storage }) => ({
    watched: await storage.get("watched"),
    alarm: await storage.getAlarm(),
  }));

/** The workspaces each check was asked about. */
let checks: string[][];
let now: number;

beforeEach(() => {
  checks = [];
  now = START;
  testSync.now = () => now;
  testSync.check = async (workspaceIds) => {
    checks.push([...workspaceIds]);
    return new Set(workspaceIds);
  };
});

afterEach(async () => {
  await runInDurableObject(watch(), async (_, { storage }) => {
    await storage.deleteAlarm();
    await storage.deleteAll();
  });
  testSync.now = Date.now;
  testSync.check = async (workspaceIds) => new Set(workspaceIds);
  vi.restoreAllMocks();
});

describe("WatchDO", () => {
  it("looks while somebody is there, and sleeps without an alarm once they've gone", async () => {
    await exports.default.watchWorkspace(A);
    expect(await stored()).toEqual({ watched: { [A]: START }, alarm: START });
    expect(await runDurableObjectAlarm(watch())).toBe(true);
    expect(await stored()).toEqual({ watched: { [A]: START }, alarm: START + MINUTE });
    now += MINUTE;
    expect(await runDurableObjectAlarm(watch())).toBe(true);
    expect(checks).toEqual([[A], [A]]);
    expect(await stored()).toEqual({ watched: {}, alarm: null });
    expect(await runDurableObjectAlarm(watch())).toBe(false);
  });

  it("rings by itself, at once", async () => {
    testSync.now = Date.now;
    const before = Date.now();
    await exports.default.watchWorkspace(A);
    await vi.waitUntil(() => checks.length > 0, 5_000);
    const { alarm } = await stored();
    expect(alarm).toBeGreaterThanOrEqual(before + MINUTE);
  });

  it("keeps what it knows when it's evicted between two looks", async () => {
    await exports.default.watchWorkspace(A);
    await exports.default.watchWorkspace(B);
    await evictDurableObject(watch());
    await runDurableObjectAlarm(watch());
    expect(checks).toEqual([[A, B]]);
  });

  it("looks again after a check that failed, and logs its kind alone", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    testSync.check = async () => {
      throw new TypeError("postgres://user:hunter2@db.test refused");
    };
    await exports.default.watchWorkspace(A);
    now += MINUTE;
    await runDurableObjectAlarm(watch());
    expect(await stored()).toEqual({ watched: { [A]: START }, alarm: now + MINUTE });
    expect(logged).toHaveBeenCalledOnce();
    expect(JSON.stringify(logged.mock.calls)).toContain("TypeError");
    expect(JSON.stringify(logged.mock.calls)).not.toContain("hunter2");
  });

  it("keeps somebody who comes in while it's looking", async () => {
    testSync.check = async (workspaceIds) => {
      checks.push([...workspaceIds]);
      if (checks.length === 2) await exports.default.watchWorkspace(B);
      return new Set(workspaceIds);
    };
    await exports.default.watchWorkspace(A);
    await runDurableObjectAlarm(watch());
    now += MINUTE;
    await runDurableObjectAlarm(watch());
    expect(await stored()).toEqual({ watched: { [B]: now }, alarm: now + MINUTE });
  });
});

describe("who puts a workspace on the watch", () => {
  it("is a bound Worker with a workspace's id, and nothing else", async () => {
    // Not through the RPC: workerd reports an error that crosses it as uncaught, expected or not.
    for (const bad of [undefined, null, 1, "", "watch", A.toUpperCase(), `${A} `, [A], { A }]) {
      await expect(watchWorkspace(env, bad)).rejects.toThrow("Not a workspace's id");
    }
    expect(await stored()).toEqual({ watched: undefined, alarm: null });
  });

  it("is the flush consumer, for the jobs a seal made", async () => {
    await startSealJobs(env, []);
    expect(await stored()).toEqual({ watched: undefined, alarm: null });
    await startSealJobs(env, [{ jobId: counterUuid(0xe1, 1), workspaceId: A, attempt: 1 }]);
    expect(await stored()).toEqual({ watched: { [A]: START }, alarm: START });
  });

  it("isn't waited for: a seal's jobs start when the watch is broken", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const createBatch = vi.fn(async () => ({ created: [{}], errors: [] }));
    const broken = { ...env, WATCH: undefined, SYNC: { createBatch } } as unknown as Env;
    await startSealJobs(broken, [{ jobId: counterUuid(0xe1, 2), workspaceId: A, attempt: 1 }]);
    expect(createBatch).toHaveBeenCalledOnce();
    expect(JSON.stringify(warned.mock.calls)).toContain("the watch didn't hear");
  });
});

describe("the hourly cron", () => {
  it("sweeps by itself, without the watch", async () => {
    const logged = vi.spyOn(console, "log").mockImplementation(() => {});
    // There's no database here, and the sweep says so. What it does with one is check.test.ts's.
    const bare = { ...env, WATCH: undefined, DATABASE_URL: "" } as unknown as Env;
    const cron = createScheduledController({ cron: "17 * * * *" });
    await new EdgeWorker(createExecutionContext(), bare).scheduled(cron);
    expect(JSON.stringify(logged.mock.calls)).toContain("sync sweep skipped");
  });
});
