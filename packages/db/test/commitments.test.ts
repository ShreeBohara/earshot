// The commitment ledger's projection and the rep's state on it (Phase 7 WP4, docs/adr/0059):
// every branch of the rule in src/commitments.ts, replayed twice; the rep's changes, audited;
// row-level security; and the kept rate.
import { NO_EVENTS } from "@earshot/events";
import {
  draft,
  type EventBody,
  proposalV2,
  reopen,
  reviewV2,
  SESSION_ID,
  started,
  synced,
  syncStarted,
  tsFor,
  utterance,
  uuid,
} from "@earshot/events/testing";
import type { PGlite } from "@electric-sql/pglite";
import { asc, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  type CommitmentChange,
  commitmentValues,
  daysBefore,
  isoDate,
  keptRates,
  updateCommitment,
} from "../src/commitments";
import { appendEvents } from "../src/event-store";
import { rebuildProjections } from "../src/projections";
import {
  auditLog,
  commitments,
  crmEntities,
  proposals,
  sessions,
  user,
  workspaceMembers,
} from "../src/schema";
import { withTenant } from "../src/tenant";
import { A, B, cloneDb, migratedDb } from "./db";
import { createTenant } from "./tenants";

type Db = Awaited<ReturnType<typeof migratedDb>>["db"];

/** The record the builders' linker names, in A's mirror. */
const LINKED = uuid(6001);
/** Another rep in A's workspace, with a debrief of their own. */
const A2 = { userId: "user-a2", workspaceId: A.workspaceId };
const A2_SESSION = uuid(0xa2a2);
const B_SESSION = uuid(0xbbbb);

let template: PGlite;
const opened: PGlite[] = [];

beforeAll(async () => {
  const { client, db } = await migratedDb();
  await createTenant(db, A, [SESSION_ID]);
  await createTenant(db, B, [B_SESSION]);
  await db.insert(user).values({ id: A2.userId, name: "User A2", email: "a2@example.test" });
  await db.insert(workspaceMembers).values({ workspaceId: A.workspaceId, userId: A2.userId });
  await db.insert(sessions).values({
    id: A2_SESSION,
    workspaceId: A.workspaceId,
    userId: A2.userId,
    mode: "debrief",
    engine: "cascaded",
  });
  await db.insert(crmEntities).values({
    id: LINKED,
    workspaceId: A.workspaceId,
    kind: "company",
    externalId: "c-akme",
    name: "Acme Dynamics",
  });
  template = client;
});

afterEach(async () => {
  await Promise.all(opened.splice(0).map((client) => client.close()));
});

afterAll(async () => {
  await template.close();
});

async function fresh(): Promise<Db> {
  const copy = await cloneDb(template);
  opened.push(copy.client);
  return copy.db;
}

/** The rep's turn, utterance `uuid(2001)`: what the proposals quote. */
const TURN = "I'll send Dana the security questionnaire by Friday.";

function quote(words: string) {
  const at = TURN.indexOf(words);
  if (at < 0) throw new Error(`"${words}" isn't in the turn`);
  return {
    utteranceId: uuid(2001),
    span: [at, at + words.length],
    audioMs: [1000 + at * 10, 1000 + (at + words.length) * 10],
    confidence: 0.9,
  };
}

/**
 * Commitment proposal `uuid(3000 + n)` from the turn, linked to `LINKED` by sound; `payload`
 * overrides any of it (`supersedes` makes a correction).
 */
function commitment(n: number, payload: Record<string, unknown> = {}): EventBody {
  return proposalV2(
    n,
    {},
    {
      type: "commitment",
      fields: {
        text: {
          value: "Send the security questionnaire",
          evidence: quote("send Dana the security questionnaire"),
        },
        counterpart: { value: "Dana", evidence: quote("Dana") },
        dueDate: { value: "2026-11-13", evidence: quote("by Friday") },
      },
      riskFlags: [],
      ...payload,
    },
  );
}

/** The debrief so far: started, the turn said, commitment 1 proposed. */
const opening = [draft(1, started()), draft(2, utterance(1, TURN)), draft(3, commitment(1))];

