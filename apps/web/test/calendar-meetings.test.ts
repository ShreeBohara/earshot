// The viewer's meetings and their accounts (Phase 7 WP5a, docs/adr/0060), for real on PGlite with
// every migration: the sample calendar as "Load sample calendar" loads it, over the demo CRM, read
// by Settings → Calendar (and WP5b's Today) in the viewer's tenant transaction. Each meeting gets
// the account its attendees link: a contact's address first, then a company's domain or a
// subdomain of it, never a colleague or a free-mail domain; a tie goes to the viewer's most recent
// debrief. And no one else, not even a colleague in the same workspace, sees them.
import { readFileSync } from "node:fs";
import { parseCalendar } from "@earshot/calendar";
import {
  importSessionLog,
  loadDemoCrm,
  saveCalendarFile,
  schema,
  type TenantContext,
  withTenant,
} from "@earshot/db";
import { AccountsManifest } from "@earshot/evals/accounts";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { listAccounts } from "@/lib/accounts/load";
import type { MagicLinkMessage } from "@/lib/auth/email";
import type { Auth } from "@/lib/auth/server";
import { loadViewer, type Viewer } from "@/lib/auth/viewer-core";
import {
  listUpcomingMeetings,
  loadMeeting,
  type Meeting,
  type MeetingReader,
} from "@/lib/calendar/meetings";
import { loadSampleCalendar } from "@/lib/calendar/sample";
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

const NOW = new Date("2026-12-19T15:00:00.000Z");
const DAY_MS = 86_400_000;
const FORTNIGHT = { from: NOW, to: new Date(NOW.getTime() + 14 * DAY_MS), limit: 100 };
const fixture = readFileSync(findInRepo("packages/calendar/fixtures/sample-calendar.ics"), "utf8");
const SET = "packages/evals/accounts/accounts.v1";
const readSet = (name: string) => readFileSync(findInRepo(`${SET}/${name}`), "utf8");
const manifest = AccountsManifest.parse(JSON.parse(readSet("manifest.json")));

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
});

afterEach(async () => {
  await db.$client.close();
});

async function signIn(email: string): Promise<Viewer> {
  const { cookie } = await signInByMagicLink(auth, outbox, email);
  const viewer = await loadViewer({ auth, db, headers: withCookie(cookie) });
  if (!viewer) throw new Error("sign-in produced no viewer");
  return viewer;
}

const tenantOf = (viewer: Viewer): TenantContext => ({
  userId: viewer.user.id,
  workspaceId: viewer.workspaceId,
});
const readerOf = (viewer: Viewer, others: string[] = []): MeetingReader => ({
  userId: viewer.user.id,
  workspaceId: viewer.workspaceId,
  memberAddresses: [viewer.user.email, ...others],
});

/** The demo CRM and the sample calendar, as "Load sample calendar" loads them. */
async function loadSample(viewer: Viewer) {
  return withTenant(db, tenantOf(viewer), async (tx) => {
    await loadDemoCrm(tx);
    return loadSampleCalendar(tx, { fixture, now: NOW, viewerEmail: viewer.user.email });
  });
}

async function upcoming(viewer: Viewer, reader = readerOf(viewer)): Promise<Meeting[]> {
  return withTenant(db, tenantOf(viewer), (tx) => listUpcomingMeetings(tx, reader, FORTNIGHT));
}

function byTitle(meetings: readonly Meeting[], title: string): Meeting {
  const found = meetings.find((meeting) => meeting.title === title);
  if (!found) throw new Error(`no meeting "${title}"`);
  return found;
}

