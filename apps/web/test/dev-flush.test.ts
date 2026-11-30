import { uuidv7 } from "@earshot/core";
import { DEV_FLUSH_PATH, signDevFlush, verifyDevReceipt } from "@earshot/core/dev-flush";
import { schema } from "@earshot/db";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { receiveDevFlush } from "@/lib/dev-flush/receive";
import { cloneDb, migratedTemplate, type TestDb } from "./support/harness";

const key = "ab".repeat(32),
  at = Date.now(),
  tenant = { workspaceId: uuidv7(), userId: "dev-flush-tester" },
  sessionId = uuidv7();
const data = {
  op: "append",
  ...tenant,
  sessionId,
  expected: -1,
  events: [
    {
      id: uuidv7(),
      seq: 0,
      type: "session.started",
      schemaVersion: 2,
      ts: new Date(at).toISOString(),
      payload: {
        mode: "debrief",
        engine: "cascaded",
        providers: {},
        startedAt: new Date(at).toISOString(),
        timeZone: "UTC",
      },
    },
  ],
};
let db: TestDb;
beforeAll(async () => {
  const template = await migratedTemplate();
  db = await cloneDb(template);
  await template.close();
  await db
    .insert(schema.user)
    .values({ id: tenant.userId, name: "Test", email: "test@example.test" });
  await db.insert(schema.workspaces).values({ id: tenant.workspaceId, name: "Test" });
  await db.insert(schema.workspaceMembers).values({ ...tenant, role: "owner" });
  await db
    .insert(schema.sessions)
    .values({ id: sessionId, ...tenant, mode: "debrief", engine: "cascaded" });
});
afterAll(() => db.$client.close());
async function request(
  body: unknown,
  opts: { url?: string; age?: number; sign?: string; prod?: boolean; browser?: boolean } = {},
) {
  const text = JSON.stringify(body),
    stamp = String(at - (opts.age ?? 0)),
    sig = await signDevFlush(opts.sign ?? text, key, stamp);
  const deps = {
    development: !opts.prod,
    db: async () => db,
    key: async () => key,
    now: () => at,
    signer: async () => null,
    start: vi.fn(),
  };
  const res = await receiveDevFlush(
    new Request((opts.url ?? "http://localhost:3000") + DEV_FLUSH_PATH, {
      method: "POST",
      body: text,
      headers: {
        "x-earshot-flush-time": stamp,
        "x-earshot-flush-signature": sig,
        ...(opts.browser ? { origin: "http://localhost:3000" } : {}),
      },
    }),
    deps,
  );
  if (res.ok || res.status === 409)
    expect(
      await verifyDevReceipt(
        sig,
        res.status,
        await res.clone().text(),
        res.headers.get("x-earshot-flush-receipt") ?? "",
        key,
      ),
    ).toBe(true);
  return res;
}
it("rejects stale, tampered, cross-tenant, wrong-owner, nonloopback and browser requests", async () => {
  expect((await request(data, { sign: "{}" })).status).toBe(403);
  expect((await request(data, { age: 61_000 })).status).toBe(403);
  expect((await request(data, { prod: true })).status).toBe(404);
  expect((await request(data, { url: "https://dev.example" })).status).toBe(404);
  expect((await request(data, { browser: true })).status).toBe(404);
  expect((await request({ ...data, userId: "another-user" })).status).toBe(404);
  expect((await request({ ...data, workspaceId: uuidv7() })).status).toBe(404);
  expect(await db.select().from(schema.sessionEvents)).toHaveLength(0);
});
it("returns authenticated receipts for the real append, repair cursor and bounded overlap reads", async () => {
  expect((await request(data)).status).toBe(204);
  expect((await request(data)).status).toBe(409);
  const overlap = await request({ ...tenant, sessionId, op: "ids", from: 0, count: 1 });
  expect(await overlap.json()).toEqual([data.events[0]?.id]);
  expect(await db.select().from(schema.sessionEvents)).toHaveLength(1);
});
