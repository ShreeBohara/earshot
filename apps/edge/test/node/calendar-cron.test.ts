// The calendar sync's share of the minute tick (Phase 7 WP5a, docs/adr/0060): `runCalendarCron`
// over PGlite with every migration, with the fetch faked. What it hands the sync: the calendar key
// for the environment, the fetch it was given (workerd's own in production), and a few addresses
// a tick.
import { fileURLToPath } from "node:url";
import { addCalendarAddress, schema, upcomingCalendarEvents, withTenant } from "@earshot/db";
import { calendarMasterKey } from "@earshot/keys/server";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { vector } from "@electric-sql/pglite-pgvector";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CALENDAR_FEEDS_PER_TICK,
  type CalendarCronDeps,
  calendarCronDeps,
  calendarFeedsPerTick,
  runCalendarCron,
} from "../../src/calendar/cron";

const migrationsFolder = fileURLToPath(
  new URL("../../../../packages/db/migrations", import.meta.url),
);
const A = { userId: "user-a", workspaceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
const address = new URL(
  `https://${["calendar", "example", "com"].join(".")}/ical/private-${"3c".repeat(16)}/basic.ics`,
);
const CALENDAR = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Earshot tests//EN",
  "BEGIN:VEVENT",
  "UID:renewal@acme.test",
  "DTSTAMP:20261219T120000Z",
  // Tomorrow, whenever the test runs: the cron reads the window as of now.
  `DTSTART:${new Date(Date.now() + 86_400_000)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "")}`,
  "DURATION:PT30M",
  "SUMMARY:Acme renewal",
  "ATTENDEE;CN=Dana Lee:mailto:dana.lee@acme-dynamics.example",
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");

let client: PGlite;
let db: ReturnType<typeof drizzle<typeof schema>>;

beforeAll(async () => {
  client = new PGlite({ extensions: { vector, pg_trgm } });
  db = drizzle({ client, schema });
  await migrate(db, { migrationsFolder });
  await db.insert(schema.user).values({ id: A.userId, name: "Ada", email: "ada@a.test" });
  await db.insert(schema.workspaces).values({ id: A.workspaceId, name: "A" });
  await db.insert(schema.workspaceMembers).values({ ...A, role: "owner" });
}, 60_000);

afterAll(async () => {
  await client.close();
});

/** Dependencies with the test's database and a fake calendar host that records each request. */
function fakes() {
  const requests: string[] = [];
  let ended = 0;
  const deps: CalendarCronDeps = {
    fetch: async (request) => {
      requests.push(request.url);
      return new Response(CALENDAR, { headers: { "content-type": "text/calendar" } });
    },
    connect: () =>
      Object.assign(Object.create(db) as typeof db, {
        $client: {
          end: async () => {
            ended++;
          },
        },
      }),
  };
  return { deps, requests, ended: () => ended };
}

describe("runCalendarCron", () => {
  it("syncs due addresses a phase a tick, with the development key in development", async () => {
    const master = await calendarMasterKey({}, { development: true });
    if (master === null) throw new Error("no development calendar key");
    const added = await withTenant(db, A, (tx) =>
      addCalendarAddress(tx, {
        master,
        address,
        hint: "calendar.example.com/…/.ics",
        read: { events: [], truncated: false, tooComplex: false },
        etag: null,
        lastModified: null,
        now: new Date(Date.now() - 16 * 60_000),
      }),
    );
    if (!added.ok) throw new Error(added.reason);

    const env = { DATABASE_URL: "postgres://pglite.test/earshot", DEPLOY_ENV: "development" };
    const { deps, requests, ended } = fakes();
    for (let tick = 0; tick < 3; tick++) await runCalendarCron(env, deps);
    expect(requests).toEqual([address.href]);
    expect(ended()).toBe(3);
    const meetings = await withTenant(db, A, (tx) =>
      upcomingCalendarEvents(tx, { from: new Date(0), to: new Date("3000-01-01"), limit: 10 }),
    );
    expect(meetings.map((meeting) => meeting.title)).toEqual(["Acme renewal"]);
    const [feed] = await db
      .select()
      .from(schema.calendarFeeds)
      .where(eq(schema.calendarFeeds.id, added.id));
    expect(feed).toMatchObject({ lastError: null, syncState: null });
  });

  it("fails each address as `no_key` outside development without a key, and stays quiet", async () => {
    const [feed] = await db.select().from(schema.calendarFeeds);
    await db
      .update(schema.calendarFeeds)
      .set({ syncDueAt: new Date(0) })
      .where(eq(schema.calendarFeeds.id, feed?.id ?? ""));
    const { deps, requests } = fakes();
    const env = { DATABASE_URL: "postgres://pglite.test/earshot", DEPLOY_ENV: "production" };
    await runCalendarCron(env, deps);
    expect(requests).toEqual([]);
    const [after] = await db.select().from(schema.calendarFeeds);
    expect(after?.lastError).toBe("no_key");
  });

  it("does nothing without a database", async () => {
    const { deps, requests, ended } = fakes();
    await runCalendarCron({ DEPLOY_ENV: "development" }, deps);
    expect(requests).toEqual([]);
    expect(ended()).toBe(0);
  });

  it("hands the sync workerd's own fetch in production", async () => {
    const original = globalThis.fetch;
    const seen: Request[] = [];
    globalThis.fetch = (async (request: Request) => {
      seen.push(request);
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    try {
      await calendarCronDeps().fetch(new Request(address));
    } finally {
      globalThis.fetch = original;
    }
    expect(seen.map((request) => request.url)).toEqual([address.href]);
  });

  it("advances a few addresses a tick, as many as configured", () => {
    expect(calendarFeedsPerTick({})).toBe(CALENDAR_FEEDS_PER_TICK);
    expect(calendarFeedsPerTick({ EARSHOT_CALENDAR_FEEDS_PER_TICK: "1" })).toBe(1);
    expect(calendarFeedsPerTick({ EARSHOT_CALENDAR_FEEDS_PER_TICK: "20" })).toBe(20);
    for (const value of ["0", "21", "2.5", "many", " "]) {
      expect(calendarFeedsPerTick({ EARSHOT_CALENDAR_FEEDS_PER_TICK: value })).toBe(
        CALENDAR_FEEDS_PER_TICK,
      );
    }
  });
});