const flush = (db: Db, expectedLastSeq: number, batch: Parameters<typeof appendEvents>[3]) =>
  withTenant(db, A, async (tx) => {
    await appendEvents(tx, SESSION_ID, expectedLastSeq, batch);
    return rebuildProjections(tx, SESSION_ID);
  });

const rebuild = (db: Db) => withTenant(db, A, (tx) => rebuildProjections(tx, SESSION_ID));

/** When the tests' rep acts: the morning after the debrief. */
const NOW = new Date("2026-11-11T09:00:00.000Z");

const change = (db: Db, id: string, to: CommitmentChange, tenant = A) =>
  withTenant(db, tenant, (tx) =>
    updateCommitment(tx, { id, userId: tenant.userId, change: to, now: NOW }),
  );

/** The session's rows, read as the owner, oldest proposal first. */
const rowsOf = (db: Db, sessionId = SESSION_ID) =>
  db
    .select()
    .from(commitments)
    .where(eq(commitments.sessionId, sessionId))
    .orderBy(asc(commitments.proposalId));

async function only(db: Db) {
  const rows = await rowsOf(db);
  expect(rows).toHaveLength(1);
  return rows[0] as (typeof rows)[number];
}

/** Rebuilding again changes nothing: the rows replay to themselves. */
async function expectReplayStable(db: Db) {
  const before = await rowsOf(db);
  await rebuild(db);
  await rebuild(db);
  expect(await rowsOf(db)).toEqual(before);
}

