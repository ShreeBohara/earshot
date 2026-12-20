// Calendar sources' data layer and sync (Phase 7 WP5a, docs/adr/0060), over PGlite: what an
// address, an upload, and the sample store; the cron's sync phase by phase; and what a failure,
// a 304, or a lost lease leaves. Every fetch is a fake: nothing reaches the network.
import { calendarWindow, parseCalendar } from "@earshot/calendar";
import { generateMasterKey, importMasterKey } from "@earshot/keys/server";
import { eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  addCalendarAddress,
  CALENDAR_SYNC_INTERVAL_MS,
  type CalendarSyncOptions,
  calendarEventById,
  dueCalendarFeeds,
  listCalendarFeeds,
  removeCalendarFeed,
  saveCalendarFile,
  syncCalendarFeed,
  syncCalendarFeedNow,
  syncDueCalendarFeeds,
  upcomingCalendarEvents,
  workspaceMemberAddresses,
} from "../src/calendar";
import { calendarEvents, calendarFeeds } from "../src/schema";
import { withTenant } from "../src/tenant";
import { A, B, cloneDb, seededDb } from "./db";

// The address under test, assembled at run time: a host, and a path standing in for a secret.
const host = ["calendar", "example", "com"].join(".");
const secret = `private-${"9f".repeat(16)}`;
const address = new URL(`https://${host}/ical/${secret}/basic.ics`);
const HINT = `${host}/…/.ics`;

const T0 = new Date("2026-12-14T12:00:00Z");
const MINUTE = 60_000;

const stamp = (date: Date) =>
  date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
const at = (days: number, hours = 0) => new Date(T0.getTime() + (days * 24 + hours) * 3600_000);

interface EventSpec {
  readonly uid: string;
  readonly start: Date;
  readonly minutes?: number;
  readonly title?: string;
  readonly rrule?: string;
  readonly recurrenceId?: Date;
  readonly status?: string;
  readonly attendees?: readonly string[];
}

function vevent(spec: EventSpec): string {
  const end = new Date(spec.start.getTime() + (spec.minutes ?? 30) * MINUTE);
  return [
    "BEGIN:VEVENT",
    `UID:${spec.uid}`,
    `DTSTAMP:${stamp(T0)}`,
    ...(spec.recurrenceId ? [`RECURRENCE-ID:${stamp(spec.recurrenceId)}`] : []),
    `DTSTART:${stamp(spec.start)}`,
    `DTEND:${stamp(end)}`,
    ...(spec.rrule ? [`RRULE:${spec.rrule}`] : []),
    ...(spec.status ? [`STATUS:${spec.status}`] : []),
    `SUMMARY:${spec.title ?? spec.uid}`,
    "ORGANIZER;CN=Ada Archer:mailto:ada@a.test",
    ...(spec.attendees ?? ["dana.lee@acme-dynamics.example"]).map(
      (email) => `ATTENDEE;CN=${email.split("@")[0]}:mailto:${email}`,
    ),
    "END:VEVENT",
  ].join("\r\n");
}

const ics = (events: readonly EventSpec[]) =>
  `${["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Earshot tests//EN", ...events.map(vevent), "END:VCALENDAR"].join("\r\n")}\r\n`;

/** A calendar host that answers from `body`, honours If-None-Match, and records every request. */
function calendarHost(initial: string, etag = '"v1"') {
  const state = { body: initial, etag, status: 200, requests: [] as Request[], throws: false };
  const fetch = async (request: Request): Promise<Response> => {
    state.requests.push(request);
    if (state.throws) throw new TypeError(`fetch failed for ${request.url}`);
    if (state.status !== 200)
      return new Response(`<h1>${request.url} says no</h1>`, { status: state.status });
    if (request.headers.get("if-none-match") === state.etag) {
      return new Response(null, { status: 304 });
    }
    return new Response(state.body, {
      status: 200,
      headers: { "content-type": "text/calendar; charset=utf-8", etag: state.etag },
    });
  };
  return { state, fetch };
}

