// The first pass over a calendar, before ical.js sees it (docs/adr/0060's CPU budget). A private
// address serves the whole calendar, years of it, up to 2 MB; Earshot wants the fortnight ahead.
// This pass reads the text once, line by line with charCodeAt and indexOf, and keeps only what can
// put a meeting in the window: the time zone definitions, and the events that start near it, the
// recurring ones that may still repeat in it, and the changed occurrences of either; of those
// events, only the lines the parser reads (no descriptions, alarms, or attachments). ical.js then
// parses that much smaller calendar, a few events at a time if need be: the events come grouped
// by UID, a series with its changed occurrences, as units. A pure function of its text and window.
import { dateOf, looksLikeCalendar, paramValue, ruleParts, splitLine, utcDate } from "./ics";
import { startsWithAscii, upperAscii } from "./text";

const DAY_MS = 86_400_000;
/**
 * Dates in an event's lines are wall dates in its time zone, which can differ from the UTC date
 * by a day either way; two days of margin keep every event that can start in the window.
 */
const MARGIN_MS = 2 * DAY_MS;
/** The most events kept: far more than a fortnight holds, so reaching it means a broken file. */
export const PREFILTER_MAX_EVENTS = 2_000;
/** The most time zone definitions kept. */
const MAX_ZONES = 64;
/** The most attendee lines kept per event: the parser keeps 100 people, rooms aside. */
const MAX_EVENT_ATTENDEES = 200;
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

export interface PrefilterWindow {
  /** The window's first and last instants (ms since the epoch). */
  readonly from: number;
  readonly to: number;
}

export interface PrefilterResult {
  /** The calendar of what was kept: `windowCalendarText(calendarZone, zones, units)`. */
  readonly text: string;
  /** The calendar's default time zone (`X-WR-TIMEZONE`), for times that name none. */
  readonly calendarZone: string | null;
  /** The time zone definitions, as text. */
  readonly zones: string;
  /** The events kept, as text, grouped by UID: a series with its changed occurrences. */
  readonly units: readonly string[];
  /** How many events were kept. */
  readonly events: number;
  /** True when more events could meet the window than `PREFILTER_MAX_EVENTS`. */
  readonly truncated: boolean;
}

/** What one event's block says: the lines the decision reads, and the lines kept. */
interface EventScan {
  uid: string;
  dtstart: { readonly params: string; readonly value: string } | null;
  readonly rules: string[];
  rdate: boolean;
  recurrenceId: string | null;
  /** The kept lines' text, folds and line breaks as they were. */
  readonly lines: string[];
  attendees: number;
}

/** A calendar of a window's time zones and events, as `prefilterCalendar` gives them. */
export function windowCalendarText(
  calendarZone: string | null,
  zones: string,
  units: readonly string[],
): string {
  const zoneLine = calendarZone === null ? "" : `X-WR-TIMEZONE:${calendarZone}\r\n`;
  return `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Earshot//Calendar window//EN\r\n${zoneLine}${zones}${units.join("")}END:VCALENDAR\r\n`;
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
  const ms = Date.UTC(
    Number(day.slice(0, 4)),
    Number(day.slice(4, 6)) - 1,
    Number(day.slice(6, 8)),
  );
  return utcDate(ms + days * DAY_MS);
}

/**
 * Whether a recurrence rule provably ends before `lo`: by its UNTIL, or by its COUNT for the
 * rules whose last date is easy to bound (daily or weekly with nothing but weekdays, monthly or
 * yearly with no BY parts). Anything else may still repeat, so it's kept.
 */
function endsBefore(rule: string, startDay: string, lo: string): boolean {
  const parts = ruleParts(rule);
  const until = parts.get("UNTIL");
  if (until !== undefined) {
    const day = dateOf(until);
    if (day !== null && day < lo) return true;
  }
  const countText = parts.get("COUNT");
  if (countText === undefined) return false;
  const count = Number(countText);
  if (!Number.isSafeInteger(count) || count < 1) return false;
  const intervalText = parts.get("INTERVAL");
  const interval = intervalText === undefined ? 1 : Number(intervalText);
  if (!Number.isSafeInteger(interval) || interval < 1) return false;
  const others = [...parts.keys()].filter(
    (key) => key !== "FREQ" && key !== "COUNT" && key !== "INTERVAL" && key !== "WKST",
  );
  const freq = upperAscii(parts.get("FREQ") ?? "");
  let lastDays: number;
  if (freq === "DAILY" && others.length === 0) {
    lastDays = (count - 1) * interval;
  } else if (freq === "WEEKLY" && others.every((key) => key === "BYDAY")) {
    const byday = parts.get("BYDAY");
    const perWeek = byday === undefined ? 1 : Math.max(1, byday.split(",").length);
    lastDays = Math.ceil(count / perWeek) * interval * 7;
  } else if (freq === "MONTHLY" && others.length === 0) {
    lastDays = (count - 1) * interval * 31;
  } else if (freq === "YEARLY" && others.length === 0) {
    lastDays = (count - 1) * interval * 366;
  } else {
    return false;
  }
  return addDays(startDay, lastDays) < lo;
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
  if (scan.rules.length > 0 || scan.rdate) {
    if (day > hi) return false;
    if (scan.rdate) return true;
    return scan.rules.some((rule) => !endsBefore(rule, day, lo));
  }
  return day >= lo && day <= hi;
}

