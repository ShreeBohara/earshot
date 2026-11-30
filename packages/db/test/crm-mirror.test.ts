import type { ChangePage, CrmChange, CrmContext, CrmSchema } from "@earshot/crm";
import type { SyncConnection } from "@earshot/crm/outbox";
import { eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import {
  dueMirrors,
  MIRROR_INTERVAL_MS,
  type MirrorPollOptions,
  pollMirror,
} from "../src/mirror/poll";
import { crmConnections, crmEntities, crmEntityChanges } from "../src/schema";
import { postgresSyncStore } from "../src/sync-store";
import { withTenant } from "../src/tenant";
import { A, B, migratedDb } from "./db";
import { createTenant } from "./tenants";

function deferred() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait };
}
function context(c: SyncConnection): CrmContext {
  return {
    connection: { id: c.id, accountId: c.accountId, apiBase: c.apiBase },
    fetch: async () => {
      throw Error("unexpected outbound call");
    },
  };
}
function change(name: string, at: number): CrmChange {
  return {
    kind: "changed",
    name,
    ref: { object: "company", id: "provider-shared-id", url: null },
    values: {},
    at: new Date(at).toISOString(),
  };
}
it("fences stale requests, rolls back incomplete pages, bounds cursors and keeps tenants and destinations separate", async () => {
  const { db, client } = await migratedDb();
  try {
    await createTenant(db, A, []);
    await createTenant(db, B, []);
    const sourceTime = Date.now(),
      start = sourceTime + 5000;
    let now = start;
    const a = crypto.randomUUID(),
      b = crypto.randomUUID(),
      sibling = crypto.randomUUID();
    await db.insert(crmConnections).values(
      [
        { workspaceId: A.workspaceId, id: a },
        { workspaceId: B.workspaceId, id: b },
        { workspaceId: A.workspaceId, id: sibling },
      ].map(({ workspaceId, id }) => ({
        workspaceId,
        id,
        provider: "twenty",
        authType: "service_key",
        accountId: id,
        accountName: "Fixture",
        apiBase: "https://fixture.test",
        ciphertext: new Uint8Array(),
        iv: new Uint8Array(),
        wrappedDek: new Uint8Array(),
        dekIv: new Uint8Array(),
        cachedSchema: {} as CrmSchema,
        fieldMapping: {} as SyncConnection["mapping"],
      })),
    );
    const target = { workspaceId: A.workspaceId, connectionId: a };
    let page: ChangePage = { changes: [change("A", sourceTime)], cursor: "first", more: false };
    const cursors: (string | null)[] = [];
    const options: MirrorPollOptions = {
      db,
      connect: context,
      now: () => new Date(now),
      adapter: {
        async changes(cursor) {
          cursors.push(cursor);
          return page;
        },
      },
    };
    expect(await pollMirror({ ...target, workspaceId: B.workspaceId }, options)).toBe("idle");
    expect(cursors).toHaveLength(0);
    expect(await dueMirrors(db, new Date(now), 1)).toHaveLength(1);
    const entered = deferred(),
      release = deferred();
    const stale = pollMirror(target, {
      ...options,
      adapter: {
        async changes() {
          entered.open();
          await release.wait;
          return { changes: [change("stale", sourceTime + 4000)], cursor: "stale", more: false };
        },
      },
    });
    await entered.wait;
    expect(await pollMirror(target, options)).toBe("idle");
    now += 180_000;
    expect(await pollMirror(target, options)).toBe("complete");
    release.open();
    expect(await stale).toBe("idle");
    expect((await db.select().from(crmEntities)).map((r) => r.name)).toEqual(["A"]);
    const first = (await db.select().from(crmEntities))[0];
    now += MIRROR_INTERVAL_MS;
    page = { changes: [change("A", sourceTime + 200)], cursor: "middle", more: true };
    expect(await pollMirror(target, options)).toBe("advanced");
    page = { changes: [change("A", sourceTime + 200)], cursor: "first", more: false };
    expect(await pollMirror(target, options)).toBe("complete");
    expect(cursors.at(-1)).toBe("middle");
    const original = (await db.select().from(crmEntities))[0];
    expect(original?.updatedAt).toEqual(first?.updatedAt);
    expect(original?.sourceUpdatedAt).toEqual(new Date(sourceTime + 200));
    const other = { workspaceId: B.workspaceId, connectionId: b };
    page = { changes: [change("B", sourceTime)], cursor: "b", more: false };
    expect(await pollMirror(other, options)).toBe("complete");
    const others = await withTenant(db, B, (tx) => tx.select().from(crmEntities));
    expect(others.map((r) => r.name)).toEqual(["B"]);
    expect(others[0]?.id).not.toBe(original?.id);
    now += MIRROR_INTERVAL_MS;
    const before = (await db.select().from(crmEntityChanges)).length;
    page = {
      changes: [
        change("new", sourceTime + 1000),
        { ...change("bad", sourceTime + 2000), at: "invalid" },
      ],
      cursor: "broken",
      more: false,
    };
    expect(await pollMirror(target, options)).toBe("retry");
    expect(await withTenant(db, A, (tx) => tx.select().from(crmEntities))).toEqual([original]);
    expect(await db.select().from(crmEntityChanges)).toHaveLength(before);
    now += 16_000;
    page = { changes: [], cursor: "x".repeat(8193), more: true };
    expect(await pollMirror(target, options)).toBe("retry");
    now += 31_000;
    const wrong = { ...options, connect: (c: SyncConnection) => context({ ...c, id: b }) };
    const priorCalls = cursors.length;
    expect(await pollMirror(target, wrong)).toBe("retry");
    expect(cursors).toHaveLength(priorCalls);
    now += 61_000;
    page = { changes: [change("out of order", sourceTime - 1000)], cursor: "older", more: false };
    expect(await pollMirror(target, options)).toBe("complete");
    expect(cursors.at(-1)).toBe("first");
    expect(await withTenant(db, A, (tx) => tx.select().from(crmEntities))).toEqual([original]);
    now += MIRROR_INTERVAL_MS;
    page = { changes: [], cursor: "empty", more: false };
    expect(await pollMirror(target, options)).toBe("complete");
    expect(await withTenant(db, A, (tx) => tx.select().from(crmEntities))).toEqual([original]);
    now += MIRROR_INTERVAL_MS;
    if (!original) throw Error("Missing first record");
    await withTenant(db, A, (tx) =>
      postgresSyncStore(tx, A.workspaceId).writeMirror(
        [{ entityId: original.id, field: "title", value: "Fresh live value" }],
        new Date(sourceTime + 6000),
      ),
    );
    page = {
      changes: [
        { ...change("A", sourceTime + 3000), values: { title: "Older poll", region: "EMEA" } },
      ],
      cursor: "after-conflict",
      more: false,
    };
    expect(await pollMirror(target, options)).toBe("complete");
    const afterConflict = await withTenant(db, A, (tx) => tx.select().from(crmEntities));
    expect(afterConflict[0]?.properties).toMatchObject({
      title: "Fresh live value",
      region: "EMEA",
    });
    now += MIRROR_INTERVAL_MS;
    const inFlight = deferred(),
      done = deferred();
    const pending = pollMirror(target, {
      ...options,
      adapter: {
        async changes() {
          inFlight.open();
          await done.wait;
          return { changes: [change("revoked", sourceTime + 2000)], cursor: "no", more: false };
        },
      },
    });
    await inFlight.wait;
    await db.update(crmConnections).set({ status: "needs_reauth" }).where(eq(crmConnections.id, a));
    done.open();
    expect(await pending).toBe("idle");
    expect(await withTenant(db, A, (tx) => tx.select().from(crmEntities))).toEqual(afterConflict);
    page = { changes: [change("Sibling", sourceTime)], cursor: "sibling", more: false };
    expect(await pollMirror({ workspaceId: A.workspaceId, connectionId: sibling }, options)).toBe(
      "complete",
    );
    const family = await withTenant(db, A, (tx) => tx.select().from(crmEntities));
    expect(family.map((r) => r.name).sort()).toEqual(["A", "Sibling"]);
    expect(new Set(family.map((r) => r.id)).size).toBe(2);
    const grants = await db.execute(
      sql`select has_function_privilege('public','public.crm_mirror_due(timestamptz,integer)','execute') as exposed,has_function_privilege('earshot_app','public.crm_mirror_due(timestamptz,integer)','execute') as app`,
    );
    expect(grants.rows[0]).toMatchObject({ exposed: false, app: true });
  } finally {
    await client.close();
  }
}, 90_000);
