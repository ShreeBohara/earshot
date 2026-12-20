// The first pass over a calendar, before ical.js sees it (docs/adr/0060's CPU budget). A private
// address serves the whole calendar, years of it, up to 2 MB; Earshot wants the fortnight ahead.
// This pass reads the text once, line by line with charCodeAt and indexOf, and keeps only what can
// put a meeting in the window: the time zone definitions the kept events name, rebuilt by
// ./vtimezone.ts; and the events that start near it, the recurring ones that may still repeat in
// it, and the changed occurrences of either. Of those events it keeps only the lines the parser
// reads (no descriptions, alarms, or attachments), each property once but attendees, each line
// short; a recurrence rule only in a shape ./rrule.ts reads, written back plainly; and of EXDATE
// and RDATE, only the dates near the window. ical.js then parses that much smaller calendar, a few
// events at a time if need be: the events come grouped by UID, a series with its changed
// occurrences, as units. Every cap below is a bound on what ical.js is handed. A pure function of
// its text and window.
import { dateOf, looksLikeCalendar, paramValue, readDateTime, splitLine, utcDate } from "./ics";
import { eventRule, type Rule, ruleText } from "./rrule";
import { startsWithAscii, upperAscii } from "./text";
import { sanitizeZone, type Zone } from "./vtimezone";

const DAY_MS = 86_400_000;
/**
 * Dates in an event's lines are wall dates in its time zone, which can differ from the UTC date
 * by a day either way; two days of margin keep every event that can start in the window.
 */
const MARGIN_MS = 2 * DAY_MS;
/**
 * The most events kept, and the most text of them: well above the largest calendar's fortnight
 * (test/large.ts keeps 180 KiB of it), and the bound on what one parse reads (docs/adr/0060).
 * Past either, the rest of the file's events are skipped unread.
 */
export const PREFILTER_MAX_EVENTS = 1_000;
export const PREFILTER_MAX_BYTES = 192 * 1024;
/** The most text of one unit (a series and its changed occurrences), which a step parses whole. */
export const MAX_UNIT_BYTES = 16 * 1024;
/**
 * The most time zone definitions kept, the most text one may have before it's rebuilt, and the
 * most text of all those rebuilt: a calendar names a few zones, each a few hundred bytes (ones
 * with decades of history, a few KiB). Past the count or the total, the rest are skipped unread.
 */
export const MAX_ZONES = 16;
export const MAX_ZONE_SOURCE_BYTES = 16 * 1024;
export const MAX_ZONES_SOURCE_BYTES = 64 * 1024;
/** The most attendee lines kept per event, and their text: the parser keeps 100 people. */
const MAX_EVENT_ATTENDEES = 120;
const MAX_ATTENDEE_BYTES = 32 * 1024;
/** The longest line kept as it is, folds included. */
export const MAX_LINE_BYTES = 2_048;
/**
 * The most work this pass does, counted as it reads (`WORK` below): the bound on its CPU time
 * whatever the file holds, since what a line costs depends on what it is. The largest fixture
 * (test/large.ts) takes 250,118 of it, about 96% (docs/adr/0060); a calendar that needs more is
 * read up to here, the rest of the file left unread, and the result says some may be missing.
 */
export const PREFILTER_MAX_WORK = 260_000;
/**
 * What reading costs, in units of about 20 ns: a line looked at and passed over is 1.7 (a folded
 * line's continuation, 0.8); its text read and split costs more, and more the longer it is; so
 * does an event begun, an EXDATE or RDATE date read, a recurrence rule read, an event kept, and a
 * time zone rebuilt. Fitted to measurements of the largest fixture, each hostile calendar in
 * test/hostile.ts, and calendars made of one kind of line each, so that none spends its units
 * much faster than another (`pnpm --filter @earshot/calendar bench hostile`).
 */
