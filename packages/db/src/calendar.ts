// Calendar sources (Phase 7 WP5a, docs/adr/0060): the data layer over calendar_feeds and
// calendar_events, and the sync the edge Worker's cron runs one small step at a time.
//
// A member's calendar is theirs alone: every function here runs in a `withTenant` transaction
// pinned to them, and row-level security (migration 0026) binds every row to app.user_id. An
// address is sealed under the calendar key with a context naming its workspace, member, and row,
// and opened only to fetch it; it is never logged, returned, or put in an error.
//
// A sync, per address, every 15 minutes, a phase per cron tick:
//   1. fetch: open the address, fetch it (a conditional GET while the meetings are fresh: a 304
//      keeps them), and cut it down to the window (`cutCalendar`); the cut is kept on the row;
//   2. step: parse the next units of the cut within a step's work (`parseCalendarStep`),
//      appending the meetings found to the row, until the cut is read;
//   3. store: replace the calendar's meetings with those found, in one transaction and one SQL
//      statement, which applies the caps, upserts on (feed, uid, recurrence id) so a meeting keeps
//      its id, and deletes the rest.
// A failure records a fixed code, keeps the meetings, and tries again later. Every write after the
// claim is fenced by the claim's generation, so a sync that lost its lease changes nothing.
import {
  CALENDAR_MAX_CANCELLED,
  CALENDAR_MAX_EVENTS,
  type CalendarEvent,
  type CalendarFetchError,
  cutCalendar,
  fetchCalendar,
  parseCalendarStep,
  readCalendarCut,
} from "@earshot/calendar";
import { calendarKeyContext, openSecret, sealSecret } from "@earshot/keys/server";
import { and, asc, eq, gt, isNull, lt, lte, or, type SQL, sql } from "drizzle-orm";
import {
  type CalendarFeedError,
  type CalendarFeedKind,
  type CalendarFeedNotice,
  type CalendarPersonValue,
  calendarEvents as e,
  calendarFeeds as f,
  user,
  workspaceMembers,
} from "./schema";
import type { ConnectionSource } from "./sync-store";
import type { syncSweepCandidates } from "./sync-sweep";
import { currentTenant, TENANT_ROLE, withTenant } from "./tenant";
import { sealedOf } from "./vault";

type Tx = Parameters<ConnectionSource>[0];
export type CalendarDb = Parameters<typeof syncSweepCandidates>[0];

/** How often an address is synced. */
export const CALENDAR_SYNC_INTERVAL_MS = 15 * 60_000;
/** The most calendars a member keeps: addresses, an upload, and the sample together. */
export const CALENDAR_MAX_FEEDS = 5;
/** How long a sync phase holds its feed. */
const LEASE_MS = 2 * 60_000;
/**
 * A conditional GET only while the meetings were read in the last six hours: after that the
 * window has moved on, and the calendar is read whole again even if it hasn't changed.
 */
const VALIDATORS_FRESH_MS = 6 * 60 * 60_000;
/** A sync whose window was cut longer ago than this starts again. */
const STALE_SYNC_MS = 60 * 60_000;
/** Retries back off from a minute, doubling, to the sync interval. */
const RETRY_BASE_MS = 60_000;
const MAX_FAILURES = 6;

/** A calendar as Settings → Calendar shows it: never its address, nor its sync's contents. */
export interface CalendarFeedSummary {
  readonly id: string;
  readonly kind: CalendarFeedKind;
  readonly hint: string;
  readonly createdAt: string;
  readonly lastAttemptAt: string | null;
  readonly lastSyncedAt: string | null;
  readonly lastError: CalendarFeedError | null;
  readonly lastErrorStatus: number | null;
  readonly notice: CalendarFeedNotice | null;
  /** True while a sync is part way through its steps. */
  readonly syncing: boolean;
}

/** What a read of a calendar found, to store: `parseCalendar`'s result when it's ok. */
export interface CalendarRead {
  readonly events: readonly CalendarEvent[];
  readonly truncated: boolean;
  readonly tooComplex: boolean;
}

