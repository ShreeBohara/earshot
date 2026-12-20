// Settings → Calendar's routes (Phase 7 WP5a, docs/adr/0060): add a private calendar address
// (read once on the spot, so a bad one is refused with its reason and a good one shows its first
// meeting), upload an .ics file once, remove a calendar, and, under `next dev` only, sync the
// viewer's addresses to the end.
//
// An address is a secret: whoever has it reads the calendar. It's read from the request body,
// sealed into its row, and never written anywhere else: no response, log line, or error carries
// it, and every failure is a fixed code with fixed words (./copy.ts). The calendar's own answer is
// never quoted either.
import {
  CALENDAR_MAX_BYTES,
  type CalendarEvent,
  calendarHint,
  fetchCalendar,
  firstUpcoming,
  parseCalendar,
  parseCalendarAddress,
} from "@earshot/calendar";
import {
  type AddCalendarResult,
  addCalendarAddress,
  CALENDAR_MAX_FEEDS,
  type CalendarDb,
  type CalendarRead,
  listCalendarFeeds,
  removeCalendarFeed,
  saveCalendarFile,
  syncCalendarFeedNow,
} from "@earshot/db";
import type { RateLimitDecision, RateLimitRule } from "../auth/throttle";
import type { withViewerTenant } from "../auth/viewer";
import type { Viewer } from "../auth/viewer-core";
import { isCrossSite, noStoreJson, readJsonBody } from "../keys/http";
import { type CalendarFeedError, feedErrorWords, refusalWords } from "./copy";
import type { CalendarFetcher } from "./fetcher";

export interface CalendarRouteDeps {
  readonly withViewerTenant: typeof withViewerTenant;
  /** The fetch addresses are read with: workerd's own in production (./fetcher.ts). */
  readonly fetcher: () => Promise<CalendarFetcher>;
  /** The key addresses are sealed under, or null when the deployment has none. */
  readonly masterKey: () => Promise<CryptoKey | null>;
  readonly rateLimit: (key: string, rule: RateLimitRule) => Promise<RateLimitDecision>;
  /** The owner connection, for the development-only sync. */
  readonly db: () => Promise<CalendarDb>;
  readonly development: boolean;
  readonly now: () => Date;
}

/** Each address added reads it once: at most 10 a member every 10 minutes. */
export const ADD_RULE: RateLimitRule = { max: 10, windowMs: 10 * 60_000 };
/** Uploads are parsed on the spot: at most 20 a member every 10 minutes. */
export const UPLOAD_RULE: RateLimitRule = { max: 20, windowMs: 10 * 60_000 };
/** The request body an address comes in: an address is at most 2,048 characters. */
const ADDRESS_BODY_BYTES = 8 * 1024;

type Refusal =
  | "forbidden"
  | "invalid_request"
  | "invalid_address"
  | "rate_limited"
  | "not_ready"
  | "too_many"
  | "too_large"
  | "not_found"
  | "server_error"
  | CalendarFeedError;

const STATUS: Record<Refusal, number> = {
  forbidden: 403,
  invalid_request: 400,
  invalid_address: 400,
  rate_limited: 429,
  not_ready: 503,
  too_many: 409,
  not_found: 404,
  server_error: 500,
  too_large: 413,
  // The address, or the file, was read and wasn't a calendar Earshot can use.
  redirect_refused: 422,
  too_many_redirects: 422,
  unreachable: 422,
  timeout: 422,
  http_status: 422,
  wrong_type: 422,
  not_calendar: 422,
  parse_failed: 422,
  no_key: 503,
};

const WORDS: Partial<Record<Refusal, string>> = {
  forbidden: "Manage your calendars from Earshot’s settings page.",
  invalid_request: "Earshot couldn’t read that request. Reload the page and try again.",
  rate_limited: "That’s a lot of calendars in a few minutes. Wait a little and try again.",
  not_ready:
    "Calendar addresses can’t be added on this server yet: it has no key to keep them with.",
  too_many: `You have ${CALENDAR_MAX_FEEDS} calendars, the most Earshot keeps. Remove one to add another.`,
  too_large: "The file is larger than 2 MB.",
  not_found: "That calendar is already gone.",
  server_error: "Something went wrong on our side. Try again later.",
};

