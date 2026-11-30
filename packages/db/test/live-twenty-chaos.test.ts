import { createHash, randomUUID } from "node:crypto";
import { appendFile } from "node:fs/promises";
import { canonicalJson } from "@earshot/core";
import {
  type CrmContext,
  defaultMapping,
  hasActivityLine,
  idempotencyKey,
  marker,
} from "@earshot/crm";
import { localSteps, runSyncJob, type SyncConnection, type SyncParams } from "@earshot/crm/outbox";
import { debriefDrafts, type FixtureProposal, liveTwentyContext } from "@earshot/crm/testing";
import { TWENTY_ADAPTER, twentyRecordId } from "@earshot/crm/twenty";
import { NO_EVENTS } from "@earshot/events";
import { loadAuditSigningKey } from "@earshot/keys/server";
import { expect, test } from "vitest";
import { loopbackOrigin } from "../../crm/scripts/twenty/bootstrap";
import { appendEvents } from "../src/event-store";
import { rebuildProjections } from "../src/projections";
import { crmConnections, crmEntities, syncJobs } from "../src/schema";
import { insertSealSyncJobs, postgresSyncIO } from "../src/sync-store";
import { withTenant } from "../src/tenant";
import { A, migratedDb } from "./db";
import { startTwentyFaultProxy, type TwentyFault } from "./fixtures/twenty-fault-proxy";
import { createTenant } from "./tenants";

const origin = process.env.EARSHOT_TWENTY_TEST_ORIGIN;
const key = process.env.EARSHOT_TWENTY_TEST_KEY;
const JOBS = 200;
const PER_SESSION = 4;
const TABLES = {
  notes: "id title bodyV2 { markdown }",
  tasks: "id title bodyV2 { markdown }",
  noteTargets: "id noteId targetCompanyId",
  taskTargets: "id taskId targetCompanyId",
};
type Table = keyof typeof TABLES;
interface RawRow {
  id: string;
  title?: string;
  bodyV2?: { markdown?: string };
  noteId?: string;
  taskId?: string;
  targetCompanyId?: string;
}

/** Read all rows independently of the adapter's lookup by ID; a second row under another ID also counts. */
async function scan(ctx: CrmContext, table: Table): Promise<RawRow[]> {
  const rows: RawRow[] = [];
  let after: string | null = null;
  const visited = new Set<string>();
  for (;;) {
    const query = `query G2($after:String){ ${table}(first:75,after:$after){edges{node{${TABLES[table]}}} pageInfo{hasNextPage endCursor}}}`;
    const res = await ctx.fetch(
      new Request(`${ctx.connection.apiBase}/graphql`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query, variables: { after } }),
        redirect: "error",
      }),
      { kind: "read" },
    );
    const json = (await res.json()) as {
      data?: Partial<
        Record<
          Table,
          {
            edges: { node: RawRow }[];
            pageInfo: { hasNextPage: boolean; endCursor: string | null };
          }
        >
      >;
      errors?: { message: string }[];
    };
    const list = json.data?.[table];
    if (!res.ok || json.errors?.length || !list)
      throw new Error(`Twenty G2 could not read ${table} (HTTP ${res.status})`);
    rows.push(...list.edges.map((e) => e.node));
    if (!list.pageInfo.hasNextPage) return rows;
    after = list.pageInfo.endCursor;
    if (!after || visited.has(after)) throw new Error("Twenty G2 cursor did not advance");
    visited.add(after);
  }
}

interface Expected {
  activity: "notes" | "tasks";
  title: string;
  marker: string;
  id: string;
  linkId: string;
  proposalId: string;
}