const WORK = {
  line: 1.7,
  fold: 0.8,
  text: 5,
  textBytes: 10,
  date: 0.7,
  event: 11,
  rule: 20,
  ruleBytes: 1.3,
  kept: 60,
  keptBytes: 30,
  plain: 1.2,
  plainBytes: 28,
  zoneBytes: 1.2,
} as const;
/** The longest parameters a time's line may have (`TZID=…`). */
const MAX_PARAMS = 256;
/** The most EXDATE dates, and the most RDATE dates, kept per event. */
export const MAX_EVENT_DATES = 64;
/** An event's properties the parser reads; the rest are dropped. */
const EVENT_PROPERTIES = [
  "UID",
  "DTSTART",
  "DTEND",
  "DURATION",
  "RRULE",
  "RDATE",
  "EXDATE",
  "RECURRENCE-ID",
  "STATUS",
  "SUMMARY",
  "LOCATION",
  "ORGANIZER",
  "ATTENDEE",
];
/** Properties kept as they are, once each. */
const PLAIN_PROPERTIES = new Set(["UID", "DURATION", "STATUS", "SUMMARY", "LOCATION", "ORGANIZER"]);
/** Properties read before they're kept, and written by this pass. */
const READ_PROPERTIES = new Set([
  "UID",
  "DTSTART",
  "DTEND",
  "RRULE",
  "RDATE",
  "EXDATE",
  "RECURRENCE-ID",
]);

export interface PrefilterWindow {
  /** The window's first and last instants (ms since the epoch). */
  readonly from: number;
  readonly to: number;
}

/** Events that go together: a series with its changed occurrences, or a one-off event. */
export interface WindowUnit {
  readonly text: string;
  /** The TZIDs its times name. */
  readonly tzids: readonly string[];
}

export interface PrefilterResult {
  /** The calendar of what was kept: `windowCalendarText(calendarZone, zones, units)`. */
  readonly text: string;
  /** The calendar's default time zone (`X-WR-TIMEZONE`), for times that name none. */
  readonly calendarZone: string | null;
  /** The time zone definitions, rebuilt. */
  readonly zones: readonly Zone[];
  /** The events kept, grouped by UID. */
  readonly units: readonly WindowUnit[];
  /** How many events were kept. */
  readonly events: number;
  /** The work the pass did, in `PREFILTER_MAX_WORK`'s units. */
  readonly work: number;
  /**
   * True when events that may meet the window were left out: past a cap, or with a recurrence
   * rule Earshot doesn't read.
   */
  readonly truncated: boolean;
  /** True when a series that may meet the window was left out for a rule Earshot doesn't read. */
  readonly tooComplex: boolean;
}

/** What one event's block says: the lines the decision reads, and the lines kept. */
interface EventScan {
  uid: string;
  dtstart: { readonly params: string; readonly value: string } | null;
  rule: Rule | null;
  /** Its first RRULE wasn't one Earshot reads: the event is left out. */
  unsupported: string | null;
  rdate: boolean;
  recurrenceId: string | null;
  /** A DTSTART or RECURRENCE-ID that isn't a date: the event is left out. */
  bad: boolean;
  /** The lines this pass wrote, each ending in a line break. */
  readonly lines: string[];
  /** The lines kept as they were, folds and all: rewritten by `plainLine` if the event is kept. */
  readonly plain: string[];
  readonly seen: Set<string>;
  readonly tzids: Set<string>;
  attendees: number;
  attendeeBytes: number;
  exdates: number;
  rdates: number;
}

/** What `BEGIN:VEVENT` and `END:VEVENT` add to an event's kept lines. */
const BLOCK_BYTES = 26;

interface Group {
  readonly blocks: string[];
  readonly tzids: Set<string>;
  bytes: number;
}

/**
 * A calendar of a window's time zones and events, as `prefilterCalendar` gives them: of the zones,
 * only those the units name.
 */
export function windowCalendarText(
  calendarZone: string | null,
  zones: readonly Zone[],
  units: readonly WindowUnit[],
): string {
  const named = new Set(units.flatMap((unit) => unit.tzids));
  const zoneText = zones
    .filter((zone) => named.has(zone.tzid))
    .map((zone) => zone.text)
    .join("");
  const zoneLine = calendarZone === null ? "" : `X-WR-TIMEZONE:${calendarZone}\r\n`;
  const body = units.map((unit) => unit.text).join("");
  return `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Earshot//Calendar window//EN\r\n${zoneLine}${zoneText}${body}END:VCALENDAR\r\n`;
}