/** A meeting as stored. */
export interface StoredCalendarEvent {
  readonly id: string;
  readonly feedId: string;
  readonly uid: string;
  readonly recurrenceId: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly timeZone: string | null;
  readonly title: string;
  readonly location: string | null;
  readonly organizer: CalendarPersonValue | null;
  readonly attendees: readonly CalendarPersonValue[];
  readonly cancelled: boolean;
}

function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

function rowsOf<T>(result: unknown): T[] {
  return (Array.isArray(result) ? result : ((result as { rows?: T[] }).rows ?? [])) as T[];
}

function noticeOf(read: { truncated: boolean; tooComplex: boolean }): CalendarFeedNotice | null {
  return read.tooComplex ? "too_complex" : read.truncated ? "truncated" : null;
}

/** The viewer's calendars, oldest first. */
export async function listCalendarFeeds(tx: Tx): Promise<CalendarFeedSummary[]> {
  await currentTenant(tx, "listCalendarFeeds");
  const rows = await tx
    .select({
      id: f.id,
      kind: f.kind,
      hint: f.hint,
      createdAt: f.createdAt,
      lastAttemptAt: f.lastAttemptAt,
      lastSyncedAt: f.lastSyncedAt,
      lastError: f.lastError,
      lastErrorStatus: f.lastErrorStatus,
      notice: f.notice,
      syncing: sql<boolean>`${f.syncState} is not null`,
    })
    .from(f)
    .orderBy(asc(f.createdAt), asc(f.id));
  return rows.map((row) => ({
    ...row,
    createdAt: row.createdAt.toISOString(),
    lastAttemptAt: iso(row.lastAttemptAt),
    lastSyncedAt: iso(row.lastSyncedAt),
    syncing: row.syncing === true,
  }));
}

/** The viewer's calendars: how many, to keep them under `CALENDAR_MAX_FEEDS`. */
async function feedCount(tx: Tx): Promise<number> {
  const [row] = await tx.select({ count: sql<number>`count(*)::int` }).from(f);
  return Number(row?.count ?? 0);
}

/**
 * A calendar's meetings replaced by `source`, a JSON array of events as `eventJson` writes them, in
 * one statement: the caps applied (by start, then uid and recurrence id: at most 500 meetings and
 * 100 cancelled occurrences, each occurrence once), each kept occurrence upserted on (feed, uid,
 * recurrence id) so it keeps its id, and the calendar's other rows deleted. Returns how many
 * meetings the source held, before the cap.
 */
async function replaceEvents(
  tx: Tx,
  feed: { readonly id: string; readonly workspaceId: string; readonly userId: string },
  source: SQL,
): Promise<{ readonly meetings: number }> {
  const result = await tx.execute(sql`
    with incoming as (
      select distinct on (r.uid collate "C", r."recurrenceId" collate "C") r.*
      from jsonb_to_recordset(${source}) as r(
        uid text, "recurrenceId" text, "startsAt" timestamptz, "endsAt" timestamptz,
        "timeZone" text, title text, location text, organizer jsonb, attendees jsonb,
        cancelled boolean)
      order by r.uid collate "C", r."recurrenceId" collate "C", r."startsAt"
    ),
    ranked as (
      select i.*, row_number() over (
        partition by i.cancelled
        order by i."startsAt", i.uid collate "C", i."recurrenceId" collate "C"
      ) as n
      from incoming i
    ),
    kept as (
      select * from ranked
      where n <= case when cancelled then ${CALENDAR_MAX_CANCELLED}::int
                      else ${CALENDAR_MAX_EVENTS}::int end
    ),
    upserted as (
      insert into calendar_events (workspace_id, user_id, feed_id, uid, recurrence_id, starts_at,
        ends_at, time_zone, title, location, organizer_email, organizer_name, attendees, cancelled)
      select ${feed.workspaceId}::uuid, ${feed.userId}, ${feed.id}::uuid, k.uid, k."recurrenceId",
        k."startsAt", k."endsAt", k."timeZone", k.title, k.location, k.organizer ->> 'email',
        k.organizer ->> 'name', k.attendees, k.cancelled
      from kept k
      on conflict (feed_id, uid, recurrence_id) do update set
        starts_at = excluded.starts_at, ends_at = excluded.ends_at,
        time_zone = excluded.time_zone, title = excluded.title, location = excluded.location,
        organizer_email = excluded.organizer_email, organizer_name = excluded.organizer_name,
        attendees = excluded.attendees, cancelled = excluded.cancelled, updated_at = now()
      returning 1
    ),
    removed as (
      delete from calendar_events prior
      where prior.feed_id = ${feed.id}::uuid
        and not exists (
          select 1 from kept k where k.uid = prior.uid and k."recurrenceId" = prior.recurrence_id
        )
      returning 1
    )
    select (select count(*) from ranked where not cancelled)::int as meetings,
           (select count(*) from upserted)::int as kept,
           (select count(*) from removed)::int as removed`);
  const [row] = rowsOf<{ meetings: number }>(result);
  return { meetings: Number(row?.meetings ?? 0) };
}

