// The account pages' read model (Phase 7 WP3), for real on PGlite with every migration: the demo
// CRM and accounts.v1's 21 debriefs as "Load sample account histories" loads them, read by the
// list and the account page inside the viewer's tenant transaction. Another workspace's company
// is not there (a 404), a debrief recorded elsewhere lends only its turns about the account, and
// the header says where each value came from.
import { readFileSync } from "node:fs";
import { uuidv7 } from "@earshot/core";
import type { CrmStage } from "@earshot/crm";
import {
  appendEvents,
  importSessionLog,
  loadDemoCrm,
  moveDemoField,
  readEvents,
  rebuildProjections,
  recordCrmChanges,
  schema,
  type TenantContext,
  withTenant,
} from "@earshot/db";
import { AccountsManifest } from "@earshot/evals/accounts";
import { reviewV2 } from "@earshot/events/testing";
import type { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { UNLISTED_STAGE } from "@/lib/accounts/copy";
import { accountTurns, listAccounts, loadAccount, loadAccountTimeline } from "@/lib/accounts/load";
import type {
  AccountSearch,
  AccountView,
  TimelineChange,
  TimelineDebrief,
} from "@/lib/accounts/types";
import type { MagicLinkMessage } from "@/lib/auth/email";
import type { Auth } from "@/lib/auth/server";
import type { TenantTx } from "@/lib/auth/viewer";
import { loadViewer, type Viewer } from "@/lib/auth/viewer-core";
import { findInRepo } from "@/lib/repo-path";
import {
  cloneDb,
  memoryLogger,
  migratedTemplate,
  signInByMagicLink,
  type TestDb,
  testAuth,
  withCookie,
} from "./support/harness";

const scope = vi.hoisted(() => ({
  cookie: "",
  auth: undefined as unknown,
  db: undefined as unknown,
}));

vi.mock("next/headers", () => ({
  cookies: async () => {
    const pairs = new Map(
      scope.cookie
        .split("; ")
        .filter(Boolean)
        .map((pair) => pair.split("=") as [string, string]),
    );
    return { has: (name: string) => pairs.has(name) };
  },
  headers: async () => new Headers(scope.cookie ? { cookie: scope.cookie } : {}),
}));
vi.mock("@/lib/auth", () => ({ getAuth: async () => scope.auth, log: memoryLogger() }));
vi.mock("@/lib/db", () => ({ getDb: async () => scope.db }));

const timelineRoute = await import("@/app/api/accounts/[id]/timeline/route");
const searchRoute = await import("@/app/api/accounts/route");
const { log } = (await import("@/lib/auth")) as unknown as { log: { lines: string[] } };

const { crmConnections, crmEntities, proposals, sessions, utterances } = schema;
const SET = "packages/evals/accounts/accounts.v1";
const read = (name: string) => readFileSync(findInRepo(`${SET}/${name}`), "utf8");
const manifest = AccountsManifest.parse(JSON.parse(read("manifest.json")));
const NOW = new Date("2026-12-19T10:00:00.000Z");
const ORIGIN = "http://localhost:3000";

let template: PGlite;
let db: TestDb;
let auth: Auth;
let outbox: MagicLinkMessage[];

beforeAll(async () => {
  template = await migratedTemplate();
});

beforeEach(async () => {
  db = await cloneDb(template);
  outbox = [];
  auth = testAuth({ db, outbox, log: memoryLogger() });
  Object.assign(scope, { cookie: "", auth, db });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.$client.close();
});

async function signIn(email: string): Promise<Viewer> {
  const { cookie } = await signInByMagicLink(auth, outbox, email);
  scope.cookie = cookie;
  const viewer = await loadViewer({ auth, db, headers: withCookie(cookie) });
  if (!viewer) throw new Error("sign-in produced no viewer");
  return viewer;
}

const tenantOf = (viewer: Viewer): TenantContext => ({
  userId: viewer.user.id,
  workspaceId: viewer.workspaceId,
});
const accountViewer = (viewer: Viewer) => ({
  userId: viewer.user.id,
  workspaceId: viewer.workspaceId,
});

/** The workspace's id for each script's session, once loaded. */
type Loaded = Map<string, string>;

/** The demo CRM and accounts.v1, as "Load sample account histories" loads them. */
async function loadHistories(viewer: Viewer): Promise<Loaded> {
  const ids: Loaded = new Map();
  await withTenant(db, tenantOf(viewer), async (tx) => {
    await loadDemoCrm(tx);
    for (const session of manifest.sessions) {
      const imported = await importSessionLog(tx, read(session.file), {
        mapDemoIds: true,
        focusEntityId: session.focusEntityId,
        now: NOW,
      });
      ids.set(session.script, imported.sessionId);
    }
  });
  return ids;
}

/** A demo record's id in the viewer's workspace, by its dataset id. */
async function recordId(viewer: Viewer, datasetId: string): Promise<string> {
  const [row] = await withTenant(db, tenantOf(viewer), (tx) =>
    tx
      .select({ id: crmEntities.id })
      .from(crmEntities)
      .where(eq(crmEntities.externalId, `demo:${datasetId}`)),
  );
  if (!row) throw new Error(`no record ${datasetId}`);
  return row.id;
}

function account(viewer: Viewer, id: string, before?: string | null): Promise<AccountView | null> {
  return withTenant(db, tenantOf(viewer), (tx) =>
    loadAccount(tx, accountViewer(viewer), id, { now: NOW, before }),
  );
}

const debriefsOf = (view: { items: AccountView["timeline"]["items"] }): TimelineDebrief[] =>
  view.items.flatMap((item) => (item.kind === "debrief" ? [item.debrief] : []));

const changesOf = (view: { items: AccountView["timeline"]["items"] }): TimelineChange[] =>
  view.items.flatMap((item) => (item.kind === "change" ? [item.change] : []));

/**
 * A CRM connection in the transaction's workspace whose cached schema lists `stages`. It holds no
 * credential (zero bytes where the sealed token would be): nothing here calls a CRM.
 */
async function connect(
  tx: TenantTx,
  workspaceId: string,
  provider: "attio" | "hubspot" | "twenty",
  stages: CrmStage[],
): Promise<string> {
  const sealed = new Uint8Array(12);
  const [row] = await tx
    .insert(crmConnections)
    .values({
      workspaceId,
      provider,
      authType: "service_key",
      ciphertext: sealed,
      iv: sealed,
      wrappedDek: sealed,
      dekIv: sealed,
      accountId: `${provider}-account`,
      apiBase: `https://${provider}.example.test`,
      cachedSchema: { stages, owners: [], associations: [], properties: [] },
    })
    .returning({ id: crmConnections.id });
  if (!row) throw new Error("no connection");
  return row.id;
}

/** A record of the mirror in the transaction's workspace. */
async function mirrored(
  tx: TenantTx,
  record: {
    workspaceId: string;
    connectionId: string | null;
    kind: "company" | "contact" | "deal";
    externalId: string;
    name: string;
    properties?: Record<string, unknown>;
  },
): Promise<string> {
  const [row] = await tx
    .insert(crmEntities)
    .values({ properties: {}, ...record })
    .returning({ id: crmEntities.id });
  if (!row) throw new Error("no record");
  return row.id;
}

/** The recap headline a log's recap.created holds. */
function headlineIn(file: string): string | null {
  for (const line of read(file).split("\n")) {
    if (!line.includes('"recap.created"')) continue;
    const event = JSON.parse(line) as {
      payload: { sentences: { kind: string; text: string }[] };
    };
    return event.payload.sentences.find((s) => s.kind === "headline")?.text ?? null;
  }
  return null;
}

const script = (name: string) => {
  const session = manifest.sessions.find((s) => s.script === name);
  if (!session) throw new Error(`no script ${name}`);
  return session;
};

describe("the account pages' read model", () => {
  it("lists the workspace's companies, each with its open deal and your debriefs in it, latest first", async () => {
    const viewer = await signIn("dana@earshot.example");
    await loadHistories(viewer);
    const list = await withTenant(db, tenantOf(viewer), (tx) =>
      listAccounts(tx, accountViewer(viewer)),
    );
    expect(list.truncated).toBe(false);
    expect(list.accounts).toHaveLength(60);
    // The four sample accounts by their last debrief, then the companies only some turns of
    // another account's debrief are about (each a contact the rep named there), then the rest
    // by name.
    expect(
      list.accounts.slice(0, 8).map((row) => [row.name, row.debriefs, row.lastDebriefAt]),
    ).toEqual([
      ["Atlas Freight", 5, "2027-02-24T13:00:00.000Z"],
      ["Acme Dynamics", 6, "2027-02-23T19:10:00.000Z"],
      ["Summit Ridge Medical", 5, "2027-02-18T20:00:00.000Z"],
      ["Globelex Systems", 5, "2027-01-08T21:50:00.000Z"],
      ["Right Fabrication", 1, "2026-12-29T21:10:00.000Z"],
      ["Knight Security", 1, "2026-12-25T23:50:00.000Z"],
      ["Willowbrook Pharma", 1, "2026-12-14T19:30:00.000Z"],
      ["Harborview Marine", 1, "2026-11-11T21:00:00.000Z"],
    ]);
    const rest = list.accounts.slice(8);
    expect(rest.every((row) => row.debriefs === 0 && row.lastActivityAt === null)).toBe(true);
    expect(rest.map((row) => row.name)).toEqual(rest.map((row) => row.name).sort());
    expect(list.accounts.find((row) => row.name === "Acme Dynamics")).toMatchObject({
      domain: "acme-dynamics.example",
      deal: { stage: "appointmentscheduled", amount: 6000 },
    });
  });

  it("loads an account: its header, people, the timeline in pages, and every turn for the reader", async () => {
    const viewer = await signIn("dana@earshot.example");
    const ids = await loadHistories(viewer);
    const acmeId = await recordId(viewer, "co_011");
    const view = await account(viewer, acmeId.toUpperCase());
    if (!view) throw new Error("no account");

    expect(view.account).toMatchObject({
      id: acmeId,
      name: "Acme Dynamics",
      domain: "acme-dynamics.example",
      industry: "Manufacturing",
      city: "Columbus",
    });
    expect(view.account.deals.map((deal) => [deal.name, deal.open])).toEqual([
      ["Acme Dynamics - Expansion", true],
    ]);
    expect(view.account.deals[0]?.fields.map((f) => [f.field, f.value, f.provenance.kind])).toEqual(
      [
        ["stage", "appointmentscheduled", "mirror"],
        ["amount", 6000, "mirror"],
        ["closeDate", "2027-01-04", "mirror"],
      ],
    );
    // People by name, with their email's domain and never the address.
    expect(view.people.map((p) => [p.name, p.title, p.emailDomain])).toEqual([
      ["Allan Foster", "Sales Operations Lead", "acme-dynamics.example"],
      ["Dana Lee", "General Manager", "acme-dynamics.example"],
      ["Imani Garza", "Account Executive", "acme-dynamics.example"],
      ["Preeya Nair", "Operations Manager", "acme-dynamics.example"],
      ["Sean Murphy", "Chief Financial Officer", "acme-dynamics.example"],
    ]);
    expect(JSON.stringify(view.people)).not.toContain("@");

    // The first page: Acme's five latest debriefs, newest first, each whole, with its headline.
    const acme = ["d034", "d171", "d178", "d001", "d105"];
    const first = debriefsOf(view.timeline);
    expect(first.map((d) => d.sessionId)).toEqual(acme.map((name) => ids.get(name)));
    for (const [index, debrief] of first.entries()) {
      const session = script(acme[index] as string);
      expect(debrief.startedAt).toBe(session.callTime);
      expect(debrief).toMatchObject({ focused: true, focus: null });
      expect(debrief.headline).toBe(headlineIn(session.file));
      expect(debrief.turns).toHaveLength(session.turns);
      expect(debrief.turns.flatMap((t) => t.proposals)).toHaveLength(session.proposals);
    }
    expect(first[0]?.turns.flatMap((t) => t.proposals).map((p) => p.status)).toEqual(
      Array(script("d034").proposals).fill("proposed"),
    );
    expect(view.timeline.older).not.toBeNull();

    // "Load older": the first debrief, and nothing older.
    const older = await withTenant(db, tenantOf(viewer), (tx) =>
      loadAccountTimeline(tx, accountViewer(viewer), acmeId, view.timeline.older),
    );
    expect(older && debriefsOf(older).map((d) => d.sessionId)).toEqual([ids.get("d198")]);
    expect(older?.older).toBeNull();

    // The reader's sources: every turn of the six, on the account, oldest first.
    const turns = ["d198", ...acme].reduce((sum, name) => sum + script(name).turns, 0);
    expect(view.sources).toHaveLength(turns);
    expect(new Set(view.sources.map((s) => s.id)).size).toBe(turns);
    expect(view.sources.every((s) => s.accountId === acmeId && s.utteranceId === s.id)).toBe(true);
    const times = view.sources.map((s) => s.recordedAt);
    expect(times).toEqual([...times].sort());
    // The samples run past today, so the reader answers as of the newest turn.
    expect(view.asOf).toBe(times.at(-1));
    expect(view.loadedAt).toBe(NOW.toISOString());

    // As of an earlier moment, only the turns said by then.
    const asOf = script("d171").callTime;
    const earlier = await withTenant(db, tenantOf(viewer), (tx) =>
      accountTurns(tx, accountViewer(viewer), acmeId, asOf),
    );
    const before = ["d198", "d105", "d001", "d178"].reduce(
      (sum, name) => sum + script(name).turns,
      0,
    );
    expect(earlier).toHaveLength(before);
    expect(earlier?.every((s) => s.recordedAt <= asOf)).toBe(true);
  });

  it("takes from a debrief recorded on another account only the turns about this one", async () => {
    const viewer = await signIn("dana@earshot.example");
    const ids = await loadHistories(viewer);
    // d198 was recorded on Acme Dynamics; one turn set up a call with Harborview Marine's
    // controller, a contact of that account.
    const view = await account(viewer, await recordId(viewer, "co_046"));
    const [debrief, ...others] = debriefsOf(view?.timeline ?? { items: [] });
    expect(others).toEqual([]);
    expect(debrief).toMatchObject({
      sessionId: ids.get("d198"),
      focused: false,
      focus: "Acme Dynamics",
      headline: null,
    });
    expect(debrief?.turns.map((t) => t.text)).toEqual([
      expect.stringContaining("Muhammad Hassan over at Harborview Marine"),
    ]);
    expect(debrief?.turns[0]?.proposals.map((p) => [p.type, p.record])).toEqual([
      ["meeting", "Muhammad Hassan"],
    ]);
    expect(view?.sources.map((s) => s.id)).toEqual(debrief?.turns.map((t) => t.id));

    // A debrief whose cross-account proposal the witness turned into a question lends nothing:
    // Harborview Health's meeting in d048 asks which record it's about.
    const health = await account(viewer, await recordId(viewer, "co_001"));
    expect(health?.timeline.items).toEqual([]);
    expect(health?.sources).toEqual([]);
  });

  it("keeps each workspace's accounts to itself: another's company is a 404", async () => {
    const dana = await signIn("dana@earshot.example");
    await loadHistories(dana);
    const acmeId = await recordId(dana, "co_011");
    const lee = await signIn("lee@earshot.example");
    await withTenant(db, tenantOf(lee), (tx) => loadDemoCrm(tx));

    expect(await account(lee, acmeId)).toBeNull();
    expect(await account(lee, "not-a-uuid")).toBeNull();
    expect(
      await withTenant(db, tenantOf(lee), (tx) =>
        loadAccountTimeline(tx, accountViewer(lee), acmeId, null),
      ),
    ).toBeNull();
    expect(
      await withTenant(db, tenantOf(lee), (tx) =>
        accountTurns(tx, accountViewer(lee), acmeId, NOW.toISOString()),
      ),
    ).toBeNull();
    const list = await withTenant(db, tenantOf(lee), (tx) => listAccounts(tx, accountViewer(lee)));
    expect(list.accounts.map((row) => row.id)).not.toContain(acmeId);
    expect(list.accounts.every((row) => row.debriefs === 0)).toBe(true);
    // Lee's own Acme Dynamics is a different record, with none of Dana's debriefs.
    const own = await account(lee, await recordId(lee, "co_011"));
    expect(own?.timeline.items).toEqual([]);
    expect(own?.sources).toEqual([]);

    // The timeline's route: Lee (signed in last) gets a 404 for Dana's account, as for a typo.
    const response = await timelineRoute.GET(
      new Request(`${ORIGIN}/api/accounts/${acmeId}/timeline`, {
        headers: { cookie: scope.cookie, "sec-fetch-site": "same-origin" },
      }),
      { params: Promise.resolve({ id: acmeId }) },
    );
    expect(response.status).toBe(404);
  });

  it("says where each deal value came from: your approved debrief, the CRM's change, or the CRM", async () => {
    const viewer = await signIn("dana@earshot.example");
    const ids = await loadHistories(viewer);
    const acmeId = await recordId(viewer, "co_011");
    const dealId = await recordId(viewer, "deal_028");
    const d034 = ids.get("d034") as string;
    const reviewedAt = new Date("2026-12-19T10:00:00.000Z");

    // The rep approves d034's deal update (amount 9,500, stage "contract sent"), and its sync
    // lands in the CRM a minute later; then a change made in the CRM moves the close date.
    const proposalId = await withTenant(db, tenantOf(viewer), async (tx) => {
      const [update] = await tx
        .select({ id: proposals.id })
        .from(proposals)
        .where(and(eq(proposals.sessionId, d034), eq(proposals.type, "deal_update")));
      if (!update) throw new Error("no deal update in d034");
      const events = await readEvents(tx, d034);
      const review = reviewV2(1, "approved", { proposalId: update.id, reviewId: uuidv7() });
      await appendEvents(tx, d034, events.at(-1)?.seq ?? 0, [
        { id: uuidv7(), ts: reviewedAt.toISOString(), ...review },
      ]);
      await rebuildProjections(tx, d034);
      const [deal] = await tx
        .select({ properties: crmEntities.properties })
        .from(crmEntities)
        .where(eq(crmEntities.id, dealId));
      await tx
        .update(crmEntities)
        .set({ properties: { ...deal?.properties, stage: "contractsent", amount: 9500 } })
        .where(eq(crmEntities.id, dealId));
      const synced = new Date("2026-12-19T10:01:00.000Z");
      await recordCrmChanges(tx, [
        {
          entityId: dealId,
          field: "stage",
          old: "appointmentscheduled",
          new: "contractsent",
          source: "sync",
          changedAt: synced,
        },
        {
          entityId: dealId,
          field: "amount",
          old: 6000,
          new: 9500,
          source: "sync",
          changedAt: synced,
        },
      ]);
      await moveDemoField(tx, {
        entityId: dealId,
        field: "closeDate",
        now: new Date("2026-12-19T10:05:00.000Z"),
      });
      return update.id;
    });

    const view = await account(viewer, acmeId);
    const fields = view?.account.deals[0]?.fields ?? [];
    const debrief = {
      kind: "debrief",
      sessionId: d034,
      debriefAt: script("d034").callTime,
      proposalId,
    };
    expect(fields.map((f) => [f.field, f.value, f.provenance])).toEqual([
      ["stage", "contractsent", debrief],
      ["amount", 9500, debrief],
      ["closeDate", "2027-01-11", { kind: "crm", changedAt: expect.any(String) }],
    ]);
    expect(fields[2]?.history.map((h) => [h.old, h.new])).toEqual([["2027-01-04", "2027-01-11"]]);
    // The approved proposal reads as approved where its turn is.
    const approved = debriefsOf(view?.timeline ?? { items: [] })[0]
      ?.turns.flatMap((t) => t.proposals)
      .find((p) => p.proposalId === proposalId);
    expect(approved).toMatchObject({ type: "deal_update", status: "approved" });
    expect(approved?.fields).toEqual([
      { name: "stage", value: "contract sent" },
      { name: "amount", value: 9500 },
    ]);

    // The changes sit in the timeline by when they happened: between Dec 29's debrief and
    // Nov 17's, newest first.
    const order = (view?.timeline.items ?? []).map((item) =>
      item.kind === "change"
        ? `${item.change.field}:${item.change.provenance.kind}`
        : item.debrief.sessionId,
    );
    expect(order).toEqual([
      ids.get("d034"),
      ids.get("d171"),
      ids.get("d178"),
      "closeDate:crm",
      "stage:debrief",
      "amount:debrief",
      ids.get("d001"),
      ids.get("d105"),
    ]);
  });
});

describe("deal stages, in their CRM's words", () => {
  // Attio keeps a deal's stage as a status UUID, HubSpot as a stage id (a number in a custom
  // pipeline), Twenty as its option's value (or label). Each connection's cached schema names them.
  const status = (n: number) => `7d0c0f4e-5a1b-4c2d-8e3f-${String(n).padStart(12, "0")}`;
  const ATTIO: CrmStage[] = [
    { stageId: status(1), pipelineId: null, label: "Lead" },
    { stageId: status(2), pipelineId: null, label: "In progress" },
    { stageId: status(3), pipelineId: null, label: "Won 🎉" },
    { stageId: status(4), pipelineId: null, label: "Lost" },
  ];
  const HUBSPOT: CrmStage[] = [
    { stageId: "appointmentscheduled", pipelineId: "default", label: "Appointment Scheduled" },
    { stageId: "1001", pipelineId: "75e8", label: "Discovery" },
    { stageId: "1002", pipelineId: "75e8", label: "Technical review" },
    { stageId: "1003", pipelineId: "75e8", label: "Signed", closed: true },
  ];
  const TWENTY: CrmStage[] = [
    { stageId: "SCREENING", pipelineId: null, label: "Screening" },
    { stageId: "PROPOSAL", pipelineId: null, label: "Proposal" },
    { stageId: "CUSTOMER", pipelineId: null, label: "Customer" },
  ];
  const GONE = status(99);
  const CHANGED_AT = new Date("2026-12-18T15:00:00.000Z");

  /** The workspace's three CRMs: a company on each, its deals, and a stage change on one deal. */
  async function connectCrms(viewer: Viewer): Promise<Record<string, string>> {
    const workspaceId = viewer.workspaceId;
    return withTenant(db, tenantOf(viewer), async (tx) => {
      const attio = await connect(tx, workspaceId, "attio", ATTIO);
      const hubspot = await connect(tx, workspaceId, "hubspot", HUBSPOT);
      const twenty = await connect(tx, workspaceId, "twenty", TWENTY);
      const company = (connectionId: string, externalId: string, name: string) =>
        mirrored(tx, { workspaceId, connectionId, kind: "company", externalId, name });
      const deal = (
        connectionId: string,
        companyId: string,
        name: string,
        properties: Record<string, unknown>,
      ) =>
        mirrored(tx, {
          workspaceId,
          connectionId,
          kind: "deal",
          externalId: `deal:${name}`,
          name,
          properties: { companyId, currency: "USD", ...properties },
        });
      const ids = {
        attio: await company(attio, "att-1", "Attio Account"),
        attioClosed: await company(attio, "att-2", "Attio Closed Account"),
        hubspot: await company(hubspot, "hs-1", "HubSpot Account"),
        twenty: await company(twenty, "tw-1", "Twenty Account"),
        // Won soonest: the account's open deal is still the one in progress.
        renewal: await deal(attio, "att-1", "Attio - Renewal", {
          stage: status(3),
          closeDate: "2027-01-10",
        }),
        expansion: await deal(attio, "att-1", "Attio - Expansion", {
          stage: status(2),
          closeDate: "2027-03-01",
        }),
        // A status the workspace's Attio no longer lists.
        legacy: await deal(attio, "att-1", "Attio - Legacy", {
          stage: GONE,
          closeDate: "2027-06-01",
        }),
        lost: await deal(attio, "att-2", "Attio - Lost", { stage: status(4) }),
        platform: await deal(hubspot, "hs-1", "HubSpot - Platform", {
          stage: "1002",
          closeDate: "2027-02-01",
        }),
        signed: await deal(hubspot, "hs-1", "HubSpot - Signed", { stage: "1003" }),
        // A stage id no pipeline lists, kept as a number.
        old: await deal(hubspot, "hs-1", "HubSpot - Old", { stage: 4242, closeDate: "2027-09-01" }),
        pilot: await deal(twenty, "tw-1", "Twenty - Pilot", { stage: "PROPOSAL" }),
      };
      const moved = (entityId: string, old: unknown, next: unknown) => ({
        entityId,
        field: "stage",
        old: old as string,
        new: next as string,
        source: "sync" as const,
        changedAt: CHANGED_AT,
      });
      await recordCrmChanges(tx, [
        moved(ids.expansion, status(1), status(2)),
        moved(ids.legacy, status(2), GONE),
        moved(ids.platform, "1001", "1002"),
        moved(ids.pilot, "SCREENING", "PROPOSAL"),
      ]);
      return ids;
    });
  }

  /** A deal's stage in the header, whether it's open, and its stage's history. */
  const stageOf = (view: AccountView | null) =>
    (view?.account.deals ?? []).map((deal) => {
      const stage = deal.fields.find((field) => field.field === "stage");
      return [
        deal.name,
        deal.open,
        stage?.value,
        stage?.history.map((change) => [change.old, change.new]),
      ];
    });

  it("show the CRM's labels in the list, the header, its history, and the timeline's changes", async () => {
    const viewer = await signIn("dana@earshot.example");
    const ids = await connectCrms(viewer);
    const list = await withTenant(db, tenantOf(viewer), (tx) =>
      listAccounts(tx, accountViewer(viewer)),
    );
    expect(list.accounts.map((row) => [row.name, row.deal?.stage ?? null])).toEqual([
      // The three with a change in their CRM first, as the list orders them.
      ["Attio Account", "In progress"],
      ["HubSpot Account", "Technical review"],
      ["Twenty Account", "Proposal"],
      // Its only deal is lost: no open deal.
      ["Attio Closed Account", null],
    ]);

    const attio = await account(viewer, ids.attio as string);
    expect(stageOf(attio)).toEqual([
      ["Attio - Expansion", true, "In progress", [["Lead", "In progress"]]],
      ["Attio - Legacy", true, UNLISTED_STAGE, [["In progress", UNLISTED_STAGE]]],
      ["Attio - Renewal", false, "Won 🎉", []],
    ]);
    const hubspot = await account(viewer, ids.hubspot as string);
    expect(stageOf(hubspot)).toEqual([
      ["HubSpot - Platform", true, "Technical review", [["Discovery", "Technical review"]]],
      ["HubSpot - Old", true, UNLISTED_STAGE, []],
      // HubSpot's schema says this one closes its deal, whatever its label.
      ["HubSpot - Signed", false, "Signed", []],
    ]);
    const twenty = await account(viewer, ids.twenty as string);
    expect(stageOf(twenty)).toEqual([
      ["Twenty - Pilot", true, "Proposal", [["Screening", "Proposal"]]],
    ]);
    const closed = await account(viewer, ids.attioClosed as string);
    expect(stageOf(closed)).toEqual([["Attio - Lost", false, "Lost", []]]);

    // The timeline's changes say the same.
    const changes = [attio, hubspot, twenty].flatMap((view) =>
      changesOf(view?.timeline ?? { items: [] }).map((c) => [c.entityName, c.old, c.new]),
    );
    expect(changes).toEqual([
      ["Attio - Expansion", "Lead", "In progress"],
      ["Attio - Legacy", "In progress", UNLISTED_STAGE],
      ["HubSpot - Platform", "Discovery", "Technical review"],
      ["Twenty - Pilot", "Screening", "Proposal"],
    ]);

    // No page carries an opaque id.
    const pages = JSON.stringify([list, attio, hubspot, twenty, closed]);
    for (const id of [...ATTIO.map((s) => s.stageId), GONE, "1001", "1002", "1003", "4242"]) {
      expect(pages).not.toContain(`"${id}"`);
    }
  });
});

describe("accounts past the list's 500", () => {
  const at = (iso: string) => new Date(iso);

  /** A debrief of the viewer's recorded on `focusEntityId`, with one turn. */
  async function debriefOn(tx: TenantTx, viewer: Viewer, focusEntityId: string, startedAt: Date) {
    const [session] = await tx
      .insert(sessions)
      .values({
        workspaceId: viewer.workspaceId,
        userId: viewer.user.id,
        mode: "debrief",
        engine: "test",
        startedAt,
        focusEntityId,
      })
      .returning({ id: sessions.id });
    if (!session) throw new Error("no session");
    await tx.insert(utterances).values({
      workspaceId: viewer.workspaceId,
      sessionId: session.id,
      seq: 1,
      witness: "biased",
      text: "They want a pilot in March.",
      startedMs: 0,
      endedMs: 1_000,
    });
    return session.id;
  }

  /**
   * 599 companies, "Company 0001" to "Company 0599", each with its domain; then two the list's
   * name order puts last: "Zz Top Logistics", a debrief of the viewer's recorded on it, and
   * "Zz Second Ltd", one recorded on its deal.
   */
  async function crowd(viewer: Viewer) {
    return withTenant(db, tenantOf(viewer), async (tx) => {
      const { workspaceId } = viewer;
      await tx.insert(crmEntities).values(
        Array.from({ length: 599 }, (_, index) => {
          const n = String(index + 1).padStart(4, "0");
          return {
            workspaceId,
            connectionId: null,
            kind: "company" as const,
            externalId: `crowd-${n}`,
            name: `Company ${n}`,
            properties: { domain: `company-${n}.example` },
          };
        }),
      );
      const company = (externalId: string, name: string, properties: Record<string, unknown>) =>
        mirrored(tx, {
          workspaceId,
          connectionId: null,
          kind: "company",
          externalId,
          name,
          properties,
        });
      const top = await company("crowd-zz-top", "Zz Top Logistics", { domain: "zz-top.example" });
      const second = await company("crowd-zz-second", "Zz Second Ltd", {});
      const deal = await mirrored(tx, {
        workspaceId,
        connectionId: null,
        kind: "deal",
        externalId: "crowd-zz-second-deal",
        name: "Zz Second - Pilot",
        properties: { companyId: "crowd-zz-second", stage: "qualifiedtobuy", amount: 5_000 },
      });
      await debriefOn(tx, viewer, top, at("2026-12-18T16:00:00.000Z"));
      await debriefOn(tx, viewer, deal, at("2026-12-17T16:00:00.000Z"));
      // A company whose name and domain hold LIKE's special characters.
      for (const [externalId, name, domain] of [
        ["crowd-juice", "100% Juice", "juice.example"],
        ["crowd-snake", "snake_case Labs", "snake-case.example"],
        ["crowd-acdc", "AC\\DC Supply", null],
        ["crowd-long", `${"Long".repeat(30)} Industries`, null],
      ] as const) {
        await company(externalId, name, domain ? { domain } : {});
      }
      return { top, second };
    });
  }

  async function search(
    q: string | null,
    headers: Record<string, string> = { cookie: scope.cookie, "sec-fetch-site": "same-origin" },
  ): Promise<Response> {
    const url = new URL(`${ORIGIN}/api/accounts`);
    if (q !== null) url.searchParams.set("q", q);
    return searchRoute.GET(new Request(url, { headers }), undefined);
  }

  async function found(q: string | null): Promise<AccountSearch> {
    const response = await search(q);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    return (await response.json()) as AccountSearch;
  }

  const names = (result: AccountSearch) => result.accounts.map((match) => match.name);

  it("lists every account you have a debrief in, whatever its name, then the rest by name up to 500", async () => {
    // Another workspace's companies are neither listed nor counted.
    const lee = await signIn("lee@earshot.example");
    await withTenant(db, tenantOf(lee), (tx) =>
      mirrored(tx, {
        workspaceId: lee.workspaceId,
        connectionId: null,
        kind: "company",
        externalId: "rival",
        name: "Aardvark Rival",
      }),
    );
    const viewer = await signIn("dana@earshot.example");
    const { top, second } = await crowd(viewer);
    const list = await withTenant(db, tenantOf(viewer), (tx) =>
      listAccounts(tx, accountViewer(viewer)),
    );
    expect(list).toMatchObject({ total: 605, truncated: true });
    expect(list.accounts).toHaveLength(500);
    expect(list.accounts.slice(0, 2)).toMatchObject([
      { id: top, name: "Zz Top Logistics", debriefs: 1, deal: null },
      {
        id: second,
        name: "Zz Second Ltd",
        debriefs: 1,
        lastDebriefAt: "2026-12-17T16:00:00.000Z",
        deal: { stage: "qualifiedtobuy", amount: 5_000 },
      },
    ]);
    // The rest by name: "100% Juice", "AC\DC Supply", then "Company 0001" on.
    const rest = list.accounts.slice(2).map((row) => row.name);
    expect(rest.slice(0, 3)).toEqual(["100% Juice", "AC\\DC Supply", "Company 0001"]);
    expect(rest.at(-1)).toBe("Company 0496");
    expect(list.accounts.some((row) => row.name === "Aardvark Rival")).toBe(false);
  });

  it("searches past the list on the server, by name or domain, and only the viewer's workspace", async () => {
    const lee = await signIn("lee@earshot.example");
    await withTenant(db, tenantOf(lee), (tx) =>
      mirrored(tx, {
        workspaceId: lee.workspaceId,
        connectionId: null,
        kind: "company",
        externalId: "rival",
        name: "Company 0550 Rival",
        properties: { domain: "company-0550.example" },
      }),
    );
    const viewer = await signIn("dana@earshot.example");
    await crowd(viewer);

    // Company 0550 is past the list's 500; the search finds it by name, in any case, or domain.
    const byName = await found("Company 0550");
    expect(byName).toEqual({
      accounts: [{ id: expect.any(String), name: "Company 0550", domain: "company-0550.example" }],
      more: false,
    });
    expect(names(await found("  company 0550 "))).toEqual(["Company 0550"]);
    expect(names(await found("COMPANY-0550.EXAMPLE"))).toEqual(["Company 0550"]);
    // At most 50, by name, and whether more match.
    const many = await found("company");
    expect(many.accounts).toHaveLength(50);
    expect(many.more).toBe(true);
    expect(names(many).slice(0, 2)).toEqual(["Company 0001", "Company 0002"]);
    // `%`, `_`, and `\` match themselves.
    expect(names(await found("%"))).toEqual(["100% Juice"]);
    expect(names(await found("_"))).toEqual(["snake_case Labs"]);
    expect(names(await found("\\"))).toEqual(["AC\\DC Supply"]);
    expect(names(await found("Company 05_0"))).toEqual([]);
    // An empty query finds nothing; a long one is cut to its first 100 characters.
    for (const empty of [null, "", "   "])
      expect(await found(empty)).toEqual({ accounts: [], more: false });
    expect(names(await found(`${"Long".repeat(30)} Industries and more`))).toEqual([
      `${"Long".repeat(30)} Industries`,
    ]);
    expect(names(await found("Company 0550\u0000"))).toEqual(["Company 0550"]);
  });

  it("refuses another site and a signed-out visitor, and logs a failure without the query", async () => {
    const viewer = await signIn("dana@earshot.example");
    await crowd(viewer);
    const cookie = scope.cookie;

    for (const site of ["cross-site", "same-site"]) {
      const refused = await search("Company 0550", { cookie, "sec-fetch-site": site });
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ error: "forbidden" });
    }
    scope.cookie = "";
    expect((await search("Company 0550", {})).status).toBe(401);
    scope.cookie = cookie;

    // The database fails mid-search: a 500, and the log names the failure, never the query.
    const working = db;
    scope.db = new Proxy(working, {
      get(target, property, receiver) {
        if (property === "transaction") {
          return async () => {
            throw new Error("searching for Zz Secret Holdings failed");
          };
        }
        return Reflect.get(target, property, receiver);
      },
    });
    const lines = log.lines.length;
    const failed = await search("Zz Secret Holdings");
    scope.db = working;
    expect(failed.status).toBe(500);
    expect(await failed.json()).toMatchObject({ error: "server_error" });
    const logged = log.lines.slice(lines).join("\n");
    expect(logged).toContain("account search failed");
    expect(logged).not.toContain("Zz Secret");
  });
});
