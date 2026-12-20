// The largest calendar Earshot reads: just under the 2 MB cap, built the way five years of a busy
// Outlook or Google calendar looks. Generated (from a fixed seed), so the repository doesn't hold
// 2 MB of fixture: thousands of past meetings with long descriptions and folded lines, the time
// zones Outlook writes (rules from 1601), dozens of series that began years ago with their
// exceptions, and a fortnight of meetings ahead. The parser's CPU budget is measured on this
// (scripts/bench.ts, docs/adr/0060).
import { CALENDAR_MAX_BYTES } from "../src/fetch";

const DAY_MS = 86_400_000;

/** A small, seeded random number generator (mulberry32). */
export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** A UTC instant as ICS writes it: 20260302T150000Z. */
export function utc(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00Z`;
}

/** A wall-clock time as ICS writes it, without a zone: 20260302T090000. */
export function wall(ms: number): string {
  return utc(ms).slice(0, -1);
}

/** Folds a line at 75 characters, as RFC 5545 asks. */
export function fold(line: string): string {
  if (line.length <= 75) return line;
  const parts = [line.slice(0, 75)];
  for (let i = 75; i < line.length; i += 74) parts.push(` ${line.slice(i, i + 74)}`);
  return parts.join("\r\n");
}

const ZONES: Record<string, readonly string[]> = {
  "Eastern Standard Time": ["-0500", "-0400", "BYDAY=1SU;BYMONTH=11", "BYDAY=2SU;BYMONTH=3"],
  "Pacific Standard Time": ["-0800", "-0700", "BYDAY=1SU;BYMONTH=11", "BYDAY=2SU;BYMONTH=3"],
  "W. Europe Standard Time": ["+0100", "+0200", "BYDAY=-1SU;BYMONTH=10", "BYDAY=-1SU;BYMONTH=3"],
};

function zoneLines(): string[] {
  const lines: string[] = [];
  for (const [tzid, [standard, daylight, toStandard, toDaylight]] of Object.entries(ZONES)) {
    lines.push(
      "BEGIN:VTIMEZONE",
      `TZID:${tzid}`,
      "BEGIN:STANDARD",
      "DTSTART:16010101T030000",
      `TZOFFSETFROM:${daylight}`,
      `TZOFFSETTO:${standard}`,
      `RRULE:FREQ=YEARLY;INTERVAL=1;${toStandard}`,
      "END:STANDARD",
      "BEGIN:DAYLIGHT",
      "DTSTART:16010101T020000",
      `TZOFFSETFROM:${standard}`,
      `TZOFFSETTO:${daylight}`,
      `RRULE:FREQ=YEARLY;INTERVAL=1;${toDaylight}`,
      "END:DAYLIGHT",
      "END:VTIMEZONE",
    );
  }
  return lines;
}

const WORDS = (
  "renewal pricing security review onboarding rollout pilot budget forecast procurement " +
  "legal redlines integration timeline sponsor champion success plan expansion training " +
  "migration roadmap feedback escalation quarterly business review contract scope"
).split(" ");

function sentence(next: () => number, words: number): string {
  const out: string[] = [];
  for (let i = 0; i < words; i++) out.push(WORDS[Math.floor(next() * WORDS.length)] ?? "review");
  return out.join(" ");
}

function people(next: () => number, count: number): string[] {
  const lines: string[] = [];
  for (let i = 0; i < count; i++) {
    const n = Math.floor(next() * 400);
    const company = `customer-${Math.floor(next() * 60)}.example`;
    lines.push(
      fold(
        `ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;CN=Person ${n};X-NUM-GUESTS=0:mailto:person.${n}@${company}`,
      ),
    );
  }
  return lines;
}

function event(
  next: () => number,
  uid: string,
  start: string,
  end: string,
  extra: readonly string[] = [],
  internal = false,
): string[] {
  if (internal) {
    // A meeting among colleagues, as Google writes it: no invitation text, no reminder.
    return [
      "BEGIN:VEVENT",
      `DTSTART:${start.slice(start.indexOf(":") + 1)}`,
      end,
      "DTSTAMP:20260101T000000Z",
      `UID:${uid}`,
      "CREATED:20250101T000000Z",
      "LAST-MODIFIED:20250101T000000Z",
      "SEQUENCE:0",
      "STATUS:CONFIRMED",
      fold(`SUMMARY:${sentence(next, 3)}`),
      "TRANSP:OPAQUE",
      "ORGANIZER;CN=Rep:mailto:rep@seller.example",
      ...people(next, 1 + Math.floor(next() * 3)),
      "END:VEVENT",
    ];
  }
  return [
    "BEGIN:VEVENT",
    `UID:${uid}`,
    "DTSTAMP:20260101T000000Z",
    start,
    end,
    ...extra,
    fold(`SUMMARY:${sentence(next, 4)}`),
    fold(`DESCRIPTION:${sentence(next, 40).replaceAll(" ", "\\n")}`),
    "LOCATION:Microsoft Teams Meeting",
    "ORGANIZER;CN=Rep:mailto:rep@seller.example",
    ...people(next, 2 + Math.floor(next() * 6)),
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "TRIGGER:-PT15M",
    "DESCRIPTION:Reminder",
    "END:VALARM",
    "END:VEVENT",
  ];
}

/** The first day on or after `day` (midnight UTC) a weekday. */
function onOrAfter(day: number, weekday: number): number {
  return day + ((weekday - new Date(day).getUTCDay() + 7) % 7) * DAY_MS;
}

/** The first day on or after `day` that the series' rule (by its index, below) picks. */
function firstOccurrence(rule: number, day: number): number {
  const date = new Date(day);
  const nextMonth = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  switch (rule) {
    case 0: {
      const weekday = date.getUTCDay();
      return weekday === 0 ? day + DAY_MS : weekday === 6 ? day + 2 * DAY_MS : day;
    }
    case 1:
      return onOrAfter(day, 2);
    case 2:
      return onOrAfter(day, 4);
    case 3:
      return onOrAfter(nextMonth, 1);
    case 4: {
      // The month's last weekday.
      const last = nextMonth - DAY_MS;
      const weekday = new Date(last).getUTCDay();
      return weekday === 0 ? last - 2 * DAY_MS : weekday === 6 ? last - DAY_MS : last;
    }
    default:
      return onOrAfter(day, 3);
  }
}

export interface LargeCalendarOptions {
  /** How long the file grows: past meetings fill it to a little under this. */
  readonly maxBytes?: number;
  /** How many recurring series, begun one to five years ago. */
  readonly series?: number;
  /** How many one-off meetings in the fortnight ahead. */
  readonly ahead?: number;
}

/**
 * The calendar as of `now`: by default the largest (60 series, 150 meetings ahead, 2 MB less
 * 16 KB); smaller ones for a typical calendar.
 */
export function largeCalendar(now: Date, options: LargeCalendarOptions = {}): string {
  const maxBytes = options.maxBytes ?? CALENDAR_MAX_BYTES - 16 * 1024;
  const next = random(20261219);
  const head = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Microsoft Corporation//Outlook 16.0 MIMEDIR//EN",
    "METHOD:PUBLISH",
    "X-WR-TIMEZONE:America/New_York",
    ...zoneLines(),
  ];
  const body: string[] = [];
  const zones = Object.keys(ZONES);

  // Series that began one to five years ago: daily standups, weekly one-to-ones, monthly reviews.
  for (let i = 0; i < (options.series ?? 60); i++) {
    const tzid = zones[i % zones.length] ?? "Eastern Standard Time";
    const began = now.getTime() - (365 + Math.floor(next() * 4 * 365)) * DAY_MS;
    // A series starts on its first occurrence, as calendars write it.
    const startDay =
      firstOccurrence(i % 6, Math.floor(began / DAY_MS) * DAY_MS) + (9 + (i % 8)) * 3_600_000;
    // The rules Google and Outlook write: every weekday, weekly, fortnightly, the first Monday,
    // the last weekday of the month (one ical.js works hardest at), and a fixed number of times.
    const rule = [
      "RRULE:FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR",
      "RRULE:FREQ=WEEKLY;BYDAY=TU",
      "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TH",
      "RRULE:FREQ=MONTHLY;BYDAY=1MO",
      "RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1",
      "RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=400",
    ][i % 6];
    const uid = `series-${i}@seller.example`;
    const exdates = [1, 3, 5].map((d) => `EXDATE;TZID=${tzid}:${wall(startDay + d * 7 * DAY_MS)}`);
    body.push(
      ...event(
        next,
        uid,
        `DTSTART;TZID=${tzid}:${wall(startDay)}`,
        `DTEND;TZID=${tzid}:${wall(startDay + 1_800_000)}`,
        [rule ?? "RRULE:FREQ=WEEKLY", ...exdates],
      ),
    );
    // Three changed occurrences, two long past, one this week.
    for (const weeks of [2, 4]) {
      const original = startDay + weeks * 7 * DAY_MS;
      body.push(
        ...event(
          next,
          uid,
          `DTSTART;TZID=${tzid}:${wall(original + 3_600_000)}`,
          `DTEND;TZID=${tzid}:${wall(original + 5_400_000)}`,
          [`RECURRENCE-ID;TZID=${tzid}:${wall(original)}`],
        ),
      );
    }
  }

  // A fortnight of meetings ahead.
  for (let i = 0; i < (options.ahead ?? 150); i++) {
    const start = now.getTime() + Math.floor(next() * 14 * 24) * 3_600_000;
    body.push(
      ...event(
        next,
        `ahead-${i}@seller.example`,
        `DTSTART:${utc(start)}`,
        `DTEND:${utc(start + 1_800_000)}`,
      ),
    );
  }

  // Years of past meetings, until the file is full: a third of them among colleagues.
  const tail = "END:VCALENDAR\r\n";
  let size = head.join("\r\n").length + body.join("\r\n").length + tail.length + 4;
  for (let i = 0; ; i++) {
    const start = now.getTime() - Math.floor(2 + next() * 5 * 365) * DAY_MS;
    const lines = event(
      next,
      `past-${i}@seller.example`,
      `DTSTART:${utc(start)}`,
      `DTEND:${utc(start + 3_600_000)}`,
      [],
      i % 3 === 0,
    );
    const length = lines.join("\r\n").length + 2;
    if (size + length > maxBytes) break;
    body.push(...lines);
    size += length;
  }
  return `${[...head, ...body].join("\r\n")}\r\n${tail}`;
}