/** An event as the sync keeps it in JSON, and `replaceEvents` reads it. */
function eventJson(event: CalendarEvent) {
  return {
    uid: event.uid,
    recurrenceId: event.recurrenceId,
    startsAt: event.startsAt.toISOString(),
    endsAt: event.endsAt.toISOString(),
    timeZone: event.timeZone,
    title: event.title,
    location: event.location,
    organizer: event.organizer,
    attendees: event.attendees,
    cancelled: event.cancelled,
  };
}

const eventsJson = (events: readonly CalendarEvent[]) =>
  sql`${JSON.stringify(events.map(eventJson))}::jsonb`;

export type AddCalendarResult =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly reason: "too_many" };

/**
 * Adds a private ICS address for the viewer, with the meetings a test fetch just read from it:
 * the address sealed under `master` and bound to the new row, its validators, and the next sync
 * 15 minutes on. `address` must have passed `parseCalendarAddress`.
 */
export async function addCalendarAddress(
  tx: Tx,
  input: {
    readonly master: CryptoKey;
    readonly address: URL;
    readonly hint: string;
    readonly read: CalendarRead;
    readonly etag: string | null;
    readonly lastModified: string | null;
    readonly now: Date;
  },
): Promise<AddCalendarResult> {
  const tenant = await currentTenant(tx, "addCalendarAddress");
  if ((await feedCount(tx)) >= CALENDAR_MAX_FEEDS) return { ok: false, reason: "too_many" };
  const id = crypto.randomUUID();
  const sealed = await sealSecret(
    input.master,
    input.address.href,
    calendarKeyContext({ workspaceId: tenant.workspaceId, userId: tenant.userId, feedId: id }),
  );
  await tx.insert(f).values({
    id,
    workspaceId: tenant.workspaceId,
    userId: tenant.userId,
    kind: "ics_url",
    hint: input.hint,
    ...sealed,
    etag: input.etag,
    lastModified: input.lastModified,
    lastAttemptAt: input.now,
    lastSyncedAt: input.now,
    notice: noticeOf(input.read),
    syncDueAt: new Date(input.now.getTime() + CALENDAR_SYNC_INTERVAL_MS),
  });
  await replaceEvents(
    tx,
    { id, workspaceId: tenant.workspaceId, userId: tenant.userId },
    eventsJson(input.read.events),
  );
  return { ok: true, id };
}

/**
 * Stores an uploaded file's meetings, or the sample calendar's, as the viewer's one calendar of
 * that kind: added the first time, its meetings replaced after. No address is stored.
 */
