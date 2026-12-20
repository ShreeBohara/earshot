// Settings → Calendar's routes (Phase 7 WP5a, docs/adr/0060) on PGlite with every migration, with
// a fake calendar host in place of the network: an address is read once and kept only sealed; a
// refused or failed one gets fixed words, and nothing the calendar said; uploads, the five-calendar
// cap, the rate limit, a missing key, other sites' pages, removal, and the development-only sync.
// The private address is made up at run time, and no response, stored row, or log line may hold
// it.
import { randomBytes } from "node:crypto";
import { schema, upcomingCalendarEvents, withTenant } from "@earshot/db";
import { generateMasterKey, importMasterKey } from "@earshot/keys/server";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MagicLinkMessage } from "@/lib/auth/email";
import type { Auth } from "@/lib/auth/server";
import { consumeRateLimit } from "@/lib/auth/throttle";
import { loadViewer, type Viewer } from "@/lib/auth/viewer-core";
import { refusalWords } from "@/lib/calendar/copy";
import {
  addCalendarRoute,
  type CalendarRouteDeps,
  fileHint,
  removeCalendarRoute,
  syncCalendarsNowRoute,
  uploadCalendarRoute,
} from "@/lib/calendar/routes";
import {
  cloneDb,
  memoryLogger,
  migratedTemplate,
  ORIGIN,
  signInByMagicLink,
  type TestDb,
  testAuth,
  withCookie,
} from "./support/harness";

const scope = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ has: () => false }),
  headers: async () => new Headers(),
}));
vi.mock("@/lib/auth", () => ({ getAuth: async () => undefined }));
vi.mock("@/lib/db", () => ({ getDb: async () => scope.db }));
const { withViewerTenant } = await import("@/lib/auth/viewer");

const NOW = new Date("2026-12-19T15:00:00.000Z");
/** The private part of the address: made up here, never written down. */
const SECRET = `private-${randomBytes(16).toString("hex")}`;
const HOST = ["calendar", "example", "com"].join(".");
const ADDRESS = `https://${HOST}/ical/${SECRET}/basic.ics`;

function stamp(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

/** A calendar with one meeting tomorrow, with Atlas Freight. */
const CALENDAR = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Earshot tests//EN",
  "BEGIN:VEVENT",
  "UID:renewal@earshot.test",
  `DTSTAMP:${stamp(NOW)}`,
  `DTSTART:${stamp(new Date(NOW.getTime() + 86_400_000))}`,
  "DURATION:PT30M",
  "SUMMARY:Atlas Freight renewal",
  "ATTENDEE;CN=Signe Lindqvist:mailto:signe.lindqvist@atlas-freight.example",
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");

type Reply = () => Response;

/** A fake calendar host: answers each address with its reply, and records every request. */
function calendarHost(replies: Record<string, Reply> = {}) {
  const requests: Request[] = [];
  const fetch = async (request: Request): Promise<Response> => {
    requests.push(request);
    const reply = replies[request.url];
    if (reply) return reply();
    if (request.url === ADDRESS || request.url.startsWith(`https://${HOST}/`)) {
      return request.headers.get("if-none-match") === '"v1"'
        ? new Response(null, { status: 304 })
        : new Response(CALENDAR, { headers: { "content-type": "text/calendar", etag: '"v1"' } });
    }
    throw new TypeError("fetch failed");
  };
  return { fetch, requests };
}

let template: PGlite;
let db: TestDb;
let auth: Auth;
let outbox: MagicLinkMessage[];
let master: CryptoKey;
let logged: string[];

beforeAll(async () => {
  template = await migratedTemplate();
  master = await importMasterKey(generateMasterKey());
});

beforeEach(async () => {
  db = await cloneDb(template);
  scope.db = db;
  outbox = [];
  auth = testAuth({ db, outbox, log: memoryLogger() });
  logged = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map((arg) => (arg instanceof Error ? arg.stack : String(arg))).join(" "));
    });
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.$client.close();
});

async function signIn(email: string): Promise<Viewer> {
  const { cookie } = await signInByMagicLink(auth, outbox, email);
  const viewer = await loadViewer({ auth, db, headers: withCookie(cookie) });
  if (!viewer) throw new Error("sign-in produced no viewer");
  return viewer;
}

