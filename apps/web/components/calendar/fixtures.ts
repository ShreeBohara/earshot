// Fixtures for Settings → Calendar's stories (Phase 7 WP5a): a rep's calendars and next meetings
// on Saturday, December 19, 2026, with the sample account histories' companies. Stories only:
// nothing in the app imports this.
import type { CalendarFeedSummary, Meeting, MeetingPerson } from "./types";

const id = (n: number) => `01a1c6e2-0000-7000-8000-${String(n).padStart(12, "0")}`;

/** The server's clock when it read these. */
export const NOW = "2026-12-19T15:00:00.000Z";
const minutesAgo = (m: number) => new Date(Date.parse(NOW) - m * 60_000).toISOString();

const ATLAS = { id: id(5), name: "Atlas Freight" };
const ACME = { id: id(11), name: "Acme Dynamics" };
const GLOBELEX = { id: id(27), name: "Globelex Systems" };
const SUMMIT = { id: id(45), name: "Summit Ridge Medical" };

function feed(n: number, fields: Partial<CalendarFeedSummary>): CalendarFeedSummary {
  return {
    id: id(100 + n),
    kind: "ics_url",
    hint: "calendar.google.com/….ics",
    createdAt: minutesAgo(3 * 24 * 60),
    lastAttemptAt: minutesAgo(4),
    lastSyncedAt: minutesAgo(4),
    lastError: null,
    lastErrorStatus: null,
    notice: null,
    syncing: false,
    ...fields,
  };
}

/** A calendar address, read four minutes ago. */
export const SYNCED = feed(1, {});

/** An address whose last read failed: the calendar's server said 404. */
export const FAILING = feed(2, {
  hint: "outlook.office365.com/….ics",
  lastAttemptAt: minutesAgo(2),
  lastSyncedAt: minutesAgo(26 * 60),
  lastError: "http_status",
  lastErrorStatus: 404,
});

/** An address added a moment ago, part way through its first read. */
export const SYNCING = feed(3, {
  hint: "p52-caldav.icloud.com/….ics",
  createdAt: minutesAgo(1),
  lastSyncedAt: null,
  syncing: true,
});

/** An address with more meetings in the next two weeks than Earshot keeps. */
export const TRUNCATED = feed(4, { notice: "truncated" });

/** An .ics file, read once. */
export const UPLOAD = feed(5, {
  kind: "ics_upload",
  hint: "Work calendar.ics",
  lastAttemptAt: minutesAgo(90),
  lastSyncedAt: minutesAgo(90),
});

/** The sample calendar. */
export const SAMPLE = feed(6, {
  kind: "sample",
  hint: "Sample calendar",
  lastAttemptAt: minutesAgo(12),
  lastSyncedAt: minutesAgo(12),
});

export const FEEDS = [SYNCED, FAILING, UPLOAD] as const;

const REP = "dana@earshot.example";
const colleague = (email: string, organizer = false): MeetingPerson => ({
  email,
  name: null,
  organizer,
  kind: "colleague",
  contact: null,
  accountId: null,
});
const contact = (
  n: number,
  name: string,
  title: string,
  email: string,
  account: { id: string },
): MeetingPerson => ({
  email,
  name,
  organizer: false,
  kind: "contact",
  contact: { id: id(200 + n), name, title },
  accountId: account.id,
});

export const MEETINGS: readonly Meeting[] = [
  {
    id: id(301),
    title: "Atlas Freight: renewal check-in",
    startsAt: "2026-12-21T16:00:00.000Z",
    endsAt: "2026-12-21T16:30:00.000Z",
    timeZone: "America/Chicago",
    location: "Zoom",
    account: { ...ATLAS, reason: "contact_email" },
    alsoWith: [],
    people: [
      colleague(REP, true),
      contact(
        41,
        "Signe Lindqvist",
        "Chief Operating Officer",
        "signe@atlas-freight.example",
        ATLAS,
      ),
    ],
  },
  {
    id: id(302),
    title: "Summit Ridge Medical: pilot review",
    startsAt: "2026-12-22T14:00:00.000Z",
    endsAt: "2026-12-22T15:00:00.000Z",
    timeZone: "America/New_York",
    location: null,
    account: { ...SUMMIT, reason: "contact_email" },
    alsoWith: [{ ...ATLAS, reason: "contact_email" }],
    people: [
      colleague(REP, true),
      contact(
        91,
        "Greta Costa",
        "Head of Engineering",
        "greta@summit-ridge-medical.example",
        SUMMIT,
      ),
      contact(
        106,
        "Yara Yilmaz",
        "Chief Financial Officer",
        "yara@summit-ridge-medical.example",
        SUMMIT,
      ),
      contact(147, "Emeka Zielinski", "Operations Manager", "emeka@atlas-freight.example", ATLAS),
    ],
  },
  {
    id: id(303),
    title: "Globelex Systems: security questionnaire",
    startsAt: "2026-12-23T09:30:00.000Z",
    endsAt: "2026-12-23T10:00:00.000Z",
    timeZone: "Europe/Berlin",
    location: null,
    account: { ...GLOBELEX, reason: "domain" },
    alsoWith: [],
    people: [
      colleague(REP, true),
      {
        email: "procurement@globelex-systems.example",
        name: null,
        organizer: false,
        kind: "domain",
        contact: null,
        accountId: GLOBELEX.id,
      },
    ],
  },
  {
    id: id(304),
    title: "Pipeline review",
    startsAt: "2026-12-23T17:00:00.000Z",
    endsAt: "2026-12-23T17:45:00.000Z",
    timeZone: null,
    location: null,
    account: null,
    alsoWith: [],
    people: [colleague("lee@earshot.example", true), colleague(REP)],
  },
  {
    id: id(305),
    title: "Acme Dynamics weekly sync with a much longer title than usual, so it wraps on a phone",
    startsAt: "2026-12-24T15:00:00.000Z",
    endsAt: "2026-12-24T15:30:00.000Z",
    timeZone: null,
    location: null,
    account: { ...ACME, reason: "contact_email" },
    alsoWith: [],
    people: [
      colleague(REP, true),
      contact(45, "Dana Lee", "General Manager", "dana.lee@acme-dynamics.example", ACME),
      contact(89, "Preeya Nair", "Operations Manager", "preeya.nair@acme-dynamics.example", ACME),
    ],
  },
];