const V1: readonly EventSpec[] = [
  { uid: "renewal@acme.test", start: at(1, 3), title: "Acme renewal" },
  {
    uid: "weekly@acme.test",
    start: at(-6, 2),
    rrule: "FREQ=WEEKLY;COUNT=10",
    title: "Weekly sync",
  },
  { uid: "dropped@acme.test", start: at(2), title: "Dropped later" },
];

let template: Awaited<ReturnType<typeof seededDb>>["client"];
let master: CryptoKey;

beforeAll(async () => {
  template = (await seededDb()).client;
  master = await importMasterKey(generateMasterKey());
});

let db: Awaited<ReturnType<typeof cloneDb>>["db"];
let clock: { now: Date };

beforeEach(async () => {
  ({ db } = await cloneDb(template));
  clock = { now: T0 };
  // The seed's calendars aren't this suite's: start each test with none.
  await db.delete(calendarFeeds);
});

function options(fetch: CalendarSyncOptions["fetch"], key: CryptoKey | null = master) {
  return { db, fetch, masterKey: key, now: () => clock.now } satisfies CalendarSyncOptions;
}

/** Adds the address for A as the save route does: a read of `text` as of `clock.now`. */
async function addAddress(text: string, etag: string | null = '"v1"') {
  const read = parseCalendar(text, { now: clock.now });
  if (!read.ok) throw new Error(read.code);
  const added = await withTenant(db, A, (tx) =>
    addCalendarAddress(tx, {
      master,
      address,
      hint: HINT,
      read,
      etag,
      lastModified: null,
      now: clock.now,
    }),
  );
  if (!added.ok) throw new Error(added.reason);
  return { workspaceId: A.workspaceId, userId: A.userId, feedId: added.id };
}

const meetings = () =>
  withTenant(db, A, (tx) =>
    upcomingCalendarEvents(tx, {
      from: new Date(0),
      to: new Date("3000-01-01T00:00:00Z"),
      limit: 1_000,
    }),
  );

const feedRow = async (id: string) =>
  (await db.select().from(calendarFeeds).where(eq(calendarFeeds.id, id)))[0];

/** Every column of every calendar row, bytes as hex: what a database dump would show. */
async function dump(): Promise<string> {
  const result = await db.execute(
    sql`select row_to_json(f)::text as row from calendar_feeds f union all select row_to_json(e)::text from calendar_events e`,
  );
  return JSON.stringify(result.rows);
}

/** Runs the cron's tick until the calendar's sync settles, at most `ticks` times. */
async function syncToEnd(fetch: CalendarSyncOptions["fetch"], ticks = 40) {
  const outcomes = [];
  for (let tick = 0; tick < ticks; tick++) {
    const [outcome] = await syncDueCalendarFeeds({ ...options(fetch), limit: 5 });
    if (outcome === undefined) break;
    outcomes.push(outcome);
    if (outcome !== "fetched" && outcome !== "stepped") break;
    clock.now = new Date(clock.now.getTime() + MINUTE);
  }
  return outcomes;
}