function deps(
  host: ReturnType<typeof calendarHost>,
  overrides: Partial<CalendarRouteDeps> = {},
): CalendarRouteDeps {
  return {
    withViewerTenant,
    fetcher: async () => host.fetch,
    masterKey: async () => master,
    rateLimit: (key, rule) => consumeRateLimit(db, key, rule, NOW.getTime()),
    db: async () => db,
    development: false,
    now: () => NOW,
    ...overrides,
  };
}

function post(path: string, body: BodyInit, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", ...headers },
    body,
  });
}

const add = (address: string, headers?: Record<string, string>) =>
  post("/api/calendar", JSON.stringify({ address }), headers);

/** The response, read as text and as JSON. */
async function read(response: Response): Promise<{ text: string; body: Record<string, unknown> }> {
  const text = await response.text();
  return { text, body: JSON.parse(text) as Record<string, unknown> };
}

/** Everything stored about calendars, as text: rows, sealed bytes and all. */
async function dump(): Promise<string> {
  const feeds = await db.select().from(schema.calendarFeeds);
  const events = await db.select().from(schema.calendarEvents);
  const bytes = feeds.flatMap((feed) =>
    [feed.ciphertext, feed.iv, feed.wrappedDek, feed.dekIv].map((value) =>
      value ? Buffer.from(value).toString("latin1") : "",
    ),
  );
  return JSON.stringify({ feeds, events, bytes });
}

function expectNoAddress(...texts: string[]): void {
  for (const text of [...texts, ...logged]) {
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(ADDRESS);
  }
}