describe("the projection of accepted commitment proposals", () => {
  it("files nothing for a proposal no one has accepted", async () => {
    const db = await fresh();
    await flush(db, NO_EVENTS, opening);
    expect(await rowsOf(db)).toEqual([]);
  });

  it("files an approved proposal: the log's values, the record, the turn's time, and open", async () => {
    const db = await fresh();
    await flush(db, NO_EVENTS, [...opening, draft(4, reviewV2(1))]);
    expect(await only(db)).toMatchObject({
      workspaceId: A.workspaceId,
      sessionId: SESSION_ID,
      proposalId: uuid(3001),
      text: "Send the security questionnaire",
      counterpart: "Dana",
      dueDate: "2026-11-13",
      owner: "rep",
      ownerSource: "said",
      entityId: LINKED,
      saidAt: new Date(tsFor(2)),
      status: "open",
      backed: true,
      statusChangedAt: null,
      statusChangedBy: null,
      createdAt: new Date(tsFor(4)),
      updatedAt: new Date(tsFor(4)),
      evidence: [
        { field: "text", ...pick(quote("send Dana the security questionnaire")) },
        { field: "counterpart", ...pick(quote("Dana")) },
        { field: "dueDate", ...pick(quote("by Friday")) },
      ],
    });
    await expectReplayStable(db);
  });

  it("files an edited proposal with the reviewer's values", async () => {
    const db = await fresh();
    const editDiff = {
      text: { before: "Send the security questionnaire", after: "Send the SOC 2 questionnaire" },
      dueDate: { before: "2026-11-13", after: "2026-11-16" },
    };
    await flush(db, NO_EVENTS, [...opening, draft(4, reviewV2(1, "edited", { editDiff }))]);
    expect(await only(db)).toMatchObject({
      text: "Send the SOC 2 questionnaire",
      counterpart: "Dana",
      dueDate: "2026-11-16",
    });
    await expectReplayStable(db);
  });

  it("files approvals by a policy and in a batch, and keeps them once synced", async () => {
    const db = await fresh();
    await flush(db, NO_EVENTS, [
      ...opening,
      draft(4, commitment(2)),
      draft(5, reviewV2(1, "approved", { mode: "batch", batchId: uuid(8701) })),
      draft(
        6,
        reviewV2(2, "approved", {
          mode: "policy",
          policy: { id: uuid(8801), version: 1, rule: "commitments" },
          by: { userId: A.userId, auth: null },
          input: "none",
          surface: "session",
          timing: { decisionMs: 0, handlingMs: 0 },
        }),
      ),
      draft(7, syncStarted(1)),
      draft(8, synced(1)),
    ]);
    const rows = await rowsOf(db);
    expect(rows.map((row) => [row.proposalId, row.status, row.backed])).toEqual([
      [uuid(3001), "open", true],
      [uuid(3002), "open", true],
    ]);
    await expectReplayStable(db);
  });

  it("removes the row when the approval is undone and the rep never changed it", async () => {
    const db = await fresh();
    await flush(db, NO_EVENTS, [...opening, draft(4, reviewV2(1))]);
    expect(await rowsOf(db)).toHaveLength(1);
    await flush(db, 3, [draft(5, reopen(1, uuid(7001)))]);
    expect(await rowsOf(db)).toEqual([]);
    await expectReplayStable(db);
  });

  it("keeps a row the rep marked when its approval is undone, as no longer backed", async () => {
    const db = await fresh();
    await flush(db, NO_EVENTS, [...opening, draft(4, reviewV2(1))]);
    const { id } = await only(db);
    expect(await change(db, id, { status: "kept" })).toMatchObject({ changed: true });
    await flush(db, 3, [draft(5, reopen(1, uuid(7001)))]);
    expect(await only(db)).toMatchObject({
      id,
      status: "kept",
      backed: false,
      statusChangedAt: NOW,
      statusChangedBy: A.userId,
      updatedAt: NOW,
    });
    await expectReplayStable(db);

    // Approved again: backed again, the rep's status as it was.
    await flush(db, 4, [draft(6, reviewV2(1, "approved", { reviewId: uuid(7201) }))]);
    expect(await only(db)).toMatchObject({ id, status: "kept", backed: true, updatedAt: NOW });
    await expectReplayStable(db);
  });

  it("keeps a row the rep changed even back to open: any change of theirs holds it", async () => {
    const db = await fresh();
    await flush(db, NO_EVENTS, [...opening, draft(4, reviewV2(1))]);
    const { id } = await only(db);
    await change(db, id, { status: "missed" });
    await change(db, id, { status: "open" });
    await flush(db, 3, [draft(5, reopen(1, uuid(7001)))]);
    expect(await only(db)).toMatchObject({ id, status: "open", backed: false });
  });

  it("files nothing for a rejected proposal, and removes one rejected after an undo", async () => {
    const db = await fresh();
    await flush(db, NO_EVENTS, [
      ...opening,
      draft(4, commitment(2)),
      draft(5, reviewV2(2, "rejected")),
    ]);
    expect(await rowsOf(db)).toEqual([]);
    await flush(db, 4, [
      draft(6, reviewV2(1)),
      draft(7, reopen(1, uuid(7001))),
      draft(8, reviewV2(1, "rejected", { reviewId: uuid(7301) })),
    ]);
    expect(await rowsOf(db)).toEqual([]);
    await expectReplayStable(db);
  });

  it("replaces a corrected proposal's row with the correction's own, once that's accepted", async () => {
    const db = await fresh();
    await flush(db, NO_EVENTS, [...opening, draft(4, reviewV2(1))]);
    const correction = commitment(2, {
      supersedes: uuid(3001),
      fields: {
        text: {
          value: "Send the security questionnaire",
          evidence: quote("send Dana the security questionnaire"),
        },
        dueDate: { value: "2026-11-12", evidence: quote("by Friday") },
      },
    });
    await flush(db, 3, [draft(5, correction)]);
    // The replaced proposal no longer backs a row, and the correction isn't accepted yet.
    expect(await rowsOf(db)).toEqual([]);
    await flush(db, 4, [draft(6, reviewV2(2))]);
    expect(await only(db)).toMatchObject({
      proposalId: uuid(3002),
      dueDate: "2026-11-12",
      counterpart: null,
      status: "open",
      backed: true,
    });
    await expectReplayStable(db);
  });

  it("keeps a corrected proposal's row the rep marked, next to the correction's", async () => {
    const db = await fresh();
    await flush(db, NO_EVENTS, [...opening, draft(4, reviewV2(1))]);
    const [first] = await rowsOf(db);
    await change(db, first?.id ?? "", { status: "cancelled" });
    await flush(db, 3, [
      draft(5, commitment(2, { supersedes: uuid(3001) })),
      draft(6, reviewV2(2)),
    ]);
    const rows = await rowsOf(db);
    expect(rows.map((row) => [row.proposalId, row.status, row.backed])).toEqual([
      [uuid(3001), "cancelled", false],
      [uuid(3002), "open", true],
    ]);
    // Unbacked when the correction replaced it.
    expect(rows[0]?.updatedAt).toEqual(NOW);
    await expectReplayStable(db);
  });

  it("never overwrites the rep's status, or an owner the rep set, on a later rebuild", async () => {
    const db = await fresh();
    await flush(db, NO_EVENTS, [...opening, draft(4, reviewV2(1))]);
    const { id } = await only(db);
    await change(db, id, { status: "missed" });
    await change(db, id, { owner: "prospect" });
    // More of the debrief, and a fresh rebuild of it.
    await flush(db, 3, [draft(5, utterance(2, "Then we talked pricing."))]);
    expect(await only(db)).toMatchObject({
      status: "missed",
      owner: "prospect",
      ownerSource: "set",
      statusChangedAt: NOW,
    });
    await expectReplayStable(db);
  });

  it("follows the log's values after the rep's change, and only the log's", async () => {
    const db = await fresh();
    await flush(db, NO_EVENTS, [...opening, draft(4, reviewV2(1))]);
    const { id } = await only(db);
    await change(db, id, { status: "kept" });
    const editDiff = { dueDate: { before: "2026-11-13", after: "2026-11-20" } };
    await flush(db, 3, [
      draft(5, reopen(1, uuid(7001))),
      draft(6, reviewV2(1, "edited", { reviewId: uuid(7201), editDiff })),
    ]);
    expect(await only(db)).toMatchObject({
      id,
      dueDate: "2026-11-20",
      status: "kept",
      backed: true,
    });
  });

  it("reads who owns it from the turn: theirs when the prospect promised", async () => {
    const db = await fresh();
    const turn = "Dana said she will send the budget by Friday.";
    const at = turn.indexOf("send the budget");
    const evidence = {
      utteranceId: uuid(2001),
      span: [at, at + 15],
      audioMs: [1200, 1600],
      confidence: 0.9,
    };
    await flush(db, NO_EVENTS, [
      draft(1, started()),
      draft(2, utterance(1, turn)),
      draft(3, commitment(1, { fields: { text: { value: "Send the budget", evidence } } })),
      draft(4, reviewV2(1)),
    ]);
    expect(await only(db)).toMatchObject({
      owner: "prospect",
      ownerSource: "said",
      counterpart: null,
      dueDate: null,
    });
  });

  it("assumes the rep when the words don't say, and leaves a record the mirror lacks unset", async () => {
    const db = await fresh();
    const turn = "Pricing sheet, end of month.";
    const evidence = {
      utteranceId: uuid(2001),
      span: [0, 13],
      audioMs: [1000, 1300],
      confidence: 0.9,
    };
    await flush(db, NO_EVENTS, [
      draft(1, started()),
      draft(2, utterance(1, turn)),
      draft(
        3,
        proposalV2(
          1,
          { entityId: uuid(6002), candidates: [{ entityId: uuid(6002), p: 0.9 }] },
          {
            type: "commitment",
            fields: { text: { value: "Pricing sheet", evidence } },
            riskFlags: [],
          },
        ),
      ),
      draft(4, reviewV2(1)),
    ]);
    expect(await only(db)).toMatchObject({ owner: "rep", ownerSource: "assumed", entityId: null });
  });

  it("files a commitment of a new record with none", async () => {
    const db = await fresh();
    await flush(db, NO_EVENTS, [
      ...opening.slice(0, 2),
      draft(
        3,
        commitment(1, {
          target: {
            decision: "none",
            entityId: null,
            kind: "company",
            basis: null,
            p: null,
            mention: null,
            company: null,
            candidates: [],
          },
        }),
      ),
      draft(4, reviewV2(1)),
    ]);
    expect(await only(db)).toMatchObject({ entityId: null });
  });
});