/**
 * A time zone definition with its open-ended yearly rules started recently. Outlook dates them
 * from 1601, and ical.js computes every change from a rule's start up to the years it's asked
 * about: some 850 steps per zone, which a Worker's CPU budget can't spare. A rule with no end
 * gives the same changes from any later start, and the window is past `cutoffYear`, so only
 * years before the window see the difference.
 */
function trimZone(lines: readonly string[], cutoffYear: number): string {
  const out = [...lines];
  let sub: { dtstart: number; open: boolean } | null = null;
  for (let i = 0; i < out.length; i++) {
    const line = out[i] ?? "";
    if (startsWithAscii(line, "BEGIN:STANDARD") || startsWithAscii(line, "BEGIN:DAYLIGHT")) {
      sub = { dtstart: -1, open: false };
      continue;
    }
    if (sub === null) continue;
    if (startsWithAscii(line, "END:STANDARD") || startsWithAscii(line, "END:DAYLIGHT")) {
      const at = sub.dtstart;
      const parsed = at >= 0 ? splitLine(out[at] ?? "") : null;
      if (sub.open && parsed) {
        const year = Number(parsed.value.slice(0, 4));
        if (Number.isSafeInteger(year) && year < cutoffYear) {
          let rest = parsed.value.slice(4);
          // February 29th, moved to a year without one.
          const leap = (cutoffYear % 4 === 0 && cutoffYear % 100 !== 0) || cutoffYear % 400 === 0;
          if (!leap && rest.startsWith("0229")) rest = `0228${rest.slice(4)}`;
          const params = parsed.params === "" ? "" : `;${parsed.params}`;
          out[at] = `${parsed.name}${params}:${String(cutoffYear).padStart(4, "0")}${rest}`;
        }
      }
      sub = null;
      continue;
    }
    const parsed = splitLine(line);
    if (parsed === null) continue;
    if (parsed.name === "DTSTART") sub.dtstart = i;
    if (parsed.name === "RRULE") {
      const parts = ruleParts(parsed.value);
      sub.open = !parts.has("UNTIL") && !parts.has("COUNT");
    }
  }
  return `${out.join("\r\n")}\r\n`;
}

/** Whether the line at `at` is the property `name` (followed by `;` or `:`). */
function isProperty(text: string, at: number, name: string): boolean {
  if (!startsWithAscii(text, name, at)) return false;
  const next = text.charCodeAt(at + name.length);
  return next === 58 || next === 59;
}

