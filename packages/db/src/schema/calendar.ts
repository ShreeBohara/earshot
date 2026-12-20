import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { bytea, timestamps } from "./columns";
import { workspaceId, workspaceMembers } from "./workspaces";

/**
 * Where a calendar's meetings come from (Phase 7 WP5a, docs/adr/0060): a private ICS address the
 * edge Worker's cron syncs, a `.ics` file uploaded once, or the sample calendar.
 */
export const CALENDAR_FEED_KINDS = ["ics_url", "ics_upload", "sample"] as const;
export type CalendarFeedKind = (typeof CALENDAR_FEED_KINDS)[number];

/**
 * Why a calendar's last sync failed, in fixed codes: the fetch's (`@earshot/calendar`'s
 * `CalendarFetchError`), the parser's, or `no_key` (the address can't be opened: the master key
 * is missing or changed). Never the provider's words.
 */
export const CALENDAR_FEED_ERRORS = [
  "invalid_address",
  "redirect_refused",
  "too_many_redirects",
  "unreachable",
  "timeout",
  "http_status",
  "too_large",
  "wrong_type",
  "not_calendar",
  "parse_failed",
  "no_key",
] as const;
export type CalendarFeedError = (typeof CALENDAR_FEED_ERRORS)[number];

/** What a successful sync left out, if anything: more meetings than kept, or a too-complex series. */
export const CALENDAR_FEED_NOTICES = ["truncated", "too_complex"] as const;
export type CalendarFeedNotice = (typeof CALENDAR_FEED_NOTICES)[number];

/** A calendar person as an event row keeps them. */
export interface CalendarPersonValue {
  readonly email: string;
  readonly name: string | null;
}

const list = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(", "));

/**
 * One calendar of one member's: their meetings are theirs alone (a restrictive policy binds every
 * row to `app.user_id`). An `ics_url` feed holds its address sealed like a CRM credential
 * (`@earshot/keys`' `calendarKeyContext` binds the ciphertext to this row) and shows only `hint`;
 * an upload or the sample holds no address. `sync_state` is a sync in progress, kept between the
 * cron's ticks: the window it cut, how far its steps have read, and the meetings they found.
 */
export const calendarFeeds = pgTable(
  "calendar_feeds",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    userId: text("user_id").notNull(),
    kind: text().$type<CalendarFeedKind>().notNull(),
    /** The address's host and the last four characters of its path, a file's name, or the sample's. */
    hint: text().notNull(),
    // The sealed address (an `ics_url` feed's only), as `envelopeColumns` but nullable.
    ciphertext: bytea(),
    iv: bytea(),
    wrappedDek: bytea("wrapped_dek"),
    dekIv: bytea("dek_iv"),
    /** The last fetch's validators, for a conditional GET. */
    etag: text(),
    lastModified: text("last_modified"),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    /** When the meetings were last replaced: by a sync, an upload, or the sample. */
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    lastError: text("last_error").$type<CalendarFeedError>(),
    /** For `http_status`: the status the address answered with. */
    lastErrorStatus: integer("last_error_status"),
    notice: text().$type<CalendarFeedNotice>(),
    syncDueAt: timestamp("sync_due_at", { withTimezone: true }).notNull().defaultNow(),
    syncLeaseUntil: timestamp("sync_lease_until", { withTimezone: true }),
    syncGeneration: integer("sync_generation").notNull().default(0),
    syncFailures: integer("sync_failures").notNull().default(0),
    syncState: jsonb("sync_state").$type<Record<string, unknown>>(),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: "calendar_feeds_owner_fk",
      columns: [t.workspaceId, t.userId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId],
    }).onDelete("cascade"),
    // Events reference (workspace_id, id), so they can only point inside their own workspace.
    unique("calendar_feeds_workspace_id_id_unique").on(t.workspaceId, t.id),
    // One upload and one sample per member: loading either again replaces its meetings.
    uniqueIndex("calendar_feeds_one_upload")
      .on(t.workspaceId, t.userId, t.kind)
      .where(sql`${t.kind} in ('ics_upload', 'sample')`),
    index("calendar_feeds_sync_due").on(t.syncDueAt, t.id).where(sql`${t.kind} = 'ics_url'`),
    check("calendar_feeds_kind_check", sql`${t.kind} in (${list(CALENDAR_FEED_KINDS)})`),
    check(
      "calendar_feeds_sealed_check",
      sql`(${t.kind} = 'ics_url') = (${t.ciphertext} is not null and ${t.iv} is not null and ${t.wrappedDek} is not null and ${t.dekIv} is not null) and (${t.ciphertext} is null) = (${t.iv} is null) and (${t.iv} is null) = (${t.wrappedDek} is null) and (${t.wrappedDek} is null) = (${t.dekIv} is null)`,
    ),
    check("calendar_feeds_hint_size", sql`char_length(${t.hint}) between 1 and 200`),
    check(
      "calendar_feeds_validators_size",
      sql`coalesce(octet_length(${t.etag}), 0) <= 1024 and coalesce(octet_length(${t.lastModified}), 0) <= 256`,
    ),
    check(
      "calendar_feeds_error_check",
      sql`${t.lastError} is null or ${t.lastError} in (${list(CALENDAR_FEED_ERRORS)})`,
    ),
    check(
      "calendar_feeds_error_status_check",
      sql`${t.lastErrorStatus} is null or (${t.lastError} = 'http_status' and ${t.lastErrorStatus} between 100 and 599)`,
    ),
    check(
      "calendar_feeds_notice_check",
      sql`${t.notice} is null or ${t.notice} in (${list(CALENDAR_FEED_NOTICES)})`,
    ),
    check(
      "calendar_feeds_sync_state_check",
      sql`${t.syncState} is null or (${t.kind} = 'ics_url' and jsonb_typeof(${t.syncState}) = 'object')`,
    ),
  ],
);