/** A refusal: a fixed code, and fixed words for it. */
function refuse(error: Refusal, message?: string, extra: Record<string, unknown> = {}): Response {
  const words =
    message ?? WORDS[error] ?? feedErrorWords(error as CalendarFeedError, null) ?? "Try again.";
  return noStoreJson(STATUS[error], { error, message: words, ...extra });
}

/** A read of the address that failed: the address's doing, so always 422, in fixed words. */
function unread(code: CalendarFeedError, httpStatus: number | null): Response {
  return noStoreJson(422, { error: code, message: feedErrorWords(code, httpStatus) });
}

/** Requests that only Earshot's own pages may make: same origin, never another site's. */
function sameOrigin(request: Request): boolean {
  return !isCrossSite(request) && request.headers.get("origin") === new URL(request.url).origin;
}

/** What Settings → Calendar shows once a calendar is read: never its contents beyond this. */
function summary(id: string, read: CalendarRead, now: Date) {
  const first: CalendarEvent | null = firstUpcoming(read.events, now);
  return {
    id,
    meetings: read.events.filter((event) => !event.cancelled).length,
    first:
      first === null
        ? null
        : {
            title: first.title,
            startsAt: first.startsAt.toISOString(),
            endsAt: first.endsAt.toISOString(),
          },
    notice: read.tooComplex ? "too_complex" : read.truncated ? "truncated" : null,
  };
}

function stored(result: AddCalendarResult, read: CalendarRead, now: Date): Response {
  return result.ok ? noStoreJson(201, summary(result.id, read, now)) : refuse("too_many");
}

/** POST /api/calendar `{ address }`: reads the address once, then keeps it sealed. */
export async function addCalendarRoute(
  viewer: Viewer,
  request: Request,
  deps: CalendarRouteDeps,
): Promise<Response> {
  try {
    if (!sameOrigin(request)) return refuse("forbidden");
    const body = await readJsonBody(request, ADDRESS_BODY_BYTES);
    const input =
      body && typeof body === "object" && !Array.isArray(body)
        ? (body as Record<string, unknown>).address
        : undefined;
    if (typeof input !== "string") return refuse("invalid_request");
    const checked = parseCalendarAddress(input);
    if (!checked.ok) return refuse("invalid_address", refusalWords(checked.reason));
    const master = await deps.masterKey().catch(() => null);
    if (master === null) return refuse("not_ready");
    // A sixth calendar is refused before the address is read: no request for nothing.
    const kept = await deps.withViewerTenant(listCalendarFeeds, viewer);
    if (kept.length >= CALENDAR_MAX_FEEDS) return refuse("too_many");
    const limit = await deps.rateLimit(`calendar-add:${viewer.user.id}`, ADD_RULE);
    if (!limit.allowed) {
      return refuse("rate_limited", undefined, { retryAfterSeconds: limit.retryAfterSeconds });
    }
    const fetched = await fetchCalendar(checked.url, { fetch: await deps.fetcher() });
    if (fetched.status === "error") return unread(fetched.code, fetched.httpStatus ?? null);
    // A first read sends no validators, so the answer is never a 304.
    if (fetched.status !== "ok") return refuse("parse_failed");
    const now = deps.now();
    const read = parseCalendar(fetched.text, { now });
    if (!read.ok) return unread(read.code, null);
    const result = await deps.withViewerTenant(
      (tx) =>
        addCalendarAddress(tx, {
          master,
          address: checked.url,
          hint: calendarHint(checked.url),
          read,
          etag: fetched.etag,
          lastModified: fetched.lastModified,
          now,
        }),
      viewer,
    );
    return stored(result, read, now);
  } catch {
    return refuse("server_error");
  }
}

/**
 * The body as text, read a chunk at a time and abandoned past `maxBytes`: "too_large", or null
 * when it isn't UTF-8 or can't be read.
 */