/** Which of an event's kept properties the line at `at` is, or null. */
function eventProperty(text: string, at: number): string | null {
  for (const name of EVENT_PROPERTIES) {
    if (isProperty(text, at, name)) return name;
  }
  return null;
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
  const groups = new Map<string, string[]>();
  let kept = 0;
  let unnamed = 0;
  const zones: string[] = [];
  let calendarZone: string | null = null;
  let truncated = false;
  // The open components, outermost first, and what's being read inside them.
  const stack: string[] = [];
  let event: EventScan | null = null;
  let zone: string[] | null = null;

  /** Whether a logical line starting at `at` needs its text: decided before it is unfolded. */
  const wants = (at: number, property: string | null): boolean => {
    if (zone !== null) return true;
    if (isProperty(source, at, "BEGIN") || isProperty(source, at, "END")) return true;
    if (event !== null && stack.length === 2) {
      return (
        property === "UID" ||
        property === "DTSTART" ||
        property === "RRULE" ||
        property === "RDATE" ||
        property === "RECURRENCE-ID"
      );
    }
    return stack.length === 1 && isProperty(source, at, "X-WR-TIMEZONE");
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
      } else if (stack.length === 1 && name === "VEVENT") {
        event = {
          uid: "",
          dtstart: null,
          rules: [],
          rdate: false,
          recurrenceId: null,
          lines: [],
          attendees: 0,
        };
      } else if (stack.length === 1 && name === "VTIMEZONE") {
        zone = [];
      }
      if (zone !== null) zone.push(line);
      stack.push(name);
      return;
    }
    if (parsed.name === "END") {
      const name = upperAscii(parsed.value.trim());
      if (zone !== null) zone.push(line);
      if (name === "VTIMEZONE" && stack.length === 2 && zone !== null) {
        if (zones.length < MAX_ZONES) zones.push(trimZone(zone, cutoffYear));
        zone = null;
      }
      if (name === "VEVENT" && stack.length === 2 && event !== null) {
        if (mayMeet(event, lo, hi)) {
          if (kept < PREFILTER_MAX_EVENTS) {
            kept++;
            const block = `BEGIN:VEVENT\r\n${event.lines.join("")}END:VEVENT\r\n`;
            // Events without a UID can't be told apart: each is a unit of its own.
            const key = event.uid === "" ? `\u0000${unnamed++}` : event.uid;
            const group = groups.get(key);
            if (group) group.push(block);
            else groups.set(key, [block]);
          } else {
            truncated = true;
          }
        }
        event = null;
      }
      stack.pop();
      return;
    }
    if (zone !== null) {
      zone.push(line);
      return;
    }
    if (event !== null && stack.length === 2) {
      if (parsed.name === "UID") {
        event.uid = parsed.value.trim();
      } else if (parsed.name === "DTSTART" && event.dtstart === null) {
        event.dtstart = { params: parsed.params, value: parsed.value };
      } else if (parsed.name === "RRULE") {
        event.rules.push(parsed.value);
      } else if (parsed.name === "RDATE") {
        event.rdate = true;
      } else if (parsed.name === "RECURRENCE-ID") {
        event.recurrenceId = parsed.value;
      }
      return;
    }
    if (stack.length === 1 && parsed.name === "X-WR-TIMEZONE") {
      const value = parsed.value.trim();
      if (isZoneName(value)) calendarZone = value;
    }
  };

  /** Which of an event's kept properties the line at `at` is, when it's an event's line. */
  const propertyAt = (at: number): string | null =>
    event !== null && stack.length === 2 ? eventProperty(source, at) : null;

  /** Whether an event's line is kept: every kept property, but only so many attendees. */
  const keeps = (property: string | null): boolean => {
    if (property === null || event === null) return false;
    if (property !== "ATTENDEE") return true;
    if (event.attendees >= MAX_EVENT_ATTENDEES) return false;
    event.attendees++;
    return true;
  };

  /** Keeps a logical line of an event, as it was, ending in a line break. */
  const keep = (start: number, end: number): void => {
    if (event === null) return;
    const block = source.slice(start, end);
    event.lines.push(block.endsWith("\n") ? block : `${block}\r\n`);
  };

  // Past a byte-order mark and blank lines, to the calendar's first line.
  let pos = 0;
  while (pos < source.length) {
    const code = source.charCodeAt(pos);
    if (code === 0xfeff || code === 0x20 || code === 0x09 || code === 0x0d || code === 0x0a) pos++;
    else break;
  }
  // The logical line being read: where it starts, where it ends, its text if it's wanted, and
  // whether it's an event's line to keep.
  let lineStart = -1;
  let lineEnd = 0;
  let line: string | null = null;
  let keeping = false;
  const finish = (): void => {
    if (keeping) keep(lineStart, lineEnd);
    if (line !== null) handle(line);
  };
  while (pos < source.length) {
    const newline = source.indexOf("\n", pos);
    const next = newline < 0 ? source.length : newline + 1;
    let end = newline < 0 ? source.length : newline;
    if (end > pos && source.charCodeAt(end - 1) === 13) end--;
    const first = source.charCodeAt(pos);
    if ((first === 32 || first === 9) && lineStart >= 0) {
      // A folded line's continuation: its first character is the fold, not content.
      if (line !== null) line += source.slice(pos + 1, end);
      lineEnd = next;
    } else {
      finish();
      lineStart = pos;
      lineEnd = next;
      const property = end > pos ? propertyAt(pos) : null;
      keeping = keeps(property);
      line = end > pos && wants(pos, property) ? source.slice(pos, end) : null;
    }
    pos = next;
  }
  finish();

  const units = [...groups.values()].map((blocks) => blocks.join(""));
  const zoneText = zones.join("");
  return {
    text: windowCalendarText(calendarZone, zoneText, units),
    calendarZone,
    zones: zoneText,
    units,
    events: kept,
    truncated,
  };
}