export async function saveCalendarFile(
  tx: Tx,
  input: {
    readonly kind: "ics_upload" | "sample";
    readonly hint: string;
    readonly read: CalendarRead;
    readonly now: Date;
  },
): Promise<AddCalendarResult> {
  const tenant = await currentTenant(tx, "saveCalendarFile");
  const [existing] = await tx.select({ id: f.id }).from(f).where(eq(f.kind, input.kind)).limit(1);
  const values = {
    hint: input.hint,
    lastAttemptAt: input.now,
    lastSyncedAt: input.now,
    lastError: null,
    lastErrorStatus: null,
    notice: noticeOf(input.read),
  };
  let id: string;
  if (existing) {
    id = existing.id;
    await tx.update(f).set(values).where(eq(f.id, id));
  } else {
    if ((await feedCount(tx)) >= CALENDAR_MAX_FEEDS) return { ok: false, reason: "too_many" };
    id = crypto.randomUUID();
    await tx.insert(f).values({
      id,
      workspaceId: tenant.workspaceId,
      userId: tenant.userId,
      kind: input.kind,
      ...values,
    });
  }
  await replaceEvents(
    tx,
    { id, workspaceId: tenant.workspaceId, userId: tenant.userId },
    eventsJson(input.read.events),
  );
  return { ok: true, id };
}

