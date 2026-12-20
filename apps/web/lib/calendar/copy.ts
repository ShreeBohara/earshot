// What Settings → Calendar says (Phase 7 WP5a, docs/adr/0060): fixed words for every code a
// calendar's address, fetch, or sync can fail with. Never the address, and never what the calendar
// provider answered: an error page can quote the address, and its words aren't Earshot's.
import type { AddressRefusal } from "@earshot/calendar";
import type { CalendarFeedSummary } from "@earshot/db";
import { clockLabel } from "../accounts/copy";
import { formatRelative } from "../format";

export type CalendarFeedError = NonNullable<CalendarFeedSummary["lastError"]>;
export type CalendarFeedNotice = NonNullable<CalendarFeedSummary["notice"]>;
export type CalendarFeedKind = CalendarFeedSummary["kind"];

const FEED_ERRORS: Record<CalendarFeedError, string> = {
  invalid_address: "The address isn’t one Earshot can read.",
  redirect_refused: "The address sent Earshot somewhere it won’t follow.",
  too_many_redirects: "The address redirected too many times.",
  unreachable: "Earshot couldn’t reach the address.",
  timeout: "The address took too long to answer.",
  http_status: "The address answered with an error.",
  too_large: "The calendar is larger than 2 MB.",
  wrong_type: "The address answered with something other than a calendar.",
  not_calendar: "The address answered, but not with a calendar.",
  parse_failed: "Earshot couldn’t read the calendar.",
  no_key: "Earshot can’t open the saved address on this server.",
};

/** A failed fetch or sync, in fixed words: "The address answered with an error (404)." */
export function feedErrorWords(code: CalendarFeedError, status?: number | null): string {
  if (code === "http_status" && typeof status === "number") {
    return `The address answered with an error (${status}).`;
  }
  return FEED_ERRORS[code];
}

const REFUSALS: Record<AddressRefusal, string> = {
  malformed: "Paste the calendar’s whole address, starting with https:// or webcal://.",
  scheme: "Earshot reads calendar addresses that start with https:// or webcal://.",
  port: "Earshot reads calendar addresses on the standard https port only.",
  credentials: "Take the user name and password out of the address.",
  ip_address: "Use the calendar’s web address, not a numeric one.",
  local_name: "That address isn’t on the public internet.",
  single_label: "That address isn’t on the public internet.",
  invalid_host: "That address’s host name isn’t one Earshot can read.",
};

/** Why an address was refused before Earshot fetched anything. */
export function refusalWords(reason: AddressRefusal): string {
  return REFUSALS[reason];
}

/** What a sync left out, if anything. */
export function noticeWords(notice: CalendarFeedNotice): string {
  return notice === "truncated"
    ? "More than 500 meetings fall in the next two weeks: Earshot keeps the 500 soonest."
    : "Some repeating meetings were too complicated to read, and are left out.";
}

/** What kind of calendar a row is. */
export function kindWords(kind: CalendarFeedKind): string {
  return kind === "ics_url"
    ? "Calendar address"
    : kind === "ics_upload"
      ? "Uploaded file"
      : "Sample";
}

/** "1 meeting", "12 meetings". */
export function meetingCount(count: number): string {
  return `${count} meeting${count === 1 ? "" : "s"}`;
}

/** Why a meeting is linked to its account. */
export function reasonWords(reason: "contact_email" | "domain"): string {
  return reason === "contact_email" ? "by a contact’s email" : "by email domain";
}

export const CALENDAR_COPY = {
  title: "Calendar",
  intro:
    "Earshot reads your calendar to link each meeting to its account. Only you see your meetings.",
  addTitle: "Add a calendar",
  addressLabel: "Private calendar address",
  addressHelp:
    "In Google Calendar, copy “Secret address in iCal format” from the calendar’s settings. In Outlook, publish the calendar and copy its ICS link; in iCloud, make the calendar public and copy its link.",
  addressKept:
    "Earshot keeps the address encrypted, shows only its host, and reads it about every 15 minutes.",
  uploadLabel: "Or upload an .ics file",
  uploadHelp:
    "A file is read once: its meetings stay until you upload another or remove it. Up to 2 MB.",
  listTitle: "Your calendars",
  noCalendars: "No calendars yet. Add one above, or load the sample calendar to see how it works.",
  meetingsTitle: "Next meetings",
  noMeetings: "No meetings in the next two weeks.",
  noAccount: "No account matched",
  removeConfirm: "Remove this calendar? Its meetings are removed from Earshot too.",
} as const;

const formats = new Map<string, Intl.DateTimeFormat>();

function dayFormat(utc: boolean): Intl.DateTimeFormat {
  const key = String(utc);
  let format = formats.get(key);
  if (!format) {
    const options: Intl.DateTimeFormatOptions = {
      weekday: "short",
      month: "short",
      day: "numeric",
    };
    format = new Intl.DateTimeFormat("en-US", utc ? { ...options, timeZone: "UTC" } : options);
    formats.set(key, format);
  }
  return format;
}

/**
 * When a meeting is, in the viewer's zone (in UTC for the server's render): "Sat, Dec 20, 3:00 pm
 * – 3:45 pm".
 */
export function meetingWhen(startsAt: string, endsAt: string, utc = false): string {
  return `${dayFormat(utc).format(new Date(startsAt))}, ${clockLabel(startsAt, utc)} – ${clockLabel(endsAt, utc)}`;
}

/** What Settings → Calendar says about a calendar's last read, and anything wrong with it. */
export function feedStatus(
  feed: CalendarFeedSummary,
  now: string,
): { readonly line: string; readonly problem: string | null; readonly notice: string | null } {
  const ago = (iso: string) => formatRelative(iso, new Date(now));
  const notice = feed.notice === null ? null : noticeWords(feed.notice);
  if (feed.kind === "sample") {
    return { line: `Loaded ${ago(feed.lastSyncedAt ?? feed.createdAt)}`, problem: null, notice };
  }
  if (feed.kind === "ics_upload") {
    return { line: `Read ${ago(feed.lastSyncedAt ?? feed.createdAt)}`, problem: null, notice };
  }
  const synced = feed.lastSyncedAt === null ? "Not synced yet" : `Synced ${ago(feed.lastSyncedAt)}`;
  if (feed.lastError !== null) {
    return {
      line: feed.lastSyncedAt === null ? "Not synced yet" : `Last synced ${ago(feed.lastSyncedAt)}`,
      problem: feedErrorWords(feed.lastError, feed.lastErrorStatus),
      notice: null,
    };
  }
  return { line: feed.syncing ? `${synced} · syncing now` : synced, problem: null, notice };
}

/** What adding or uploading a calendar found, once it's kept. */
export function savedWords(
  saved: {
    readonly meetings: number;
    readonly first: {
      readonly title: string;
      readonly startsAt: string;
      readonly endsAt: string;
    } | null;
    readonly notice: CalendarFeedNotice | null;
  },
  verb: "Added" | "Uploaded",
): string {
  const first =
    saved.first === null
      ? "It has no meetings in the next two weeks."
      : `Its first meeting: ${saved.first.title}, ${meetingWhen(saved.first.startsAt, saved.first.endsAt)}.`;
  const notice = saved.notice === null ? "" : ` ${noticeWords(saved.notice)}`;
  return `${verb}, with ${meetingCount(saved.meetings)} in the next two weeks. ${first}${notice}`;
}