describe("the rep's changes", () => {
  async function filed(db: Db) {
    await flush(db, NO_EVENTS, [...opening, draft(4, reviewV2(1))]);
    return (await only(db)).id;
  }

  const audited = (db: Db) =>
    db
      .select({ action: auditLog.action, subjectId: auditLog.subjectId, detail: auditLog.detail })
      .from(auditLog)
      .where(eq(auditLog.action, "commitment.updated"))
      .orderBy(asc(auditLog.chainSeq));

  it("sets a status, says when and who, and audits it once with the old and new value", async () => {
    const db = await fresh();
    const id = await filed(db);
    expect(await change(db, id, { status: "kept" })).toEqual({
      changed: true,
      commitment: {
        id,
        status: "kept",
        owner: "rep",
        ownerSource: "said",
        statusChangedAt: NOW.toISOString(),
      },
    });
    expect(await audited(db)).toEqual([
      {
        action: "commitment.updated",
        subjectId: id,
        detail: { field: "status", from: "open", to: "kept" },
      },
    ]);
    // A resend changes nothing and audits nothing.
    expect(await change(db, id, { status: "kept" })).toMatchObject({ changed: false });
    expect(await audited(db)).toHaveLength(1);
  });

  it("sets the owner, which the rep then owns; confirming a read one sets it too, once", async () => {
    const db = await fresh();
    const id = await filed(db);
    expect(await change(db, id, { owner: "rep" })).toMatchObject({
      changed: true,
      commitment: { owner: "rep", ownerSource: "set" },
    });
    expect(await change(db, id, { owner: "rep" })).toMatchObject({ changed: false });
    expect(await change(db, id, { owner: "prospect" })).toMatchObject({ changed: true });
    expect((await audited(db)).map((entry) => entry.detail)).toEqual([
      { field: "owner", from: "rep", to: "rep", fromSource: "said" },
      { field: "owner", from: "rep", to: "prospect" },
    ]);
    expect(await only(db)).toMatchObject({ owner: "prospect", ownerSource: "set", status: "open" });
  });

  it("finds only the rep's own commitments: not another rep's, not another workspace's", async () => {
    const db = await fresh();
    const id = await filed(db);
    expect(await change(db, id, { status: "kept" }, A2)).toBeNull();
    expect(await change(db, id, { status: "kept" }, B)).toBeNull();
    expect(await change(db, uuid(0xdead), { status: "kept" })).toBeNull();
    expect(await change(db, "not-a-uuid", { status: "kept" })).toBeNull();
    expect(await change(db, id.toUpperCase(), { status: "missed" })).toMatchObject({
      changed: true,
    });
    expect(await only(db)).toMatchObject({ status: "missed", statusChangedBy: A.userId });
    expect(await audited(db)).toHaveLength(1);
  });

  it("keeps B out of A's rows, and B's rebuild out of them too", async () => {
    const db = await fresh();
    await filed(db);
    await withTenant(db, B, async (tx) => {
      expect(await tx.select().from(commitments)).toEqual([]);
      await appendEvents(tx, B_SESSION, NO_EVENTS, [draft(1, started())]);
      await rebuildProjections(tx, B_SESSION);
    });
    expect(await rowsOf(db)).toHaveLength(1);
    expect(await withTenant(db, A, (tx) => tx.select().from(commitments))).toHaveLength(1);
  });
});