/** A one-off meeting tomorrow at 10:00 UTC, as the viewer's uploaded calendar. */
async function uploadMeeting(viewer: Viewer, title: string, attendees: string[]): Promise<void> {
  const text = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Earshot tests//EN",
    "BEGIN:VEVENT",
    `UID:${title.toLowerCase().replaceAll(" ", "-")}@earshot.test`,
    "DTSTAMP:20261219T120000Z",
    "DTSTART:20261220T100000Z",
    "DTEND:20261220T103000Z",
    `SUMMARY:${title}`,
    `ORGANIZER:mailto:${viewer.user.email}`,
    ...attendees.map((attendee) => `ATTENDEE:mailto:${attendee}`),
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
  const read = parseCalendar(text, { now: NOW });
  if (!read.ok) throw new Error(read.code);
  await withTenant(db, tenantOf(viewer), (tx) =>
    saveCalendarFile(tx, { kind: "ics_upload", hint: "test.ics", read, now: NOW }),
  );
}

describe("the viewer's meetings", () => {
  it("links the sample calendar's meetings to the demo CRM's accounts, and why", async () => {
    const viewer = await signIn("dana@earshot.example");
    const loaded = await loadSample(viewer);
    expect(loaded.result.ok).toBe(true);
    const meetings = await upcoming(viewer);
    // Those still to come: the sample's week, less any that ended earlier today.
    expect(meetings.length).toBeGreaterThan(5);
    expect(meetings.length).toBeLessThanOrEqual(loaded.meetings);
    // Soonest first, each in the window.
    const starts = meetings.map((meeting) => meeting.startsAt);
    expect([...starts].sort()).toEqual(starts);

    const renewal = byTitle(meetings, "Atlas Freight: renewal check-in");
    expect(renewal.account).toMatchObject({ name: "Atlas Freight", reason: "contact_email" });
    expect(renewal.timeZone).toBe("America/Chicago");
    const signe = renewal.people.find((person) => person.email.startsWith("signe."));
    expect(signe).toMatchObject({
      kind: "contact",
      name: "Signe Lindqvist",
      contact: { name: "Signe Lindqvist", title: "Chief Operating Officer" },
      accountId: renewal.account?.id,
    });
    // The viewer is a colleague on their own invitation, never a customer.
    expect(renewal.people.find((person) => person.email === viewer.user.email)?.kind).toBe(
      "colleague",
    );

    // Two companies on one invitation: the one with more people on it, and the other "also".
    const pilot = byTitle(meetings, "Summit Ridge Medical: pilot review");
    expect(pilot.account?.name).toBe("Summit Ridge Medical");
    expect(pilot.alsoWith.map((other) => other.name)).toEqual(["Atlas Freight"]);

    // A company's address that isn't a contact's links by its domain.
    const questionnaire = byTitle(meetings, "Globelex Systems: security questionnaire");
    expect(questionnaire.account?.name).toBe("Globelex Systems");
    expect(
      questionnaire.people.find((person) => person.email.startsWith("procurement@"))?.kind,
    ).toBe("domain");

    // The internal meeting: colleagues at the viewer's own domain link nothing.
    const internal = byTitle(meetings, "Pipeline review");
    expect(internal.account).toBeNull();
    expect(internal.alsoWith).toEqual([]);
    expect(internal.people.every((person) => person.kind === "colleague")).toBe(true);

    // Every linked account is the demo CRM's company, by ADR 0058's records.
    const companies = await withTenant(db, tenantOf(viewer), (tx) =>
      tx
        .select({ id: schema.crmEntities.id, name: schema.crmEntities.name })
        .from(schema.crmEntities)
        .where(eq(schema.crmEntities.kind, "company")),
    );
    const names = new Map(companies.map((company) => [company.id, company.name]));
    for (const meeting of meetings) {
      for (const account of [meeting.account, ...meeting.alsoWith]) {
        if (account) expect(names.get(account.id)).toBe(account.name);
      }
    }
  });

  it("reads one meeting by its id, and nobody else's", async () => {
    const viewer = await signIn("dana@earshot.example");
    await loadSample(viewer);
    const [first] = await upcoming(viewer);
    if (!first) throw new Error("no meetings");
    const one = await withTenant(db, tenantOf(viewer), (tx) =>
      loadMeeting(tx, readerOf(viewer), first.id),
    );
    expect(one).toEqual(first);

    // Another workspace's member.
    const stranger = await signIn("sam@elsewhere.example");
    expect(
      await withTenant(db, tenantOf(stranger), (tx) =>
        loadMeeting(tx, readerOf(stranger), first.id),
      ),
    ).toBeNull();
    expect(await upcoming(stranger)).toEqual([]);

    // A colleague in the same workspace sees neither the meeting nor the list.
    const colleague = await signIn("ari@earshot.example");
    await db
      .insert(schema.workspaceMembers)
      .values({ workspaceId: viewer.workspaceId, userId: colleague.user.id, role: "owner" });
    const asColleague = { userId: colleague.user.id, workspaceId: viewer.workspaceId };
    const reader = { ...asColleague, memberAddresses: [viewer.user.email, colleague.user.email] };
    expect(await withTenant(db, asColleague, (tx) => loadMeeting(tx, reader, first.id))).toBeNull();
    expect(
      await withTenant(db, asColleague, (tx) => listUpcomingMeetings(tx, reader, FORTNIGHT)),
    ).toEqual([]);
    expect(
      await withTenant(db, tenantOf(viewer), (tx) => loadMeeting(tx, readerOf(viewer), "nope")),
    ).toBeNull();
  });

  it("links by a subdomain of a company's domain, but never by a free-mail one", async () => {
    const viewer = await signIn("dana@earshot.example");
    await withTenant(db, tenantOf(viewer), (tx) => loadDemoCrm(tx));
    await uploadMeeting(viewer, "Freight ops", [
      "ops@eu.atlas-freight.example",
      "someone@gmail.com",
    ]);
    const [meeting] = await upcoming(viewer);
    expect(meeting?.account).toMatchObject({ name: "Atlas Freight", reason: "domain" });
    expect(meeting?.people.map((person) => [person.email, person.kind])).toEqual([
      [viewer.user.email, "colleague"],
      ["ops@eu.atlas-freight.example", "domain"],
      ["someone@gmail.com", "unmatched"],
    ]);
  });

  it("matches nothing without a CRM, and treats every member's domain as the workspace's", async () => {
    const viewer = await signIn("dana@earshot.example");
    await uploadMeeting(viewer, "Planning", ["dana.lee@acme-dynamics.example", "lee@partner.test"]);
    const [alone] = await upcoming(viewer);
    expect(alone?.account).toBeNull();
    // With a member at partner.test, its people are colleagues.
    const [shared] = await upcoming(viewer, readerOf(viewer, ["kim@partner.test"]));
    expect(shared?.people.find((person) => person.email === "lee@partner.test")?.kind).toBe(
      "colleague",
    );
  });

  it("breaks a tie by the viewer's most recent debrief", async () => {
    const viewer = await signIn("dana@earshot.example");
    await withTenant(db, tenantOf(viewer), async (tx) => {
      await loadDemoCrm(tx);
      for (const session of manifest.sessions) {
        await importSessionLog(tx, readSet(session.file), {
          mapDemoIds: true,
          focusEntityId: session.focusEntityId,
          now: NOW,
        });
      }
    });
    // One contact each from Atlas Freight and Acme Dynamics: a tie on people.
    await uploadMeeting(viewer, "Joint review", [
      "signe.lindqvist@atlas-freight.example",
      "dana.lee@acme-dynamics.example",
    ]);
    const [meeting] = await upcoming(viewer);
    const { accounts } = await withTenant(db, tenantOf(viewer), (tx) =>
      listAccounts(tx, readerOf(viewer)),
    );
    const tied = accounts.filter((account) =>
      ["Atlas Freight", "Acme Dynamics"].includes(account.name),
    );
    expect(tied).toHaveLength(2);
    const latest = [...tied].sort((a, b) =>
      (b.lastDebriefAt ?? "").localeCompare(a.lastDebriefAt ?? ""),
    )[0];
    expect(tied[0]?.lastDebriefAt).not.toBe(tied[1]?.lastDebriefAt);
    expect(meeting?.account?.name).toBe(latest?.name);
    expect(meeting?.alsoWith.map((other) => other.name)).toEqual(
      tied.filter((account) => account.name !== latest?.name).map((account) => account.name),
    );
  });
});