describe("adding a calendar address", () => {
  it("reads it once, keeps it sealed, and shows its first meeting", async () => {
    const viewer = await signIn("dana@earshot.example");
    const host = calendarHost();
    const response = await addCalendarRoute(viewer, add(` ${ADDRESS} `), deps(host));
    const { text, body } = await read(response);
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body).toMatchObject({
      meetings: 1,
      first: { title: "Atlas Freight renewal" },
      notice: null,
    });
    // One plain GET: no cookies, no referrer, nothing of the viewer's.
    expect(host.requests).toHaveLength(1);
    const [sent] = host.requests;
    expect(sent?.url).toBe(ADDRESS);
    expect(sent?.headers.get("cookie")).toBeNull();
    expect(sent?.headers.get("authorization")).toBeNull();

    const [feed] = await db.select().from(schema.calendarFeeds);
    expect(feed).toMatchObject({
      id: body.id,
      userId: viewer.user.id,
      kind: "ics_url",
      hint: `${HOST}/….ics`,
      etag: '"v1"',
      lastError: null,
    });
    const meetings = await withTenant(
      db,
      { userId: viewer.user.id, workspaceId: viewer.workspaceId },
      (tx) => upcomingCalendarEvents(tx, { from: NOW, to: new Date("2027-01-31"), limit: 10 }),
    );
    expect(meetings.map((meeting) => meeting.title)).toEqual(["Atlas Freight renewal"]);
    expectNoAddress(text, await dump());
  });

  it("takes a webcal:// address as https", async () => {
    const viewer = await signIn("dana@earshot.example");
    const host = calendarHost();
    const response = await addCalendarRoute(
      viewer,
      add(ADDRESS.replace("https://", "webcal://")),
      deps(host),
    );
    expect(response.status).toBe(201);
    expect(host.requests.map((request) => request.url)).toEqual([ADDRESS]);
  });

  it("refuses an address it won't read, in fixed words, before any request", async () => {
    const viewer = await signIn("dana@earshot.example");
    const host = calendarHost();
    const refused = [
      [`http://${HOST}/ical/${SECRET}/basic.ics`, "scheme"],
      [`https://localhost/${SECRET}.ics`, "local_name"],
      [`https://printer.local/${SECRET}.ics`, "local_name"],
      [`https://10.0.0.1/${SECRET}.ics`, "ip_address"],
      [`https://[::1]/${SECRET}.ics`, "ip_address"],
      [`https://169.254.169.254/${SECRET}`, "ip_address"],
      [`https://me:${SECRET}@${HOST}/basic.ics`, "credentials"],
      [`https://${HOST}:8443/${SECRET}.ics`, "port"],
      [`https://intranet/${SECRET}.ics`, "single_label"],
      [`calendar ${SECRET}`, "malformed"],
    ] as const;
    for (const [address, reason] of refused) {
      const response = await addCalendarRoute(viewer, add(address), deps(host));
      const { text, body } = await read(response);
      expect(response.status, address).toBe(400);
      expect(body).toEqual({ error: "invalid_address", message: refusalWords(reason) });
      expect(text).not.toContain(SECRET);
    }
    expect(host.requests).toEqual([]);
    expect(await db.select().from(schema.calendarFeeds)).toEqual([]);
    expectNoAddress();
  });

  it("says why a read failed in fixed words, never what the calendar said", async () => {
    const viewer = await signIn("dana@earshot.example");
    const says =
      (status: number, type = "text/html") =>
      () =>
        new Response(`<h1>says no</h1><p>${ADDRESS} is not shared</p>`, {
          status,
          headers: { "content-type": type },
        });
    const cases: [Reply, string, string][] = [
      [says(404), "http_status", "The address answered with an error (404)."],
      [says(500), "http_status", "The address answered with an error (500)."],
      [says(200), "wrong_type", "The address answered with something other than a calendar."],
      [
        says(200, "text/calendar"),
        "not_calendar",
        "The address answered, but not with a calendar.",
      ],
      [
        () =>
          new Response(null, {
            status: 302,
            headers: { location: "http://169.254.169.254/latest/meta-data/" },
          }),
        "redirect_refused",
        "The address sent Earshot somewhere it won’t follow.",
      ],
      [
        () =>
          new Response(`BEGIN:VCALENDAR\r\n${"X-PAD:x\r\n".repeat(300_000)}`, {
            headers: { "content-type": "text/calendar" },
          }),
        "too_large",
        "The calendar is larger than 2 MB.",
      ],
      [
        () => {
          throw new TypeError(`fetch failed: getaddrinfo ENOTFOUND ${ADDRESS}`);
        },
        "unreachable",
        "Earshot couldn’t reach the address.",
      ],
    ];
    for (const [reply, error, message] of cases) {
      const host = calendarHost({ [ADDRESS]: reply });
      const response = await addCalendarRoute(viewer, add(ADDRESS), deps(host));
      const { text, body } = await read(response);
      expect(response.status, error).toBe(422);
      expect(body).toEqual({ error, message });
      expect(text).not.toContain("says no");
      expectNoAddress(text);
    }
    expect(await db.select().from(schema.calendarFeeds)).toEqual([]);
  });

  it("refuses a sixth calendar, too many tries, a missing key, and other sites' pages", async () => {
    const viewer = await signIn("dana@earshot.example");
    const host = calendarHost();
    for (let i = 0; i < 5; i++) {
      const response = await addCalendarRoute(viewer, add(`${ADDRESS}?n=${i}`), deps(host));
      expect(response.status).toBe(201);
    }
    // A sixth is refused without reading it.
    const sixth = await addCalendarRoute(viewer, add(`${ADDRESS}?n=5`), deps(host));
    expect(sixth.status).toBe(409);
    expect((await read(sixth)).body.error).toBe("too_many");
    expect(host.requests).toHaveLength(5);

    // Ten reads in ten minutes, then a wait.
    const other = await signIn("sam@elsewhere.example");
    for (let i = 0; i < 10; i++) {
      const failing = calendarHost({ [ADDRESS]: () => new Response(null, { status: 500 }) });
      expect((await addCalendarRoute(other, add(ADDRESS), deps(failing))).status).toBe(422);
    }
    const limited = await addCalendarRoute(other, add(ADDRESS), deps(host));
    expect(limited.status).toBe(429);
    expect((await read(limited)).body).toMatchObject({ error: "rate_limited" });
    const requests = host.requests.length;

    const keyless = await addCalendarRoute(
      other,
      add(ADDRESS),
      deps(host, { masterKey: async () => null }),
    );
    expect(keyless.status).toBe(503);
    expect((await read(keyless)).body.error).toBe("not_ready");
    const elsewhere: Record<string, string>[] = [
      { "sec-fetch-site": "cross-site" },
      { origin: "https://elsewhere.example" },
    ];
    for (const headers of elsewhere) {
      const forbidden = await addCalendarRoute(other, add(ADDRESS, headers), deps(host));
      expect(forbidden.status).toBe(403);
    }
    expect(host.requests.length).toBe(requests);
    expectNoAddress(await dump());
  });
});