/** Whether a default time zone's name is one Earshot can repeat: an IANA-style name. */
function isZoneName(value: string): boolean {
  if (value.length === 0 || value.length > 64) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    const ok =
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      code === 43 ||
      code === 45 ||
      code === 47 ||
      code === 95;
    if (!ok) return false;
  }
  return true;
}

function isDateOnly(params: string, value: string): boolean {
  const type = paramValue(params, "VALUE");
  if (type !== null && upperAscii(type.trim()) === "DATE") return true;
  return value.trim().length === 8;
}

/** YYYYMMDD plus `days` days. */
function addDays(day: string, days: number): string {
  const date = new Date(0);
  date.setUTCFullYear(
    Number(day.slice(0, 4)),
    Number(day.slice(4, 6)) - 1,
    Number(day.slice(6, 8)),
  );
  return utcDate(date.getTime() + days * DAY_MS);
}

/**
 * Whether a recurrence rule provably ends before `lo`: by its UNTIL, or by its COUNT for the
 * rules whose last date is easy to bound (daily, weekly with nothing but weekdays, monthly or
 * yearly with no BY parts). Anything else may still repeat, so it's kept.
 */
function endsBefore(rule: Rule, startDay: string, lo: string): boolean {
  if (rule.until !== null) {
    const day = dateOf(rule.until);
    if (day !== null && day < lo) return true;
  }
  if (rule.count === null) return false;
  const count = rule.count;
  const interval = rule.interval;
  const others = rule.byMonthDay.length + rule.byMonth.length + rule.bySetPos.length;
  let lastDays: number;
  if (rule.freq === "DAILY" && rule.byDay.length === 0) {
    lastDays = (count - 1) * interval;
  } else if (rule.freq === "WEEKLY" && others === 0) {
    lastDays = Math.ceil(count / Math.max(1, rule.byDay.length)) * interval * 7;
  } else if (rule.freq === "MONTHLY" && others === 0 && rule.byDay.length === 0) {
    lastDays = (count - 1) * interval * 31;
  } else if (rule.freq === "YEARLY" && others === 0 && rule.byDay.length === 0) {
    lastDays = (count - 1) * interval * 366;
  } else {
    return false;
  }
  return lastDays < 3_000_000 && addDays(startDay, lastDays) < lo;
}

/** Whether an event's block can put a meeting in the window `[lo, hi]` (YYYYMMDD, inclusive). */
function mayMeet(scan: EventScan, lo: string, hi: string): boolean {
  const dtstart = scan.dtstart;
  if (dtstart === null) return false;
  const day = dateOf(dtstart.value);
  if (day === null) return false;
  if (scan.recurrenceId !== null) {
    // A changed occurrence: kept when it moved into the window or out of it, all-day ones too,
    // since either way it replaces its series' occurrence.
    const original = dateOf(scan.recurrenceId);
    return (day >= lo && day <= hi) || (original !== null && original >= lo && original <= hi);
  }
  if (isDateOnly(dtstart.params, dtstart.value)) return false;
  if (scan.rule !== null || scan.rdate) {
    if (day > hi) return false;
    if (scan.rdate) return true;
    return scan.rule !== null && !endsBefore(scan.rule, day, lo);
  }
  return day >= lo && day <= hi;
}

/** Whether a left-out series might still have met the window: it began by then, and may repeat. */
function mightHaveMet(scan: EventScan, lo: string, hi: string): boolean {
  const day = scan.dtstart === null ? null : dateOf(scan.dtstart.value);
  if (day === null || day > hi || scan.unsupported === null) return false;
  const until = upperAscii(scan.unsupported).indexOf("UNTIL=");
  const untilDay = until < 0 ? null : dateOf(scan.unsupported.slice(until + 6));
  return untilDay === null || untilDay >= lo;
}

/** Whether the line at `at` is the property `name` (followed by `;` or `:`). */
function isProperty(text: string, at: number, name: string): boolean {
  if (!startsWithAscii(text, name, at)) return false;
  const next = text.charCodeAt(at + name.length);
  return next === 58 || next === 59;
}

