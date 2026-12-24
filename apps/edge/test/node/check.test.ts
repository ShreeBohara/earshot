// One check of the watch against Postgres (docs/adr/0075): the edge Worker's own `checkWorkspaces`
// on PGlite with every migration, over two workspaces that each have a job whose start was lost and
// a CRM with changes to read. Only the Workflow and the CRMs are faked.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { CrmSchema } from "@earshot/crm";
import type { SyncConnection, SyncParams } from "@earshot/crm/outbox";
import { postgresSyncIO, schema } from "@earshot/db";
import { loadAuditSigningKey } from "@earshot/keys/server";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { vector } from "@electric-sql/pglite-pgvector";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, expect, it } from "vitest";
import { type CheckDeps, checkWorkspaces } from "../../src/sync/check";

const packageDb = new URL("../../../../packages/db/", import.meta.url);
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

let client: PGlite;
let db: ReturnType<typeof drizzle<typeof schema>>;
let deps: CheckDeps;
/** The jobs each check started, the workspaces whose CRM it read, and what it logged as an error. */
let started: SyncParams[] = [];
let read: string[] = [];
let errors: unknown[] = [];

beforeAll(async () => {
  client = new PGlite({ extensions: { vector, pg_trgm } });
  db = drizzle({ client, schema });
  await migrate(db, { migrationsFolder: fileURLToPath(new URL("migrations", packageDb)) });
  // Both workspaces, each with an approved card whose job has been waiting for its start since
  // November.
  await client.exec(readFileSync(new URL("test/fixtures/two-workspaces.sql", packageDb), "utf8"));
  for (const workspaceId of [A, B]) {
    await db.insert(schema.crmConnections).values({
      workspaceId,
      provider: "twenty",
      authType: "service_key",
      accountId: "fixture",
      apiBase: "https://fixture.test",
      ciphertext: new Uint8Array(),
      iv: new Uint8Array(),
      wrappedDek: new Uint8Array(),
      dekIv: new Uint8Array(),
      cachedSchema: {} as CrmSchema,
      fieldMapping: {} as SyncConnection["mapping"],
    });
  }
  const signing = await loadAuditSigningKey({}, { development: true });
  if (signing.status !== "development") throw new Error("no development signing key");
  deps = {
    db,
    io: postgresSyncIO({ db: () => db, signer: async () => signing.signer }),
    instances: {
      status: async () => "missing",
      start: async (jobs) => {
        started.push(...jobs);
        return { started: jobs.length, existing: 0, failed: 0 };
      },
    },
    connect: ({ id, accountId, apiBase, workspaceId }) => ({
      connection: { id, accountId, apiBase },
      fetch: async () => {
        read.push(workspaceId ?? "");
        return new Response("down for maintenance", { status: 503 });
      },
    }),
    log: { info: () => {}, warn: () => {}, error: (...line) => errors.push(line) },
  };
}, 60_000);

afterAll(() => client.close());

const reset = () => {
  started = [];
  read = [];
  errors = [];
};

it("starts lost jobs in every workspace, and reads the CRMs of the ones in use alone", async () => {
  reset();
  // A's job was started just now, and hasn't ended yet.
  expect(await checkWorkspaces([A], deps)).toEqual(new Set());
  expect(started.map((job) => job.workspaceId).sort()).toEqual([A, B]);
  expect(new Set(read)).toEqual(new Set([A]));
  expect(errors).toEqual([]);

  // Once it has, nothing is left: a CRM that doesn't answer waits for its next turn.
  await db
    .update(schema.syncJobs)
    .set({ state: "synced" })
    .where(eq(schema.syncJobs.workspaceId, A));
  reset();
  expect(await checkWorkspaces([A], deps)).toEqual(new Set([A]));
  expect(started.map((job) => job.workspaceId)).toEqual([B]);
  expect(read).toEqual([]);
});

it("reads the CRMs even when the sweep fails, and says what failed", async () => {
  reset();
  const io = { ...deps.io, signer: () => Promise.reject(new TypeError("no key service")) };
  expect(await checkWorkspaces([B], { ...deps, io })).toEqual(new Set());
  expect(new Set(read)).toEqual(new Set([B]));
  expect(errors).toEqual([["sync sweep failed", { cause: "TypeError" }]]);
});