/** Removes one of the viewer's calendars, and its meetings with it. False if there's no such one. */
export async function removeCalendarFeed(tx: Tx, id: string): Promise<boolean> {
  await currentTenant(tx, "removeCalendarFeed");
  if (!UUID.test(id)) return false;
  const removed = await tx.delete(f).where(eq(f.id, id)).returning({ id: f.id });
  return removed.length > 0;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const eventColumns = {
  id: e.id,
  feedId: e.feedId,
  uid: e.uid,
  recurrenceId: e.recurrenceId,
  startsAt: e.startsAt,
  endsAt: e.endsAt,
  timeZone: e.timeZone,
  title: e.title,
  location: e.location,
  organizerEmail: e.organizerEmail,
  organizerName: e.organizerName,
  attendees: e.attendees,
  cancelled: e.cancelled,
};

function storedEvent(row: {
  id: string;
  feedId: string;
  uid: string;
  recurrenceId: string;
  startsAt: Date;
  endsAt: Date;
  timeZone: string | null;
  title: string;
  location: string | null;
  organizerEmail: string | null;
  organizerName: string | null;
  attendees: CalendarPersonValue[];
  cancelled: boolean;
}): StoredCalendarEvent {
  const { organizerEmail, organizerName, ...rest } = row;
  return {
    ...rest,
    organizer: organizerEmail === null ? null : { email: organizerEmail, name: organizerName },
    attendees: Array.isArray(row.attendees) ? row.attendees : [],
  };
}

/**
 * The viewer's meetings that haven't ended by `from` and start before `to`, soonest first,
 * cancelled ones left out: at most `limit`.
 */
export async function upcomingCalendarEvents(
  tx: Tx,
  window: { readonly from: Date; readonly to: Date; readonly limit: number },
): Promise<StoredCalendarEvent[]> {
  await currentTenant(tx, "upcomingCalendarEvents");
  const rows = await tx
    .select(eventColumns)
    .from(e)
    .where(and(eq(e.cancelled, false), gt(e.endsAt, window.from), lt(e.startsAt, window.to)))
    .orderBy(asc(e.startsAt), asc(e.id))
    .limit(Math.max(0, Math.min(1_000, Math.floor(window.limit))));
  return rows.map(storedEvent);
}

/** One of the viewer's meetings by id, or null: another member's never comes back. */
export async function calendarEventById(tx: Tx, id: string): Promise<StoredCalendarEvent | null> {
  await currentTenant(tx, "calendarEventById");
  if (!UUID.test(id)) return null;
  const [row] = await tx.select(eventColumns).from(e).where(eq(e.id, id)).limit(1);
  return row ? storedEvent(row) : null;
}

/**
 * The addresses of a workspace's members, for the matching rule's own domains. Read on the owner
 * connection: the tenant role can't read users. At most 1,000.
 */
export async function workspaceMemberAddresses(
  db: CalendarDb,
  workspaceId: string,
): Promise<string[]> {
  if (!UUID.test(workspaceId)) return [];
  const rows = await db
    .select({ email: user.email })
    .from(workspaceMembers)
    .innerJoin(user, eq(user.id, workspaceMembers.userId))
    .where(eq(workspaceMembers.workspaceId, workspaceId))
    .orderBy(asc(user.email))
    .limit(1_000);
  return rows.map((row) => row.email);
}

/** A calendar due a sync phase, as the cron finds it: ids only. */
export interface CalendarSyncTarget {
  readonly workspaceId: string;
  readonly feedId: string;
  readonly userId: string;
}

/** Addresses due a sync phase, oldest due first, at most `limit` (and never more than 20). */
export async function dueCalendarFeeds(
  db: CalendarDb,
  now: Date,
  limit: number,
): Promise<CalendarSyncTarget[]> {
  return db.transaction(async (tx) => {
    await tx.execute(sql.raw(`set local role ${TENANT_ROLE}`));
    const result: unknown = await tx.execute(
      sql`select workspace_id::text as "workspaceId", feed_id::text as "feedId", user_id as "userId" from public.calendar_feeds_due(${now.toISOString()}::timestamptz, ${Math.floor(limit)}::integer)`,
    );
    return rowsOf<CalendarSyncTarget>(result);
  });
}

export interface CalendarSyncOptions {
  readonly db: CalendarDb;
  /** Sends the fetch's requests: workerd's `globalThis.fetch`, `nodeCalendarFetch()`, or a fake. */
  readonly fetch: (request: Request) => Promise<Response>;
  /** The calendar key (`calendarMasterKey`), or null when none is configured. */
  readonly masterKey: CryptoKey | null;
  readonly now?: () => Date;
  /** Runs the phase whether or not the calendar is due (a development "sync now"). */
  readonly force?: boolean;
}

/**
 * What a phase did: `idle` (not due, leased, or gone), `fetched` (read and cut; steps follow),
 * `stepped`, `synced` (meetings replaced), `unchanged` (a 304: the meetings stand), `restarted`
 * (a stale sync dropped; it starts again), or `failed` (a fixed code recorded; the meetings stand).
 */
export type CalendarSyncOutcome =
  | "idle"
  | "fetched"
  | "stepped"
  | "synced"
  | "unchanged"
  | "restarted"
  | "failed";

/** A sync in progress, as `sync_state` holds it (its `events` are appended in SQL, never read). */
interface SyncState {
  readonly now: string;
  readonly cut: unknown;
  readonly next: number | null;
  readonly spent: number;
  readonly truncated: boolean;
  readonly tooComplex: boolean;
  readonly etag: string | null;
  readonly lastModified: string | null;
}

function readState(value: unknown): SyncState | null {
  const state = typeof value === "string" ? (JSON.parse(value) as unknown) : value;
  if (typeof state !== "object" || state === null) return null;
  const s = state as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  if (typeof s.now !== "string" || Number.isNaN(Date.parse(s.now))) return null;
  if (s.next !== null && (typeof s.next !== "number" || !Number.isInteger(s.next))) return null;
  if (typeof s.spent !== "number" || !Number.isFinite(s.spent)) return null;
  return {
    now: s.now,
    cut: s.cut,
    next: s.next as number | null,
    spent: s.spent,
    truncated: s.truncated === true,
    tooComplex: s.tooComplex === true,
    etag: text(s.etag),
    lastModified: text(s.lastModified),
  };
}

/**
 * Runs one phase of one calendar's sync: claims it, then fetches and cuts it, reads its next
 * step, or stores what its steps found. Never throws for the calendar's sake: a failure is
 * recorded as a fixed code and the meetings stand.
 */
export async function syncCalendarFeed(
  target: CalendarSyncTarget,
  options: CalendarSyncOptions,
): Promise<CalendarSyncOutcome> {
  const clock = options.now ?? (() => new Date());
  const tenant = { workspaceId: target.workspaceId, userId: target.userId };
  const now = clock();
  const claim = await withTenant(options.db, tenant, async (tx) => {
    const [row] = await tx
      .update(f)
      .set({
        syncLeaseUntil: new Date(now.getTime() + LEASE_MS),
        syncGeneration: sql`${f.syncGeneration} + 1`,
        updatedAt: sql`${f.updatedAt}`,
      })
      .where(
        and(
          eq(f.id, target.feedId),
          eq(f.kind, "ics_url"),
          options.force ? undefined : lte(f.syncDueAt, now),
          or(isNull(f.syncLeaseUntil), lte(f.syncLeaseUntil, now)),
        ),
      )
      .returning({
        generation: f.syncGeneration,
        ciphertext: f.ciphertext,
        iv: f.iv,
        wrappedDek: f.wrappedDek,
        dekIv: f.dekIv,
        etag: f.etag,
        lastModified: f.lastModified,
        lastSyncedAt: f.lastSyncedAt,
        failures: f.syncFailures,
        // The sync's meetings so far stay in the database.
        state: sql<unknown>`${f.syncState} - 'events'`,
      });
    return row ?? null;
  });
  if (claim === null) return "idle";
  const held = claim;
  const fenced = and(eq(f.id, target.feedId), eq(f.syncGeneration, held.generation));
  const write = (values: Partial<typeof f.$inferInsert>) =>
    withTenant(options.db, tenant, (tx) =>
      tx
        .update(f)
        .set({ syncLeaseUntil: null, ...values })
        .where(fenced),
    );
  const fail = async (code: CalendarFeedError, status?: number): Promise<"failed"> => {
    const failures = Math.min(MAX_FAILURES, held.failures + 1);
    await write({
      lastError: code,
      lastErrorStatus: code === "http_status" ? (status ?? null) : null,
      lastAttemptAt: clock(),
      syncFailures: failures,
      syncState: null,
      syncDueAt: new Date(
        clock().getTime() +
          Math.min(CALENDAR_SYNC_INTERVAL_MS, RETRY_BASE_MS * 2 ** (failures - 1)),
      ),
    });
    return "failed";
  };

  try {
    const state = held.state === null ? null : readState(held.state);
    if (state === null) return await fetchPhase();
    if (now.getTime() - Date.parse(state.now) > STALE_SYNC_MS) {
      await write({ syncState: null, syncDueAt: now });
      return "restarted";
    }
    return state.next === null ? await storePhase(state) : await stepPhase(state, state.next);
  } catch {
    return fail("parse_failed");
  }

  async function fetchPhase(): Promise<CalendarSyncOutcome> {
    const { ciphertext, iv, wrappedDek, dekIv } = held;
    if (options.masterKey === null || !ciphertext || !iv || !wrappedDek || !dekIv) {
      return fail("no_key");
    }
    let address: string;
    try {
      address = await openSecret(
        options.masterKey,
        sealedOf({ ciphertext, iv, wrappedDek, dekIv }),
        calendarKeyContext(target),
      );
    } catch {
      return fail("no_key");
    }
    const fresh =
      held.lastSyncedAt !== null &&
      now.getTime() - held.lastSyncedAt.getTime() < VALIDATORS_FRESH_MS;
    const result = await fetchCalendar(address, {
      fetch: options.fetch,
      etag: fresh ? held.etag : null,
      lastModified: fresh ? held.lastModified : null,
    });
    if (result.status === "not_modified") {
      await write({
        lastAttemptAt: now,
        lastError: null,
        lastErrorStatus: null,
        syncFailures: 0,
        syncDueAt: new Date(now.getTime() + CALENDAR_SYNC_INTERVAL_MS),
      });
      return "unchanged";
    }
    if (result.status === "error") return fail(feedError(result.code), result.httpStatus);
    const cut = cutCalendar(result.text, { now });
    if (cut === null) return fail("not_calendar");
    const state = {
      now: now.toISOString(),
      cut,
      next: cut.units.length === 0 ? null : 0,
      spent: 0,
      truncated: cut.truncated,
      tooComplex: cut.tooComplex,
      etag: result.etag,
      lastModified: result.lastModified,
      events: [],
    };
    await write({ syncState: state, lastAttemptAt: now, syncDueAt: now });
    return "fetched";
  }

  async function stepPhase(state: SyncState, from: number): Promise<CalendarSyncOutcome> {
    const cut = readCalendarCut(state.cut);
    if (cut === null) {
      await write({ syncState: null, syncDueAt: now });
      return "restarted";
    }
    const step = parseCalendarStep(cut, { now: new Date(state.now), from, spent: state.spent });
    if (!step.ok) return fail(step.code);
    const patch = {
      next: step.next,
      spent: step.spent,
      truncated: state.truncated || step.truncated,
      tooComplex: state.tooComplex || step.tooComplex,
    };
    await withTenant(options.db, tenant, (tx) =>
      tx
        .update(f)
        .set({
          syncLeaseUntil: null,
          syncDueAt: now,
          syncState: sql`(${f.syncState} || ${JSON.stringify(patch)}::jsonb) || jsonb_build_object('events', coalesce(${f.syncState} -> 'events', '[]'::jsonb) || ${JSON.stringify(step.events.map(eventJson))}::jsonb)`,
        })
        .where(fenced),
    );
    return "stepped";
  }

  async function storePhase(state: SyncState): Promise<CalendarSyncOutcome> {
    return withTenant(options.db, tenant, async (tx) => {
      const [row] = await tx.select({ id: f.id }).from(f).where(fenced).for("update");
      if (!row) return "idle" as const;
      const { meetings } = await replaceEvents(
        tx,
        { id: target.feedId, workspaceId: target.workspaceId, userId: target.userId },
        sql`(select coalesce(feed.sync_state -> 'events', '[]'::jsonb) from calendar_feeds feed where feed.id = ${target.feedId}::uuid)`,
      );
      const done = clock();
      await tx
        .update(f)
        .set({
          etag: state.etag,
          lastModified: state.lastModified,
          lastAttemptAt: done,
          lastSyncedAt: done,
          lastError: null,
          lastErrorStatus: null,
          notice: noticeOf({
            truncated: state.truncated || meetings > CALENDAR_MAX_EVENTS,
            tooComplex: state.tooComplex,
          }),
          syncFailures: 0,
          syncState: null,
          syncLeaseUntil: null,
          syncDueAt: new Date(done.getTime() + CALENDAR_SYNC_INTERVAL_MS),
        })
        .where(fenced);
      return "synced" as const;
    });
  }
}

/** A fetch's error as a feed records it: the same fixed codes. */
function feedError(code: CalendarFetchError): CalendarFeedError {
  return code;
}

/**
 * The cron's calendar work for one tick: a phase each for the addresses most overdue, at most
 * `limit` of them (docs/adr/0060 has each phase's measured CPU time).
 */
export async function syncDueCalendarFeeds(
  options: CalendarSyncOptions & { readonly limit: number },
): Promise<CalendarSyncOutcome[]> {
  const targets = await dueCalendarFeeds(options.db, options.now?.() ?? new Date(), options.limit);
  const outcomes: CalendarSyncOutcome[] = [];
  for (const target of targets) outcomes.push(await syncCalendarFeed(target, options));
  return outcomes;
}

/**
 * Development only: runs a calendar's sync to its end now, phase after phase, due or not (at most
 * `maxPhases`). Returns the last phase's outcome.
 */
export async function syncCalendarFeedNow(
  target: CalendarSyncTarget,
  options: CalendarSyncOptions,
  maxPhases = 40,
): Promise<CalendarSyncOutcome> {
  let outcome: CalendarSyncOutcome = "idle";
  for (let phase = 0; phase < maxPhases; phase++) {
    outcome = await syncCalendarFeed(target, { ...options, force: true });
    if (outcome !== "fetched" && outcome !== "stepped" && outcome !== "restarted") break;
  }
  return outcome;
}