/**
 * A meeting from a calendar feed, in UTC, one row per occurrence: a one-off meeting's
 * `recurrence_id` is "", an occurrence of a series has its original start. A sync upserts on
 * (feed, uid, recurrence id), so a meeting keeps its id across syncs (`/meetings/[id]`), and
 * deletes the feed's rows it didn't find. Cancelled occurrences are kept to hide them; reads skip
 * them. Which account a meeting is with is decided when it's read, from the CRM as it is then.
 */
export const calendarEvents = pgTable(
  "calendar_events",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    userId: text("user_id").notNull(),
    feedId: uuid("feed_id").notNull(),
    uid: text().notNull(),
    recurrenceId: text("recurrence_id").notNull().default(""),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    /** The time zone the calendar gave the start in, or null for a floating time. */
    timeZone: text("time_zone"),
    title: text().notNull(),
    location: text(),
    organizerEmail: text("organizer_email"),
    organizerName: text("organizer_name"),
    /** Everyone invited but the organizer: `{ email, name }`, in the calendar's order. */
    attendees: jsonb().$type<CalendarPersonValue[]>().notNull(),
    cancelled: boolean().notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: "calendar_events_owner_fk",
      columns: [t.workspaceId, t.userId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId],
    }).onDelete("cascade"),
    foreignKey({
      name: "calendar_events_feed_fk",
      columns: [t.workspaceId, t.feedId],
      foreignColumns: [calendarFeeds.workspaceId, calendarFeeds.id],
    }).onDelete("cascade"),
    unique("calendar_events_occurrence_unique").on(t.feedId, t.uid, t.recurrenceId),
    index("calendar_events_upcoming").on(t.workspaceId, t.userId, t.startsAt),
    check("calendar_events_span_check", sql`${t.endsAt} >= ${t.startsAt}`),
    check(
      "calendar_events_text_size",
      sql`char_length(${t.uid}) between 1 and 255 and char_length(${t.recurrenceId}) <= 64 and char_length(${t.title}) <= 200 and coalesce(char_length(${t.location}), 0) <= 200 and coalesce(char_length(${t.timeZone}), 0) <= 64`,
    ),
    check(
      "calendar_events_attendees_check",
      sql`jsonb_typeof(${t.attendees}) = 'array' and jsonb_array_length(${t.attendees}) <= 100`,
    ),
  ],
);
