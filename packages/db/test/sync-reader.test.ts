import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { syncJobs } from "../src/schema";
import { postgresSyncIO } from "../src/sync-store";
import { A, B, rowId, seededDb } from "./db";

describe("the sync loader's transaction", () => {
  let fixture: Awaited<ReturnType<typeof seededDb>>;
  beforeAll(async () => {
    fixture = await seededDb();
  }, 60_000);
  afterAll(async () => {
    await fixture.client.close();
  });

  it("exposes only the two lookups and its workspace's job header", async () => {
    const io = postgresSyncIO({ db: () => fixture.db, signer: async () => null });
    await io.read(A.workspaceId, async (reader) => {
      expect(Object.keys(reader).sort()).toEqual(["job", "sessionOf"]);
      expect(await reader.job(rowId("a", 8))).toEqual({
        proposalId: rowId("a", 7),
        provider: "hubspot",
        connectionId: null,
        attempt: 1,
        state: "pending",
        errorKind: null,
        notBefore: "2026-11-10T19:16:30.000Z",
      });
      expect(await reader.sessionOf(rowId("a", 7))).toEqual({
        sessionId: rowId("a", 4),
        userId: A.userId,
      });
      expect(await reader.job(rowId("b", 8))).toBeNull();
      expect(await reader.sessionOf(rowId("b", 7))).toBeNull();
    });
  });

  it("Postgres rejects an UPDATE in the actual loader transaction and permits the next writer", async () => {
    const { db } = fixture;
    const io = postgresSyncIO({ db: () => db, signer: async () => null });
    const begin = db.transaction.bind(db);
    // Instrument the real transaction below the reader's deliberately query-only interface.
    // Use a same-workspace row the ordinary tenant role has UPDATE permission on.
    const spy = vi.spyOn(db, "transaction").mockImplementationOnce((work, options) =>
      begin(async (tx) => {
        const result = await work(tx);
        await tx
          .update(syncJobs)
          .set({ state: "syncing" })
          .where(eq(syncJobs.id, rowId("b", 8)));
        return result;
      }, options),
    );
    try {
      await expect(
        io.read(B.workspaceId, (reader) => reader.job(rowId("b", 8))),
      ).rejects.toMatchObject({ cause: { code: "25006" } });
    } finally {
      spy.mockRestore();
    }
    expect((await io.read(B.workspaceId, (reader) => reader.job(rowId("b", 8))))?.state).toBe(
      "pending",
    );
    expect(
      await io.withTenant(B, (store) =>
        store.updateJob(rowId("b", 8), { state: "syncing" }, { states: ["pending"], attempt: 1 }),
      ),
    ).toBe(true);
    expect((await io.read(B.workspaceId, (reader) => reader.job(rowId("b", 8))))?.state).toBe(
      "syncing",
    );
  });
});