/** Which of an event's kept properties the line at `at` is, or null. */
/** The event properties kept, by their first letter in lower case: what a line can be. */
const BY_FIRST = new Map<number, string[]>();
for (const name of EVENT_PROPERTIES) {
  const first = name.charCodeAt(0) | 32;
  BY_FIRST.set(first, [...(BY_FIRST.get(first) ?? []), name]);
}

function eventProperty(text: string, at: number): string | null {
  const candidates = BY_FIRST.get(text.charCodeAt(at) | 32);
  if (candidates === undefined) return null;
  for (const name of candidates) {
    if (isProperty(text, at, name)) return name;
  }
  return null;
}

/** Whether the line at `at` opens or closes a component: a BEGIN or END line. */
function isBoundary(text: string, at: number): boolean {
  const first = text.charCodeAt(at) | 32;
  return (
    (first === 98 && isProperty(text, at, "BEGIN")) ||
    (first === 101 && isProperty(text, at, "END"))
  );
}

/** A content line as RFC 5545 writes it, ending in a line break. */
function contentLine(name: string, params: string, value: string): string {
  return `${name}${params === "" ? "" : `;${params}`}:${value}\r\n`;
}

/** Text without control characters or double quotes, for a quoted parameter or a value. */
function cleanText(text: string, quotes: boolean): string {
  let clean = "";
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || (quotes && code === 34)) {
      clean += text.slice(start, i);
      start = i + 1;
    }
  }
  return start === 0 ? text : clean + text.slice(start);
}

/** Whether a parameter's value is a token (`ACCEPTED`, `DATE-TIME`): letters, digits, `-`. */
function isToken(value: string): boolean {
  if (value.length === 0 || value.length > 32) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i) | 32;
    if (
      !((code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 45 || code === 13)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Of a time's parameters, the two the parser reads, written so ical.js can't refuse them: its
 * TZID, quoted, and VALUE when it's a token.
 */
function timeParams(params: string): string {
  const out: string[] = [];
  const tzid = paramValue(params, "TZID");
  if (tzid !== null && tzid !== "") out.push(`TZID="${cleanText(tzid, true)}"`);
  const type = paramValue(params, "VALUE");
  if (type !== null && isToken(type)) out.push(`VALUE=${type}`);
  return out.join(";");
}

/**
 * A kept line as the parser reads it, unfolded: its value, and for a person their CN and CUTYPE
 * (the only parameters read), so ical.js can't refuse a parameter it doesn't need; null for a
 * line that isn't one.
 */
function plainLine(raw: string): string | null {
  let line = "";
  let start = 0;
  // Unfolded: each line break goes, with the space or tab that continues the line after it.
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code !== 10 && code !== 13) continue;
    line += raw.slice(start, i);
    if (code === 13 && raw.charCodeAt(i + 1) === 10) i++;
    const next = raw.charCodeAt(i + 1);
    start = next === 32 || next === 9 ? i + 2 : i + 1;
    if (start > i + 1) i++;
  }
  line += raw.slice(start);
  const parsed = splitLine(line);
  if (parsed === null) return null;
  let params = "";
  if (parsed.name === "ATTENDEE" || parsed.name === "ORGANIZER") {
    const cn = paramValue(parsed.params, "CN");
    if (cn !== null) params += `;CN="${cleanText(cn, true)}"`;
    const cutype = paramValue(parsed.params, "CUTYPE");
    if (cutype !== null && isToken(cutype)) params += `;CUTYPE=${cutype}`;
  }
  return `${parsed.name}${params}:${cleanText(parsed.value, false)}\r\n`;
}

/**
 * An EXDATE or RDATE value Earshot keeps: a date or date-time, or for RDATE a period from one,
 * on a day in `[lo, hi]`.
 */
function keptDate(item: string, period: boolean, lo: string, hi: string): string | null {
  // The date first, compared as text: most of a long list is far from the window.
  const day = dateOf(item);
  if (day === null || day < lo || day > hi) return null;
  const value = item.trim();
  const slash = period ? value.indexOf("/") : -1;
  if (slash >= 0 && value.length > 48) return null;
  return readDateTime(slash < 0 ? value : value.slice(0, slash)) === null ? null : value;
}