async function gate(origin: string, key: string) {
  const raw = liveTwentyContext({ url: origin, key });
  const ctx: CrmContext = {
    ...raw,
    fetch(request, cost) {
      if (new URL(request.url).origin !== origin)
        throw new Error("Unexpected Twenty fixture origin");
      return raw.fetch(new Request(request, { redirect: "error" }), cost);
    },
  };
  const account = await TWENTY_ADAPTER.verify(ctx);
  if (account.accountName !== "Earshot conformance fixture")
    throw new Error("G2 requires the disposable bootstrap workspace");
  const schema = await TWENTY_ADAPTER.schema(ctx);
  const mapping = defaultMapping(schema, TWENTY_ADAPTER.capabilities);
  const startedAt = new Date(Date.now() - 300_000);
  const connection: SyncConnection = {
    configuredAt: startedAt.toISOString(),
    id: randomUUID(),
    status: "active",
    provider: "twenty",
    accountId: account.accountId,
    apiBase: origin,
    schema,
    mapping: {
      version: 1,
      sha256: createHash("sha256").update(canonicalJson(mapping)).digest("hex"),
      mapping,
    },
  };
  const name = `G2 company ${randomUUID()}`;
  const company = await ctx.fetch(
    new Request(`${origin}/rest/companies`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
      redirect: "error",
    }),
    { kind: "write" },
  );
  if (!company.ok) throw new Error(`G2 fixture company creation failed (${company.status})`);
  const { data } = (await company.json()) as { data: Record<string, { id: string }> };
  const companyId = Object.values(data)[0]?.id;
  if (!companyId) throw new Error("G2 fixture company lacks an ID");
  const tables = Object.keys(TABLES) as Table[];
  const before = new Map<Table, Set<string>>();
  for (const table of tables) before.set(table, new Set((await scan(ctx, table)).map((r) => r.id)));

  const { db, client } = await migratedDb();
  const proxy = await startTwentyFaultProxy(ctx);
  try {
    const signing = await loadAuditSigningKey({}, { development: true });
    if (signing.status !== "development") throw new Error("Expected disposable development signer");
    const sessions = Array.from({ length: JOBS / PER_SESSION }, () => randomUUID());
    await createTenant(db, A, sessions);
    await db.insert(crmConnections).values({
      id: connection.id,
      workspaceId: A.workspaceId,
      provider: "twenty",
      authType: "service_key",
      createdAt: startedAt,
      ciphertext: new Uint8Array(16),
      iv: new Uint8Array(12),
      wrappedDek: new Uint8Array(16),
      dekIv: new Uint8Array(12),
    });
    const entityId = randomUUID();
    await db.insert(crmEntities).values({
      id: entityId,
      workspaceId: A.workspaceId,
      connectionId: connection.id,
      kind: "company",
      externalId: companyId,
      updatedAt: startedAt,
      name,
    });
    const target = { entityId, kind: "company" as const, name };
    const syncStore = {
      connections: async (_tx: unknown, id: string) => (id === connection.id ? connection : null),
    };
    const io = postgresSyncIO({
      db: () => db,
      signer: async () => signing.signer,
      adapters: { twenty: TWENTY_ADAPTER },
      ...syncStore,
      connect: () => proxy.ctx,
    });
    const expected: Expected[] = [];
    const jobs: SyncParams[] = [];
    const modes: TwentyFault[] = ["loseReply", "repeat", "rateLimit"];
    const planned = { loseReply: 0, repeat: 0, rateLimit: 0 };
    for (const sessionId of sessions) {
      const proposals: FixtureProposal[] = [];
      for (let p = 0; p < PER_SESSION; p++) {
        const n = expected.length;
        const proposalId = randomUUID(),
          reviewId = randomUUID();
        const title = `G2 ${sessionId} ${p}`;
        const activity = n % 2 === 0 ? "notes" : "tasks";
        proposals.push({
          proposalId,
          reviewId,
          type: activity === "notes" ? "note" : "task",
          target,
          fields: activity === "notes" ? { body: title } : { title },
        });
        const syncKey = await idempotencyKey(proposalId, reviewId);
        const bodyMarker = await marker(syncKey, 0);
        const id = twentyRecordId(bodyMarker),
          linkId = twentyRecordId(await marker(syncKey, 1));
        expected.push({ activity, title, marker: bodyMarker, id, linkId, proposalId });
        for (const [index, writeId] of [id, linkId].entries()) {
          const mode = modes[(n + index) % modes.length] as TwentyFault;
          proxy.faults.set(writeId, mode);
          planned[mode]++;
        }
      }
      const params = await withTenant(db, A, async (tx) => {
        await appendEvents(
          tx,
          sessionId,
          NO_EVENTS,
          debriefDrafts({ sessionId, userId: A.userId, startedAt, proposals }, randomUUID),
        );
        await rebuildProjections(tx, sessionId);
        return insertSealSyncJobs(tx, A.workspaceId, sessionId, syncStore);
      });
      jobs.push(...params);
    }
    expect(jobs).toHaveLength(JOBS);
    expect(new Set(jobs.map((j) => j.jobId)).size).toBe(JOBS);
    const resultCounts: Record<string, number> = {};
    for (let offset = 0; offset < jobs.length; offset += 4) {
      const results = await Promise.all(
        jobs
          .slice(offset, offset + 4)
          .map((job) => runSyncJob(job, localSteps({ maxRetries: 5, maxDelayMs: 0 }), io)),
      );
      for (const r of results) resultCounts[r.outcome] = (resultCounts[r.outcome] ?? 0) + 1;
    }
    console.info(
      "Twenty G2 results",
      JSON.stringify({ jobs: jobs.length, results: resultCounts, faults: proxy.applied }),
    );
    expect(resultCounts).toEqual({ synced: JOBS });
    expect(proxy.faults.size).toBe(0);
    expect(proxy.applied).toEqual(planned);
    const stored = await withTenant(db, A, (tx) => tx.select().from(syncJobs));
    expect(stored).toHaveLength(JOBS);
    const byProposal = new Map(stored.map((j) => [j.proposalId, j]));
    const rows = new Map<Table, Map<string, RawRow>>();
    for (const table of tables) {
      const added = (await scan(ctx, table)).filter((r) => !before.get(table)?.has(r.id));
      expect(added.length, `new ${table} count`).toBe(JOBS / 2);
      rows.set(table, new Map(added.map((r) => [r.id, r])));
    }
    for (const e of expected) {
      const object = e.activity === "notes" ? "note" : "task";
      const job = byProposal.get(e.proposalId);
      expect(job?.state).toBe("synced");
      expect(job?.records).toMatchObject([{ ref: { id: e.id, object } }]);
      const record = rows.get(e.activity)?.get(e.id);
      expect(record?.title).toBe(e.title);
      expect(hasActivityLine(record?.bodyV2?.markdown ?? "", e.marker)).toBe(true);
      expect(
        rows.get(object === "note" ? "noteTargets" : "taskTargets")?.get(e.linkId),
      ).toMatchObject({
        [object === "note" ? "noteId" : "taskId"]: e.id,
        targetCompanyId: companyId,
      });
    }
    const noteCount = rows.get("notes")?.size ?? 0;
    const taskCount = rows.get("tasks")?.size ?? 0;
    const associationCount =
      (rows.get("noteTargets")?.size ?? 0) + (rows.get("taskTargets")?.size ?? 0);
    const report = [
      "### Twenty fault-injection gate",
      "",
      `Synced ${resultCounts.synced} of ${jobs.length} jobs. Twenty contained ${noteCount} new notes, ${taskCount} new tasks and ${associationCount} new company associations. Every expected ID and relationship matched; zero duplicates or missing writes.`,
      "",
      `Injected ${proxy.applied.loseReply} lost replies, ${proxy.applied.repeat} repeated requests and ${proxy.applied.rateLimit} rate limits.`,
      "",
    ].join("\n");
    process.stdout.write(`${report}\n`);
    const summary = process.env.GITHUB_STEP_SUMMARY;
    if (summary) await appendFile(summary, report);
  } finally {
    await proxy.close();
    await client.close();
  }
}

if (origin === undefined && key === undefined) {
  test.skip("G2 sends 200 approved jobs through fault injection to a disposable Twenty", () => {});
} else {
  if (!origin || !key)
    throw new Error("G2 needs both the loopback fixture origin and its bootstrap key");
  const localOrigin = loopbackOrigin(origin);
  test(
    "G2 sends 200 approved jobs through fault injection to a disposable Twenty",
    () => gate(localOrigin, key),
    15 * 60_000,
  );
}