describe("uploading a calendar file", () => {
  const upload = (body: BodyInit, name?: string) =>
    post("/api/calendar/upload", body, {
      "content-type": "text/calendar",
      ...(name === undefined ? {} : { "x-calendar-file": encodeURIComponent(name) }),
    });

  it("reads it once and keeps one upload per member, named for its file", async () => {
    const viewer = await signIn("dana@earshot.example");
    const host = calendarHost();
    const first = await uploadCalendarRoute(
      viewer,
      upload(CALENDAR, "Work calendar.ics"),
      deps(host),
    );
    expect(first.status).toBe(201);
    const { body } = await read(first);
    expect(body).toMatchObject({ meetings: 1, first: { title: "Atlas Freight renewal" } });
    const again = await uploadCalendarRoute(
      viewer,
      upload(CALENDAR, "C:\\Users\\dana\\Desktop\\team.ics"),
      deps(host),
    );
    expect((await read(again)).body.id).toBe(body.id);
    const feeds = await db.select().from(schema.calendarFeeds);
    expect(feeds.map((feed) => [feed.kind, feed.hint, feed.ciphertext])).toEqual([
      ["ics_upload", "team.ics", null],
    ]);
    expect(host.requests).toEqual([]);
  });

  it("refuses what isn't a calendar, and files over 2 MB", async () => {
    const viewer = await signIn("dana@earshot.example");
    const host = calendarHost();
    const html = await uploadCalendarRoute(viewer, upload("<html></html>", "x.ics"), deps(host));
    expect(html.status).toBe(422);
    expect((await read(html)).body).toEqual({
      error: "not_calendar",
      message: "That file isn’t a calendar.",
    });
    const big = await uploadCalendarRoute(
      viewer,
      upload(`BEGIN:VCALENDAR\r\n${"X-PAD:x\r\n".repeat(300_000)}`),
      deps(host),
    );
    expect(big.status).toBe(413);
    expect(await db.select().from(schema.calendarFeeds)).toEqual([]);
  });

  it("names an upload for its file, without folders or control characters", () => {
    expect(fileHint(null)).toBe("Uploaded calendar");
    expect(fileHint(encodeURIComponent("/home/dana/work.ics"))).toBe("work.ics");
    expect(fileHint(encodeURIComponent("a\u0007b.ics"))).toBe("a b.ics");
    expect(fileHint("%E0%A4%A")).toBe("Uploaded calendar");
    expect(fileHint(encodeURIComponent(`${"x".repeat(100)}.ics`))).toHaveLength(80);
  });
});

describe("removing a calendar", () => {
  it("removes the viewer's own, with its meetings, and nobody else's", async () => {
    const viewer = await signIn("dana@earshot.example");
    const host = calendarHost();
    const added = await read(await addCalendarRoute(viewer, add(ADDRESS), deps(host)));
    const id = String(added.body.id);
    const removal = () =>
      new Request(`${ORIGIN}/api/calendar/${id}`, {
        method: "DELETE",
        headers: { origin: ORIGIN },
      });

    const stranger = await signIn("sam@elsewhere.example");
    expect((await removeCalendarRoute(stranger, removal(), deps(host), id)).status).toBe(404);
    expect(await db.select().from(schema.calendarEvents)).toHaveLength(1);

    const removed = await removeCalendarRoute(viewer, removal(), deps(host), id);
    expect(removed.status).toBe(200);
    expect(await db.select().from(schema.calendarFeeds)).toEqual([]);
    expect(await db.select().from(schema.calendarEvents)).toEqual([]);
    expect((await removeCalendarRoute(viewer, removal(), deps(host), id)).status).toBe(404);
    expect((await removeCalendarRoute(viewer, removal(), deps(host), "nope")).status).toBe(404);
  });
});

describe("syncing now", () => {
  it("is development only, and syncs the viewer's addresses to the end", async () => {
    const viewer = await signIn("dana@earshot.example");
    const host = calendarHost();
    await addCalendarRoute(viewer, add(ADDRESS), deps(host));
    const sync = () =>
      new Request(`${ORIGIN}/api/internal/calendar-sync`, {
        method: "POST",
        headers: { origin: ORIGIN },
      });
    expect((await syncCalendarsNowRoute(viewer, sync(), deps(host))).status).toBe(404);

    const response = await syncCalendarsNowRoute(viewer, sync(), deps(host, { development: true }));
    expect(response.status).toBe(200);
    // Read within the last six hours, so the sync asks with the validator and keeps the meetings.
    expect((await read(response)).body).toEqual({ synced: 1, outcomes: ["unchanged"] });
    expect(host.requests.at(-1)?.headers.get("if-none-match")).toBe('"v1"');
    const [feed] = await db
      .select()
      .from(schema.calendarFeeds)
      .where(eq(schema.calendarFeeds.userId, viewer.user.id));
    expect(feed?.lastError).toBeNull();
    expectNoAddress(await dump());
  });
});
