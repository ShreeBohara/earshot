// The development runner (Phase 6 WP3): under zero-setup `next dev`, the web app runs a sync job in
// process after the commit that made it, on the same orchestration and Postgres world as the edge
// Worker's SyncWorkflow. Here on PGlite with every migration, the demo CRM, and the demo adapter:
// a demo approval synced end to end, and a second start of the same job run once.
import { uuidv7 } from "@earshot/core";
import { approvalPayload, debriefDrafts, type FixtureProposal } from "@earshot/crm/testing";
import {
  appendEvents,
  loadDemoCrm,
  readEvents,
  rebuildProjections,
  schema,
  withTenant,
  writeSessionReviews,
} from "@earshot/db";
import { defaultProjections, NO_EVENTS, replay } from "@earshot/events";
import { type AuditSigner, loadAuditSigningKey } from "@earshot/keys/server";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runSyncInProcess } from "@/lib/sync/dev-runner";
import { cloneDb, memoryLogger, migratedTemplate, type TestDb } from "./support/harness";

const TENANT = { userId: "user-dev", workspaceId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" };

let template: PGlite;
let db: TestDb;
let signer: AuditSigner;

beforeAll(async () => {
  template = await migratedTemplate();
  const state = await loadAuditSigningKey({}, { development: true });
  if (state.status !== "development") throw new Error("no development key");
  signer = state.signer;
});

beforeEach(async () => {
  db = await cloneDb(template);
  await db
    .insert(schema.user)
    .values({ id: TENANT.userId, name: "Dev", email: "dev@example.test" });
  await db.insert(schema.workspaces).values({ id: TENANT.workspaceId, name: "Dev's" });
  await db.insert(schema.workspaceMembers).values({ ...TENANT, role: "owner" });
  await withTenant(db, TENANT, (tx) => loadDemoCrm(tx));
});

afterEach(async () => {
  await db.$client.close();
});

describe("the development runner", () => {
  it("syncs a demo approval end to end, in process, once", async () => {
    const [deal] = await db
      .select({ id: schema.crmEntities.id, name: schema.crmEntities.name })
      .from(schema.crmEntities)
      .where(eq(schema.crmEntities.externalId, "demo:deal_001"));
    if (!deal) throw new Error("no demo deal");
    const sessionId = uuidv7();
    await db
      .insert(schema.sessions)
      .values({ id: sessionId, ...TENANT, mode: "debrief", engine: "cascaded" });
    const proposal: FixtureProposal = {
      proposalId: uuidv7(),
      reviewId: uuidv7(),
      type: "note",
      fields: { body: "Security review before legal signs." },
      target: { entityId: deal.id, kind: "deal", name: deal.name },
      decision: null,
    };
    const startedAt = new Date(Date.now() - 10 * 60_000);
    await withTenant(db, TENANT, async (tx) => {
      await appendEvents(
        tx,
        sessionId,
        NO_EVENTS,
        debriefDrafts(
          { sessionId, userId: TENANT.userId, startedAt, proposals: [proposal] },
          uuidv7,
        ),
      );
      await rebuildProjections(tx, sessionId);
    });
    // The inbox's approval, through the review route's writer: its job, in its transaction.
    const now = new Date();
    const outcome = await withTenant(db, TENANT, (tx) =>
      writeSessionReviews(
        tx,
        sessionId,
        {
          reviews: [
            approvalPayload({ ...proposal, decision: "approved" }, TENANT.userId, now, {
              surface: "inbox",
            }),
          ],
          snoozes: [],
        },
        { signer, now, newId: uuidv7 },
      ),
    );
    if (!outcome.ok) throw new Error("the approval was refused");
    expect(outcome.jobs).toHaveLength(1);

    const log = memoryLogger();
    const waits: number[] = [];
    const options = {
      db,
      log,
      signer: async () => signer,
      // The window's 30 s pass at once here; `next dev` waits them out.
      sleep: async (ms: number) => {
        waits.push(ms);
      },
    };
    await Promise.all([
      runSyncInProcess(outcome.jobs, options),
      runSyncInProcess(outcome.jobs, options),
    ]);

    expect(waits.some((ms) => ms > 25_000)).toBe(true);
    const [job] = await db.select().from(schema.syncJobs);
    expect(job).toMatchObject({ state: "synced", attempt: 1 });
    expect(await db.select().from(schema.crmDemoActivities)).toHaveLength(1);
    const events = await withTenant(db, TENANT, (tx) => readEvents(tx, sessionId));
    const { proposals } = replay(events, defaultProjections);
    expect(proposals[0]).toMatchObject({ status: "synced", sync: { state: "synced" } });
    expect(events.filter((event) => event.type === "proposal.sync_started")).toHaveLength(1);
    expect(log.lines.some((line) => line.includes("sync ran in process"))).toBe(true);
  });
});