describe("the kept rate", () => {
  /** Files rows straight into a session, as the owner: `[owner, status, due date]` each. */
  async function file(
    db: Db,
    sessionId: string,
    rows: readonly (readonly [string, string, string | null])[],
    by = A.userId,
  ) {
    for (const [n, [owner, status, dueDate]] of rows.entries()) {
      const proposalId = uuid(0x5000 + n + (sessionId === SESSION_ID ? 0 : 0x100));
      await db.insert(proposals).values({
        id: proposalId,
        workspaceId: A.workspaceId,
        sessionId,
        type: "commitment",
        fields: {},
      });
      await db.insert(commitments).values({
        workspaceId: A.workspaceId,
        sessionId,
        proposalId,
        owner,
        ownerSource: "said",
        text: `Promise ${n}`,
        dueDate,
        status,
        saidAt: new Date("2026-09-01T12:00:00Z"),
        ...(status === "open" ? {} : { statusChangedAt: NOW, statusChangedBy: by }),
      });
    }
  }

  const rates = (db: Db, today: string, tenant = A) =>
    withTenant(db, tenant, (tx) => keptRates(tx, { userId: tenant.userId, today }));

  it("is kept ÷ (kept + missed) per owner, due in the last 90 days, from three of them", async () => {
    const db = await fresh();
    await file(db, SESSION_ID, [
      ["rep", "kept", "2026-12-19"],
      ["rep", "kept", "2026-09-21"],
      ["rep", "missed", "2026-11-02"],
      // Outside the window: 90 days back, and later than today.
      ["rep", "missed", "2026-09-20"],
      ["rep", "missed", "2026-12-20"],
      // Not counted: open, cancelled, no date.
      ["rep", "open", "2026-12-01"],
      ["rep", "cancelled", "2026-12-01"],
      ["rep", "kept", null],
      ["prospect", "kept", "2026-12-01"],
      ["prospect", "missed", "2026-12-02"],
    ]);
    // Another rep's promises in the same workspace aren't this rep's.
    await file(
      db,
      A2_SESSION,
      [
        ["rep", "missed", "2026-12-01"],
        ["rep", "missed", "2026-12-02"],
      ],
      A2.userId,
    );
    expect(await rates(db, "2026-12-19")).toEqual({
      rep: { kept: 2, missed: 1, rate: 2 / 3 },
      prospect: { kept: 1, missed: 1, rate: null },
    });
    expect(await rates(db, "2026-12-19", A2)).toEqual({
      rep: { kept: 0, missed: 2, rate: null },
      prospect: { kept: 0, missed: 0, rate: null },
    });
    expect(await rates(db, "2026-12-19", B)).toEqual({
      rep: { kept: 0, missed: 0, rate: null },
      prospect: { kept: 0, missed: 0, rate: null },
    });
  });

  it("refuses a today that isn't a date", async () => {
    const db = await fresh();
    await expect(rates(db, "2026-02-30")).rejects.toThrow(RangeError);
  });
});

