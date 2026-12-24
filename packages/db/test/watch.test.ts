// What the edge Worker's watch asks of Postgres (docs/adr/0075): reading only the CRMs of the
// workspaces in use, and telling which of them have something left to follow up.
import type { CrmContext, CrmSchema } from "@earshot/crm";
import type { SyncConnection } from "@earshot/crm/outbox";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  dueMirrors,
  MIRROR_INTERVAL_MS,
  type MirrorPollOptions,
  pollWorkspaceMirrors,
} from "../src/mirror/poll";
import { crmConnections, syncJobs } from "../src/schema";
import { settledWorkspaces } from "../src/watch";
import { A, B, cloneDb, rowId, seededDb } from "./db";

const NOW = Date.parse("2026-12-23T12:00:00.000Z");
const DAY = 24 * 60 * 60_000;
const BOTH = [A.workspaceId, B.workspaceId];

let template: PGlite;
let db: Awaited<ReturnType<typeof cloneDb>>["db"];
let now: number;
/** Every page read, in order: the connection, and the cursor it continued from. */
let read: string[];

beforeAll(async () => {
  template = (await seededDb()).client;
}, 60_000);
afterAll(() => template.close());
beforeEach(async () => {
  ({ db } = await cloneDb(template));
  now = NOW;
  read = [];
});

/** A verified connection, due for a read since `due`. */
async function connect(
  workspaceId: string,
  name: string,
  due: number,
  change: Partial<typeof crmConnections.$inferInsert> = {},
): Promise<string> {
  const [row] = await db
    .insert(crmConnections)
    .values({
      workspaceId,
      provider: "twenty",
      authType: "service_key",
      accountId: name,
      accountName: name,
      apiBase: "https://fixture.test",
      ciphertext: new Uint8Array(),
      iv: new Uint8Array(),
      wrappedDek: new Uint8Array(),
      dekIv: new Uint8Array(),
      cachedSchema: {} as CrmSchema,
      fieldMapping: {} as SyncConnection["mapping"],
      mirrorDueAt: new Date(due),
      ...change,
    })
    .returning({ id: crmConnections.id });
  if (!row) throw new Error("no connection");
  return row.id;
}

/** Each CRM has some pages to read, a second each; null is a CRM that doesn't answer. */
function crms(pages: Readonly<Record<string, number | null>>): MirrorPollOptions {
  return {
    db,
    now: () => new Date(now),
    connect: ({ id, accountId, apiBase }): CrmContext => ({
      connection: { id, accountId, apiBase },
      fetch: async () => {
        throw new Error("the adapter reads the account's name alone");
      },
    }),
    adapter: {
      async changes(cursor, { connection: { accountId } }) {
        now += 1_000;
        read.push(`${accountId} ${cursor ?? "start"}`);
        const left = pages[accountId ?? ""];
        if (left == null) throw new Error("no answer");
        const page = Number(cursor ?? 0) + 1;
        return { changes: [], cursor: String(page), more: page < left };
      },
    },
  };
}

describe("reading the CRMs of the workspaces in use", () => {
  it("reads all that somebody missed in a day, and nobody else's", async () => {
    await connect(A.workspaceId, "back", NOW - DAY);
    await connect(B.workspaceId, "away", NOW - 30 * DAY);
    const options = crms({ back: 3, away: 3 });
    await pollWorkspaceMirrors([A.workspaceId], new Date(NOW + 45_000), options);
    expect(read).toEqual(["back start", "back 1", "back 2"]);
    // Read again only once its five minutes are over.
    await pollWorkspaceMirrors([A.workspaceId], new Date(now + 45_000), options);
    now += MIRROR_INTERVAL_MS;
    await pollWorkspaceMirrors([A.workspaceId], new Date(now + 45_000), options);
    expect(read.slice(3)).toEqual(["back 3"]);
  });

  it("takes turns when there's more than it has time for, a page each at the least", async () => {
    await connect(A.workspaceId, "large", NOW - 3_000);
    await connect(A.workspaceId, "small", NOW - 2_000);
    await connect(B.workspaceId, "other", NOW - 1_000);
    const options = crms({ large: 100, small: 1, other: 100 });
    await pollWorkspaceMirrors(BOTH, new Date(NOW + 4_000), options);
    expect(read).toEqual(["large start", "small start", "other start", "large 1", "other 1"]);
    await pollWorkspaceMirrors(BOTH, new Date(now), options);
    expect(read.slice(5)).toEqual(["large 2", "other 2"]);
  });

  it("finds the same connections due as migration 0024's function", async () => {
    const grant = { authType: "oauth_user", provider: "hubspot", grantOwnerId: A.userId } as const;
    await connect(A.workspaceId, "due", NOW - 2);
    await connect(A.workspaceId, "due now", NOW, { provider: "attio" });
    await connect(A.workspaceId, "later", NOW + 1);
    await connect(A.workspaceId, "unverified", NOW - 1, { accountId: null });
    await connect(A.workspaceId, "no address", NOW - 1, { apiBase: null });
    await connect(A.workspaceId, "no schema", NOW - 1, { cachedSchema: null });
    await connect(A.workspaceId, "no mapping", NOW - 1, { fieldMapping: null });
    await connect(A.workspaceId, "gone", NOW - 1, { status: "disconnected" });
    await connect(A.workspaceId, "a person's own", NOW - 1, { ...grant, grantActorId: "42" });
    const mirrorLeaseUntil = new Date(NOW + 60_000);
    await connect(A.workspaceId, "being read", NOW - 1, { mirrorLeaseUntil });
    expect(await dueMirrors(db, new Date(NOW), 20)).toHaveLength(2);
    await pollWorkspaceMirrors([A.workspaceId], new Date(NOW), crms({ due: 1, "due now": 1 }));
    expect(read).toEqual(["due start", "due now start"]);
    expect(await dueMirrors(db, new Date(NOW), 20)).toHaveLength(0);
  });
});

describe("what's left to follow up", () => {
  const settled = async () => [...(await settledWorkspaces(db, BOTH, new Date(now)))];
  const job = (state: string) =>
    db
      .update(syncJobs)
      .set({ state })
      .where(eq(syncJobs.id, rowId("a", 8)));

  it("is a workspace's sync jobs, until each has ended", async () => {
    expect(await settled()).toEqual([]);
    await job("syncing");
    expect(await settled()).toEqual([]);
    for (const state of ["synced", "failed", "conflicted", "canceled"]) {
      await job(state);
      expect(await settled(), state).toEqual([A.workspaceId]);
    }
  });

  it("is a CRM's records too, while there are more to read", async () => {
    await job("synced");
    await connect(A.workspaceId, "import", NOW);
    expect(await settled()).toEqual([]);
    const options = crms({ import: 3 });
    await pollWorkspaceMirrors([A.workspaceId], new Date(NOW), options);
    expect(await settled()).toEqual([]);
    await pollWorkspaceMirrors([A.workspaceId], new Date(now + 45_000), options);
    expect(read).toEqual(["import start", "import 1", "import 2"]);
    expect(await settled()).toEqual([A.workspaceId]);
  });

  it("isn't a CRM that doesn't answer: that waits for somebody to be there", async () => {
    await job("synced");
    await connect(A.workspaceId, "down", NOW);
    await pollWorkspaceMirrors([A.workspaceId], new Date(NOW + 45_000), crms({ down: null }));
    expect(read).toEqual(["down start"]);
    expect(await settled()).toEqual([A.workspaceId]);
  });
});