async function readText(request: Request, maxBytes: number): Promise<string | "too_large" | null> {
  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) {
    await request.body?.cancel().catch(() => {});
    return "too_large";
  }
  if (!request.body) return null;
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    const reader = request.body.getReader();
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      const chunk: unknown = next.value;
      if (!(chunk instanceof Uint8Array)) {
        await reader.cancel().catch(() => {});
        return null;
      }
      length += chunk.byteLength;
      if (length > maxBytes) {
        await reader.cancel().catch(() => {});
        return "too_large";
      }
      chunks.push(chunk);
    }
  } catch {
    return null;
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** The most of a file's name a calendar keeps as its hint. */
const MAX_FILE_NAME = 80;

/**
 * An upload's hint: its file name (the `x-calendar-file` header, URI-encoded) without any folders
 * or control characters, shortened, or "Uploaded calendar".
 */
export function fileHint(header: string | null): string {
  let name = "";
  if (header !== null) {
    try {
      name = decodeURIComponent(header);
    } catch {
      name = "";
    }
  }
  const slash = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
  let clean = "";
  for (const char of name.slice(slash + 1)) {
    const code = char.codePointAt(0) ?? 0;
    clean += code < 0x20 || (code >= 0x7f && code < 0xa0) ? " " : char;
  }
  clean = clean.trim();
  if (clean.length === 0) return "Uploaded calendar";
  const chars = [...clean];
  return chars.length > MAX_FILE_NAME ? `${chars.slice(0, MAX_FILE_NAME - 1).join("")}…` : clean;
}

/** POST /api/calendar/upload, the .ics file as the body: read once, its meetings kept. */
export async function uploadCalendarRoute(
  viewer: Viewer,
  request: Request,
  deps: CalendarRouteDeps,
): Promise<Response> {
  try {
    if (!sameOrigin(request)) return refuse("forbidden");
    const limit = await deps.rateLimit(`calendar-upload:${viewer.user.id}`, UPLOAD_RULE);
    if (!limit.allowed) {
      await request.body?.cancel().catch(() => {});
      return refuse("rate_limited", undefined, { retryAfterSeconds: limit.retryAfterSeconds });
    }
    const text = await readText(request, CALENDAR_MAX_BYTES);
    if (text === "too_large") return refuse("too_large");
    if (text === null) return refuse("not_calendar", "That file isn’t a calendar.");
    const now = deps.now();
    const read = parseCalendar(text, { now });
    if (!read.ok) {
      return read.code === "not_calendar"
        ? refuse("not_calendar", "That file isn’t a calendar.")
        : refuse(read.code, "Earshot couldn’t read that calendar file.");
    }
    const hint = fileHint(request.headers.get("x-calendar-file"));
    const result = await deps.withViewerTenant(
      (tx) => saveCalendarFile(tx, { kind: "ics_upload", hint, read, now }),
      viewer,
    );
    return stored(result, read, now);
  } catch {
    return refuse("server_error");
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** DELETE /api/calendar/[id]: removes one of the viewer's calendars, and its meetings. */
export async function removeCalendarRoute(
  viewer: Viewer,
  request: Request,
  deps: CalendarRouteDeps,
  id: string,
): Promise<Response> {
  try {
    if (!sameOrigin(request)) return refuse("forbidden");
    if (!UUID.test(id)) return refuse("not_found");
    const removed = await deps.withViewerTenant((tx) => removeCalendarFeed(tx, id), viewer);
    return removed ? noStoreJson(200, { removed: true }) : refuse("not_found");
  } catch {
    return refuse("server_error");
  }
}

/**
 * POST /api/internal/calendar-sync, development only: syncs each of the viewer's addresses to the
 * end now, as the edge Worker's cron would over a few ticks. `next dev` has no cron.
 */
export async function syncCalendarsNowRoute(
  viewer: Viewer,
  request: Request,
  deps: CalendarRouteDeps,
): Promise<Response> {
  if (!deps.development) return new Response(null, { status: 404 });
  try {
    if (!sameOrigin(request)) return refuse("forbidden");
    const feeds = await deps.withViewerTenant(listCalendarFeeds, viewer);
    const [db, fetch, masterKey] = await Promise.all([
      deps.db(),
      deps.fetcher(),
      deps.masterKey().catch(() => null),
    ]);
    const outcomes = [];
    for (const feed of feeds) {
      if (feed.kind !== "ics_url") continue;
      const target = { workspaceId: viewer.workspaceId, feedId: feed.id, userId: viewer.user.id };
      outcomes.push(await syncCalendarFeedNow(target, { db, fetch, masterKey, now: deps.now }));
    }
    return noStoreJson(200, { synced: outcomes.length, outcomes });
  } catch {
    return refuse("server_error");
  }
}