describe("the pure parts", () => {
  it("takes a calendar date that exists, and nothing else", () => {
    expect(isoDate("2026-11-13")).toBe("2026-11-13");
    expect(isoDate("2028-02-29")).toBe("2028-02-29");
    for (const bad of [
      "2026-02-29",
      "2026-13-01",
      "Friday",
      "2026-11-13T00:00:00Z",
      20261113,
      null,
    ]) {
      expect(isoDate(bad)).toBeNull();
    }
  });

  it("counts days back across months and years", () => {
    expect(daysBefore("2026-12-19", 90)).toBe("2026-09-20");
    expect(daysBefore("2027-01-05", 10)).toBe("2026-12-26");
  });

  it("files nothing for a proposal that isn't a commitment, or has no promise to keep", () => {
    const turns = new Map();
    const view = {
      proposalId: uuid(3001),
      type: "task",
      status: "approved",
      fields: {},
      review: { ts: tsFor(4) },
      ts: tsFor(3),
    } as unknown as Parameters<typeof commitmentValues>[0];
    expect(commitmentValues(view, turns)).toBeNull();
    expect(commitmentValues({ ...view, type: "commitment" }, turns)).toBeNull();
  });
});

/** A quote's place, as a row's evidence keeps it. */
function pick(evidence: ReturnType<typeof quote>) {
  return { utteranceId: evidence.utteranceId, span: evidence.span, audioMs: evidence.audioMs };
}