describe("adding a calendar address", () => {
  it("seals the address to its row and stores the meetings the test fetch read", async () => {
    const target = await addAddress(ics(V1));
    const row = await feedRow(target.feedId);
    expect(row).toMatchObject({
      kind: "ics_url",
      hint: HINT,
      etag: '"v1"',
      lastSyncedAt: T0,
      syncDueAt: new Date(T0.getTime() + CALENDAR_SYNC_INTERVAL_MS),
    });
    expect(row?.ciphertext?.length).toBeGreaterThan(0);
    // Only the hint names the host; the path, which holds the secret, is nowhere.
    expect(await dump()).not.toContain(secret);

    const found = await meetings();
    expect(found.map((event) => event.title)).toEqual([
      "Weekly sync",
      "Acme renewal",
      "Dropped later",
      "Weekly sync",
    ]);
    expect(found[1]).toMatchObject({
      uid: "renewal@acme.test",
      recurrenceId: "",
      organizer: { email: "ada@a.test", name: "Ada Archer" },
      attendees: [{ email: "dana.lee@acme-dynamics.example", name: "dana.lee" }],
    });
  });

  it("lists a member's calendars by hint, never by address", async () => {
    await addAddress(ics(V1));
    const listed = await withTenant(db, A, (tx) => listCalendarFeeds(tx));
    expect(listed).toEqual([
      expect.objectContaining({ kind: "ics_url", hint: HINT, lastError: null, syncing: false }),
    ]);
    expect(JSON.stringify(listed)).not.toContain(secret);
  });

  it("keeps a member to five calendars", async () => {
    for (let i = 0; i < 5; i++) await addAddress(ics(V1));
    const read = parseCalendar(ics(V1), { now: T0 });
    if (!read.ok) throw new Error(read.code);
    const sixth = await withTenant(db, A, (tx) =>
      addCalendarAddress(tx, {
        master,
        address,
        hint: HINT,
        read,
        etag: null,
        lastModified: null,
        now: T0,
      }),
    );
    expect(sixth).toEqual({ ok: false, reason: "too_many" });
  });

  it("removes a calendar and its meetings, and only the viewer's own", async () => {
    const target = await addAddress(ics(V1));
    expect(await withTenant(db, B, (tx) => removeCalendarFeed(tx, target.feedId))).toBe(false);
    expect(await meetings()).toHaveLength(4);
    expect(await withTenant(db, A, (tx) => removeCalendarFeed(tx, target.feedId))).toBe(true);
    expect(await meetings()).toEqual([]);
    expect(await db.select().from(calendarEvents)).toEqual([]);
  });
});

describe("uploads and the sample", () => {
  it("keeps one of each per member, replacing its meetings and keeping their ids", async () => {
    const save = (text: string) =>
      withTenant(db, A, async (tx) => {
        const read = parseCalendar(text, { now: clock.now });
        if (!read.ok) throw new Error(read.code);
        return saveCalendarFile(tx, { kind: "ics_upload", hint: "team.ics", read, now: clock.now });
      });
    const first = await save(ics(V1));
    const before = await meetings();
    const second = await save(ics(V1.slice(0, 2)));
    expect(second).toEqual(first);
    const after = await meetings();
    expect(after.map((event) => event.id)).toEqual(
      before.filter((event) => event.uid !== "dropped@acme.test").map((event) => event.id),
    );
    expect(await withTenant(db, A, (tx) => listCalendarFeeds(tx))).toHaveLength(1);
  });
});