/**
 * Keeps what of `text` can matter to the window: null when `text` isn't a calendar. Every line is
 * read once; only the lines that decide are unfolded and split.
 */
export function prefilterCalendar(text: string, window: PrefilterWindow): PrefilterResult | null {
  if (!looksLikeCalendar(text)) return null;
  // A file with bare CRs between its lines (old Macs) reads as one with LFs.
  const source = text.includes("\n") ? text : text.replaceAll("\r", "\n");
  const lo = utcDate(window.from - MARGIN_MS);
  const hi = utcDate(window.to + MARGIN_MS);
  const cutoffYear = new Date(window.from).getUTCFullYear() - 1;

  // The events kept, grouped by UID in the order each UID first appears.
  const groups = new Map<string, Group>();
  let kept = 0;
  let unnamed = 0;
  const zones: Zone[] = [];
  let calendarZone: string | null = null;
  let truncated = false;
  let tooComplex = false;
  // Set once an event is refused for the window's caps: the events after it are skipped unread.
  let full = false;
  // Events that may meet the window, kept or refused for their unit's cap, and their text: what
  // the window's caps count.
  let near = 0;
  let nearBytes = 0;
  let work = 0;
  const spent = (): boolean => work >= PREFILTER_MAX_WORK;
  const textWork = (length: number): number => WORK.text + length / WORK.textBytes;
  const plainWork = (length: number): number => WORK.plain + length / WORK.plainBytes;
  // The open components, outermost first, and what's being read inside them.
  const stack: string[] = [];
  let event: EventScan | null = null;
  let zone: { readonly lines: string[]; bytes: number } | null = null;
  // The text of the zones read so far, rebuilt or not.
  let zonesBytes = 0;

  /** Whether a logical line starting at `at` needs its text: decided before it is unfolded. */
  const wants = (at: number, property: string | null): boolean => {
    if (isBoundary(source, at)) return true;
    if (zone !== null) return zone.bytes <= MAX_ZONE_SOURCE_BYTES;
    if (event !== null && stack.length === 2) {
      return !full && property !== null && READ_PROPERTIES.has(property);
    }
    return stack.length === 1 && isProperty(source, at, "X-WR-TIMEZONE");
  };

  /** The TZID a line's parameters name, noted as one the event's unit needs. */
  const noteZone = (scan: EventScan, params: string): void => {
    const tzid = paramValue(params, "TZID");
    if (tzid !== null && tzid !== "") scan.tzids.add(tzid);
  };

  /** Adds a line to the zone being read, while it's short enough to be rebuilt. */
  const addZoneLine = (line: string): void => {
    if (zone === null) return;
    zone.bytes += line.length;
    if (zone.bytes <= MAX_ZONE_SOURCE_BYTES) zone.lines.push(line);
  };

  /** Reads one of an event's lines this pass writes itself. */
  const readEventLine = (scan: EventScan, name: string, params: string, value: string): void => {
    if (name === "UID") {
      if (scan.uid === "") scan.uid = value.trim();
    } else if (name === "DTSTART" || name === "DTEND" || name === "RECURRENCE-ID") {
      if (scan.seen.has(name)) return;
      scan.seen.add(name);
      if (params.length > MAX_PARAMS || readDateTime(value) === null) {
        // An end that isn't a date is dropped; a start or an occurrence that isn't, the event.
        if (name !== "DTEND") scan.bad = true;
        return;
      }
      if (name === "DTSTART") scan.dtstart = { params, value };
      if (name === "RECURRENCE-ID") scan.recurrenceId = value;
      noteZone(scan, params);
      scan.lines.push(contentLine(name, timeParams(params), value.trim()));
    } else if (name === "RRULE") {
      // ical.js reads one rule; a second is dropped.
      if (scan.seen.has(name)) return;
      scan.seen.add(name);
      work += WORK.rule + value.length * WORK.ruleBytes;
      const rule = eventRule(value);
      if (rule === null) {
        scan.unsupported = value;
        return;
      }
      scan.rule = rule;
      scan.lines.push(contentLine("RRULE", "", ruleText(rule)));
    } else if ((name === "EXDATE" || name === "RDATE") && params.length <= MAX_PARAMS) {
      const period = name === "RDATE";
      const used = period ? scan.rdates : scan.exdates;
      const values: string[] = [];
      // A date at a time, while the pass has work left: a list can be the whole file.
      for (let at = 0; at <= value.length && !spent(); ) {
        if (used + values.length >= MAX_EVENT_DATES) break;
        const comma = value.indexOf(",", at);
        const end = comma < 0 ? value.length : comma;
        work += WORK.date;
        const date = keptDate(value.slice(at, end), period, lo, hi);
        if (date !== null) values.push(date);
        at = end + 1;
      }
      if (values.length === 0) return;
      if (period) {
        scan.rdates += values.length;
        scan.rdate = true;
      } else {
        scan.exdates += values.length;
      }
      noteZone(scan, params);
      scan.lines.push(contentLine(name, timeParams(params), values.join(",")));
    }
  };

  const handle = (line: string): void => {
    const parsed = splitLine(line);
    if (parsed === null) return;
    if (parsed.name === "BEGIN") {
      const name = upperAscii(parsed.value.trim());
      if (name === "VCALENDAR") {
        stack.length = 0;
        event = null;
        zone = null;
      } else if (stack.length === 1 && name === "VEVENT" && !full) {
        // Once the window is full, an event is passed over without being read.
        work += WORK.event;
        event = {
          uid: "",
          dtstart: null,
          rule: null,
          unsupported: null,
          rdate: false,
          recurrenceId: null,
          bad: false,
          lines: [],
          plain: [],
          seen: new Set(),
          tzids: new Set(),
          attendees: 0,
          attendeeBytes: 0,
          exdates: 0,
          rdates: 0,
        };
      } else if (stack.length === 1 && name === "VTIMEZONE") {
        // Past the count of zones, or their total, one is skipped as if it were too long.
        const room = zones.length < MAX_ZONES && zonesBytes < MAX_ZONES_SOURCE_BYTES;
        zone = { lines: [], bytes: room ? 0 : MAX_ZONE_SOURCE_BYTES + 1 };
      }
      addZoneLine(line);
      stack.push(name);
      return;
    }
    if (parsed.name === "END") {
      const name = upperAscii(parsed.value.trim());
      addZoneLine(line);
      if (name === "VTIMEZONE" && stack.length === 2 && zone !== null) {
        const fits = zone.bytes <= MAX_ZONE_SOURCE_BYTES;
        if (fits) {
          work += zone.bytes * WORK.zoneBytes;
          zonesBytes += zone.bytes;
        }
        const rebuilt = fits ? sanitizeZone(zone.lines, cutoffYear) : null;
        if (
          rebuilt !== null &&
          zones.length < MAX_ZONES &&
          !zones.some((other) => other.tzid === rebuilt.tzid)
        ) {
          zones.push(rebuilt);
        }
        zone = null;
      }
      if (name === "VEVENT" && stack.length === 2 && event !== null) {
        finishEvent(event);
        event = null;
      }
      stack.pop();
      return;
    }
    if (zone !== null) {
      addZoneLine(line);
      return;
    }
    if (event !== null && stack.length === 2) {
      readEventLine(event, parsed.name, parsed.params, parsed.value);
      return;
    }
    if (stack.length === 1 && parsed.name === "X-WR-TIMEZONE") {
      const value = parsed.value.trim();
      if (isZoneName(value)) calendarZone = value;
    }
  };

  const finishEvent = (scan: EventScan): void => {
    if (full) return;
    if (scan.bad || scan.unsupported !== null) {
      if (mightHaveMet(scan, lo, hi)) {
        truncated = true;
        tooComplex = true;
      }
      return;
    }
    if (!mayMeet(scan, lo, hi)) return;
    for (const raw of scan.plain) {
      const line = plainLine(raw);
      if (line !== null) scan.lines.push(line);
    }
    let length = BLOCK_BYTES;
    for (const line of scan.lines) length += line.length;
    // Every event that may meet the window counts against its caps, kept or not: past them the
    // window is full, and the events after are passed over.
    if (near >= PREFILTER_MAX_EVENTS || nearBytes + length > PREFILTER_MAX_BYTES) {
      truncated = true;
      full = true;
      return;
    }
    near++;
    nearBytes += length;
    // Events without a UID can't be told apart: each is a unit of its own.
    const key = scan.uid === "" ? `\u0000${unnamed++}` : scan.uid;
    const group = groups.get(key);
    if ((group?.bytes ?? 0) + length > MAX_UNIT_BYTES) {
      // A unit at its cap leaves room for the others.
      truncated = true;
      return;
    }
    work += WORK.kept + length / WORK.keptBytes;
    const block = `BEGIN:VEVENT\r\n${scan.lines.join("")}END:VEVENT\r\n`;
    kept++;
    if (group) {
      group.blocks.push(block);
      group.bytes += block.length;
      for (const tzid of scan.tzids) group.tzids.add(tzid);
    } else {
      groups.set(key, { blocks: [block], tzids: new Set(scan.tzids), bytes: block.length });
    }
  };

  /** Which of an event's kept properties the line at `at` is, when it's an event's line. */
  const propertyAt = (at: number): string | null =>
    !full && event !== null && stack.length === 2 ? eventProperty(source, at) : null;

  /** Keeps a logical line of an event as it was, when it's one to keep and short enough. */
  const keepPlain = (property: string | null, start: number, end: number): void => {
    if (full || event === null || property === null || end - start > MAX_LINE_BYTES) return;
    work += plainWork(end - start);
    if (property === "ATTENDEE") {
      if (event.attendees >= MAX_EVENT_ATTENDEES) return;
      if (event.attendeeBytes + (end - start) > MAX_ATTENDEE_BYTES) return;
      event.attendees++;
      event.attendeeBytes += end - start;
    } else if (PLAIN_PROPERTIES.has(property)) {
      if (event.seen.has(property)) return;
      event.seen.add(property);
    } else {
      return;
    }
    event.plain.push(source.slice(start, end));
  };

  // Past a byte-order mark and blank lines, to the calendar's first line.
  let pos = 0;
  while (pos < source.length) {
    const code = source.charCodeAt(pos);
    if (code === 0xfeff || code === 0x20 || code === 0x09 || code === 0x0d || code === 0x0a) pos++;
    else break;
  }
  // The logical line being read: where it starts, where it ends, which event property it is, and
  // its text if it's wanted.
  let lineStart = -1;
  let lineEnd = 0;
  let lineProperty: string | null = null;
  let line: string | null = null;
  const finish = (): void => {
    if (lineProperty !== null && lineProperty !== "UID" && READ_PROPERTIES.has(lineProperty)) {
      // Written by `readEventLine` from its text.
    } else {
      keepPlain(lineProperty, lineStart, lineEnd);
    }
    if (line !== null) handle(line);
  };
  let stopped = false;
  while (pos < source.length) {
    if (spent()) {
      truncated = true;
      stopped = true;
      break;
    }
    const newline = source.indexOf("\n", pos);
    const next = newline < 0 ? source.length : newline + 1;
    let end = newline < 0 ? source.length : newline;
    if (end > pos && source.charCodeAt(end - 1) === 13) end--;
    const first = source.charCodeAt(pos);
    const folded = (first === 32 || first === 9) && lineStart >= 0;
    work += folded ? WORK.fold : WORK.line;
    if (folded) {
      // A folded line's continuation: its first character is the fold, not content.
      if (line !== null) {
        line += source.slice(pos + 1, end);
        work += (end - pos) / WORK.textBytes;
      }
      lineEnd = next;
    } else {
      finish();
      lineStart = pos;
      lineEnd = next;
      lineProperty = end > pos ? propertyAt(pos) : null;
      line = end > pos && wants(pos, lineProperty) ? source.slice(pos, end) : null;
      if (line !== null) work += textWork(end - pos);
    }
    pos = next;
  }
  // The last line, unless the pass stopped before it.
  if (!stopped) finish();

  const units: WindowUnit[] = [...groups.values()].map((group) => ({
    text: group.blocks.join(""),
    tzids: [...group.tzids],
  }));
  return {
    text: windowCalendarText(calendarZone, zones, units),
    calendarZone,
    zones,
    units,
    events: kept,
    work,
    truncated,
    tooComplex,
  };
}
