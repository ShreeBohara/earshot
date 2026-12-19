// The account pages' read model (Phase 7 WP3), for real on PGlite with every migration: the demo
// CRM and accounts.v1's 21 debriefs as "Load sample account histories" loads them, read by the
// list and the account page inside the viewer's tenant transaction. Another workspace's company
// is not there (a 404), a debrief recorded elsewhere lends only its turns about the account, and
// the header says where each value came from.
import { readFileSync } from "node:fs";
import { uuidv7 } from "@earshot/core";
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
import { accountTurns, listAccounts, loadAccount, loadAccountTimeline } from "@/lib/accounts/load";
import type { AccountView, TimelineDebrief } from "@/lib/accounts/types";
import type { MagicLinkMessage } from "@/lib/auth/email";
import type { Auth } from "@/lib/auth/server";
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

const { crmEntities, proposals } = schema;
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