describe("the sync", () => {
  it("reads an address in phases, a tick each, and stores only at the end", async () => {
    const target = await addAddress(ics(V1));
    const before = await meetings();
    const host = calendarHost(
      ics([
        { ...V1[0], start: at(1, 4) } as EventSpec,
        V1[1] as EventSpec,
        {
          uid: "weekly@acme.test",
          recurrenceId: at(1, 2),
          start: at(1, 5),
          title: "Weekly, moved",
        },
        { uid: "new@acme.test", start: at(3), title: "New meeting" },
      ]),
      '"v2"',
    );
    clock.now = new Date(T0.getTime() + CALENDAR_SYNC_INTERVAL_MS);

    // Fetched and cut: the meetings stand until the steps are done.
    expect(await syncCalendarFeed(target, options(host.fetch))).toBe("fetched");
    expect((await feedRow(target.feedId))?.syncState).not.toBeNull();
    expect(await meetings()).toEqual(before);
    expect(await syncCalendarFeed(target, options(host.fetch))).toBe("stepped");
    expect(await meetings()).toEqual(before);
    expect(await syncCalendarFeed(target, options(host.fetch))).toBe("synced");

    const after = await meetings();
    const id = (uid: string, recurrenceId = "") =>
      after.find((event) => event.uid === uid && event.recurrenceId === recurrenceId)?.id;
    const was = (uid: string, recurrenceId = "") =>
      before.find((event) => event.uid === uid && event.recurrenceId === recurrenceId)?.id;
    // The same occurrences keep their ids; the dropped one is gone; the new one is new.
    expect(id("renewal@acme.test")).toBe(was("renewal@acme.test"));
    expect(after.find((event) => event.uid === "renewal@acme.test")?.startsAt).toEqual(at(1, 4));
    const moved = at(1, 2).toISOString();
    expect(id("weekly@acme.test", moved)).toBe(was("weekly@acme.test", moved));
    expect(after.find((event) => event.recurrenceId === moved)?.title).toBe("Weekly, moved");
    expect(id("dropped@acme.test")).toBeUndefined();
    expect(id("new@acme.test")).toBeDefined();

    const row = await feedRow(target.feedId);
    expect(row).toMatchObject({
      etag: '"v2"',
      lastError: null,
      notice: null,
      syncState: null,
      syncFailures: 0,
    });
    expect(row?.syncDueAt.getTime()).toBe(clock.now.getTime() + CALENDAR_SYNC_INTERVAL_MS);
  });

  it("sends the validators it has, and a 304 keeps the meetings as they are", async () => {
    const target = await addAddress(ics(V1));
    const before = await meetings();
    const host = calendarHost(ics(V1), '"v1"');
    clock.now = new Date(T0.getTime() + CALENDAR_SYNC_INTERVAL_MS);
    expect(await syncDueCalendarFeeds({ ...options(host.fetch), limit: 5 })).toEqual(["unchanged"]);
    expect(host.state.requests[0]?.headers.get("if-none-match")).toBe('"v1"');
    expect(await meetings()).toEqual(before);
    const row = await feedRow(target.feedId);
    expect(row?.lastAttemptAt).toEqual(clock.now);
    expect(row?.lastSyncedAt).toEqual(T0);
    expect(row?.syncDueAt.getTime()).toBe(clock.now.getTime() + CALENDAR_SYNC_INTERVAL_MS);
  });

  it("reads the calendar whole again once its meetings are six hours old", async () => {
    await addAddress(ics(V1));
    const host = calendarHost(ics(V1), '"v1"');
    clock.now = at(0, 7);
    expect(await syncToEnd(host.fetch)).toEqual(["fetched", "stepped", "synced"]);
    expect(host.state.requests[0]?.headers.get("if-none-match")).toBeNull();
  });

  it("parses a large calendar over many ticks to what one read finds", async () => {
    const many: EventSpec[] = [
      ...Array.from({ length: 180 }, (_, i) => ({
        uid: `one-off-${i}@acme.test`,
        start: at(Math.floor(i / 14), (i % 14) - 4),
        title: `Meeting ${i} ${"with a longer title ".repeat(3)}`,
      })),
      { uid: "daily@acme.test", start: at(-30, 1), rrule: "FREQ=DAILY", title: "Daily stand-up" },
      { uid: "weekly@acme.test", start: at(-6, 2), rrule: "FREQ=WEEKLY;COUNT=10" },
    ];
    const target = await addAddress(ics([]));
    const host = calendarHost(ics(many), '"big"');
    clock.now = new Date(T0.getTime() + CALENDAR_SYNC_INTERVAL_MS);
    const outcomes = await syncToEnd(host.fetch);
    expect(outcomes[0]).toBe("fetched");
    expect(outcomes.filter((outcome) => outcome === "stepped").length).toBeGreaterThan(2);
    expect(outcomes.at(-1)).toBe("synced");

    const once = parseCalendar(ics(many), {
      now: new Date(T0.getTime() + CALENDAR_SYNC_INTERVAL_MS),
    });
    if (!once.ok) throw new Error(once.code);
    const key = (event: { uid: string; recurrenceId: string; startsAt: Date }) =>
      `${event.uid}|${event.recurrenceId}|${event.startsAt.toISOString()}`;
    expect((await meetings()).map(key).sort()).toEqual(
      once.events
        .filter((event) => !event.cancelled && event.endsAt.getTime() > 0)
        .map(key)
        .sort(),
    );
    expect((await feedRow(target.feedId))?.notice).toBeNull();
  });

  it("keeps the 500 soonest meetings, and says so", async () => {
    const many: EventSpec[] = Array.from({ length: 560 }, (_, i) => ({
      uid: `m-${String(i).padStart(3, "0")}@acme.test`,
      start: new Date(at(0, 1).getTime() + i * 20 * MINUTE),
    }));
    const target = await addAddress(ics([]));
    const host = calendarHost(ics(many), '"many"');
    clock.now = new Date(T0.getTime() + CALENDAR_SYNC_INTERVAL_MS);
    expect((await syncToEnd(host.fetch)).at(-1)).toBe("synced");
    const kept = await meetings();
    expect(kept).toHaveLength(500);
    expect(kept.at(-1)?.uid).toBe("m-499@acme.test");
    expect((await feedRow(target.feedId))?.notice).toBe("truncated");
  });

  it("records a failure in fixed words, keeps the meetings, and backs off", async () => {
    const target = await addAddress(ics(V1));
    const before = await meetings();
    const host = calendarHost(ics(V1), '"changed"');
    host.state.status = 404;
    clock.now = new Date(T0.getTime() + CALENDAR_SYNC_INTERVAL_MS);
    expect(await syncCalendarFeed(target, options(host.fetch))).toBe("failed");
    let row = await feedRow(target.feedId);
    expect(row).toMatchObject({ lastError: "http_status", lastErrorStatus: 404, syncFailures: 1 });
    expect(row?.syncDueAt.getTime()).toBe(clock.now.getTime() + MINUTE);
    expect(await meetings()).toEqual(before);

    clock.now = new Date(clock.now.getTime() + MINUTE);
    host.state.throws = true;
    expect(await syncCalendarFeed(target, options(host.fetch))).toBe("failed");
    row = await feedRow(target.feedId);
    expect(row).toMatchObject({ lastError: "unreachable", lastErrorStatus: null, syncFailures: 2 });
    expect(row?.syncDueAt.getTime()).toBe(clock.now.getTime() + 2 * MINUTE);

    clock.now = new Date(clock.now.getTime() + 2 * MINUTE);
    host.state.throws = false;
    host.state.status = 200;
    host.state.body = "<html>Sign in to see this calendar</html>";
    expect(await syncCalendarFeed(target, options(host.fetch))).toBe("failed");
    expect((await feedRow(target.feedId))?.lastError).toBe("not_calendar");
    expect(await meetings()).toEqual(before);

    // Nothing the host said, nor the address, is kept anywhere.
    const dumped = await dump();
    for (const words of [secret, host.state.body, "says no", "fetch failed"]) {
      expect(dumped).not.toContain(words);
    }

    // And the next good sync clears the failure.
    host.state.body = ics(V1);
    host.state.etag = '"v2"';
    clock.now = new Date(clock.now.getTime() + 4 * MINUTE);
    expect(await syncToEnd(host.fetch)).toEqual(["fetched", "stepped", "synced"]);
    expect(await feedRow(target.feedId)).toMatchObject({ lastError: null, syncFailures: 0 });
  });

  it("can't open an address without its key", async () => {
    const target = await addAddress(ics(V1));
    const host = calendarHost(ics(V1));
    clock.now = new Date(T0.getTime() + CALENDAR_SYNC_INTERVAL_MS);
    expect(await syncCalendarFeed(target, options(host.fetch, null))).toBe("failed");
    expect((await feedRow(target.feedId))?.lastError).toBe("no_key");
    clock.now = new Date(clock.now.getTime() + MINUTE);
    const other = await importMasterKey(generateMasterKey());
    expect(await syncCalendarFeed(target, options(host.fetch, other))).toBe("failed");
    expect((await feedRow(target.feedId))?.lastError).toBe("no_key");
    expect(host.state.requests).toEqual([]);
  });

  it("changes nothing once another sync has claimed the calendar", async () => {
    const target = await addAddress(ics(V1));
    const before = await meetings();
    const host = calendarHost(ics(V1.slice(0, 1)), '"v2"');
    const slow = async (request: Request) => {
      // Mid-fetch, the lease runs out and another run claims the calendar.
      await db
        .update(calendarFeeds)
        .set({ syncGeneration: sql`${calendarFeeds.syncGeneration} + 1` })
        .where(eq(calendarFeeds.id, target.feedId));
      return host.fetch(request);
    };
    clock.now = new Date(T0.getTime() + CALENDAR_SYNC_INTERVAL_MS);
    expect(await syncCalendarFeed(target, options(slow))).toBe("fetched");
    expect((await feedRow(target.feedId))?.syncState).toBeNull();
    expect(await meetings()).toEqual(before);
  });

  it("starts a sync over when its window is an hour old", async () => {
    const target = await addAddress(ics(V1));
    const host = calendarHost(ics(V1), '"v2"');
    clock.now = new Date(T0.getTime() + CALENDAR_SYNC_INTERVAL_MS);
    expect(await syncCalendarFeed(target, options(host.fetch))).toBe("fetched");
    clock.now = new Date(clock.now.getTime() + 61 * MINUTE);
    expect(await syncCalendarFeed(target, options(host.fetch))).toBe("restarted");
    expect(await syncToEnd(host.fetch)).toEqual(["fetched", "stepped", "synced"]);
  });

  it("syncs each calendar as its own member, and finds only due ones", async () => {
    const target = await addAddress(ics(V1));
    const ofB = await withTenant(db, B, async (tx) => {
      const read = parseCalendar(ics(V1.slice(0, 1)), { now: T0 });
      if (!read.ok) throw new Error(read.code);
      return saveCalendarFile(tx, { kind: "sample", hint: "Sample calendar", read, now: T0 });
    });
    if (!ofB.ok) throw new Error(ofB.reason);
    expect(await dueCalendarFeeds(db, T0, 5)).toEqual([]);
    const due = new Date(T0.getTime() + CALENDAR_SYNC_INTERVAL_MS);
    expect(await dueCalendarFeeds(db, due, 5)).toEqual([target]);

    clock.now = due;
    const host = calendarHost(ics(V1.slice(1)), '"v2"');
    await syncToEnd(host.fetch);
    const bMeetings = await withTenant(db, B, (tx) =>
      upcomingCalendarEvents(tx, {
        from: new Date(0),
        to: new Date("3000-01-01T00:00:00Z"),
        limit: 100,
      }),
    );
    expect(bMeetings.map((event) => event.uid)).toEqual(["renewal@acme.test"]);
    const aMeeting = (await meetings())[0];
    expect(aMeeting).toBeDefined();
    expect(await withTenant(db, B, (tx) => calendarEventById(tx, aMeeting?.id ?? ""))).toBeNull();
    expect(await withTenant(db, A, (tx) => calendarEventById(tx, aMeeting?.id ?? ""))).toEqual(
      aMeeting,
    );
  });

  it("syncs a calendar to its end on demand, due or not", async () => {
    const target = await addAddress(ics(V1));
    const host = calendarHost(ics(V1.slice(0, 1)), '"v2"');
    expect(await syncCalendarFeedNow(target, options(host.fetch))).toBe("synced");
    expect((await meetings()).map((event) => event.uid)).toEqual(["renewal@acme.test"]);
  });
});

describe("reads", () => {
  it("lists upcoming meetings in a window, without cancelled ones", async () => {
    await addAddress(
      ics([
        ...V1,
        { uid: "off@acme.test", start: at(4), status: "CANCELLED", title: "Called off" },
      ]),
    );
    const window = calendarWindow(T0);
    const soon = await withTenant(db, A, (tx) =>
      upcomingCalendarEvents(tx, { from: T0, to: at(2, 1), limit: 10 }),
    );
    expect(soon.map((event) => event.title)).toEqual([
      "Weekly sync",
      "Acme renewal",
      "Dropped later",
    ]);
    const all = await withTenant(db, A, (tx) =>
      upcomingCalendarEvents(tx, { from: window.from, to: window.to, limit: 10 }),
    );
    expect(all.map((event) => event.title)).not.toContain("Called off");
  });

  it("reads the workspace's member addresses for the matching rule", async () => {
    expect(await workspaceMemberAddresses(db, A.workspaceId)).toEqual(["ada@a.test"]);
    expect(await workspaceMemberAddresses(db, "not-a-workspace")).toEqual([]);
  });
});
