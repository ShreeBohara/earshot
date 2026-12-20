// A time zone definition (VTIMEZONE), rewritten to what a window needs (docs/adr/0060). ical.js
// works out a zone's changes from each STANDARD or DAYLIGHT part's start up to the years it's asked
// about, and makes every RDATE a change: a part ruled every minute, thousands of RDATEs, hundreds
// of parts, or a rule from 1601 each cost it CPU a Worker can't spare. So a zone is rebuilt from
// what's checked: its TZID, and at most six parts, each with its start, its two offsets, a yearly
// rule (./rrule.ts) started no earlier than the year before the window, and at most eight RDATEs
// in the years around the window. One part that ended earlier is kept as a single change, for the
// offset in force before the others begin. Every other line is dropped. A pure function.
import { type DateTimeValue, isLeapYear, readDateTime, splitLine, writeDate } from "./ics";
import { type Rule, ruleText, zoneRule } from "./rrule";
import { upperAscii } from "./text";

/** The most parts a zone keeps: a zone has two, or four while its rules change. */
export const MAX_ZONE_PARTS = 6;
/** The most RDATEs a part keeps, each a change of its own. */
export const MAX_ZONE_RDATES = 8;
/** Changes after this many years past the cutoff can't reach the window. */
const FUTURE_YEARS = 3;
const MAX_TZID = 128;

export interface Zone {
  readonly tzid: string;
  /** The rewritten VTIMEZONE, CRLF-terminated. */
  readonly text: string;
}

type PartKind = "STANDARD" | "DAYLIGHT";

/** A STANDARD or DAYLIGHT part as read: its first DTSTART, offsets, and RRULE, and its RDATEs. */
interface PartScan {
  readonly kind: PartKind;
  dtstart: DateTimeValue | null;
  from: string | null;
  to: string | null;
  rule: string | null;
  readonly rdates: DateTimeValue[];
  /** A line it can't use as it is: an RDATE that isn't a date-time, a second RRULE. */
  bad: boolean;
}

/** A part as kept: where it starts, and what it says. */
interface Part {
  readonly kind: PartKind;
  readonly start: DateTimeValue;
  readonly from: string;
  readonly to: string;
  readonly rule: Rule | null;
  readonly rdates: readonly DateTimeValue[];
}

/** A UTC offset as RFC 5545 writes it: `-0500`, `+0530`, or `+053000`. */
function isOffset(value: string): boolean {
  const text = value.trim();
  if (text.length !== 5 && text.length !== 7) return false;
  const sign = text.charCodeAt(0);
  if (sign !== 43 && sign !== 45) return false;
  for (let i = 1; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 48 || code > 57) return false;
  }
  const hours = Number(text.slice(1, 3));
  const minutes = Number(text.slice(3, 5));
  const seconds = text.length === 7 ? Number(text.slice(5, 7)) : 0;
  return hours <= 23 && minutes <= 59 && seconds <= 59;
}

/** Whether a TZID is one Earshot repeats: short, one line, no control characters. */
function isTzid(value: string): boolean {
  if (value.length === 0 || value.length > MAX_TZID) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

function dayOf(value: DateTimeValue): string {
  return writeDate(value.year, value.month, value.day);
}

function dateTimeText(value: DateTimeValue): string {
  return `${dayOf(value)}T${value.time ?? "000000"}${value.utc ? "Z" : ""}`;
}

/** The same date and time in another year; 29 February becomes the 28th where it doesn't exist. */
function inYear(value: DateTimeValue, year: number): DateTimeValue {
  const day = value.month === 2 && value.day === 29 && !isLeapYear(year) ? 28 : value.day;
  return { ...value, year, day };
}

/**
 * The last day a rule can change the offset, as `YYYYMMDD`, or null when it doesn't end. A zone's
 * yearly rule changes it once a year, so COUNT ends it COUNT − 1 years after its start.
 */
function ruleEnd(rule: Rule, start: DateTimeValue): string | null {
  if (rule.until !== null) {
    const until = readDateTime(rule.until);
    return until === null ? null : dayOf(until);
  }
  if (rule.count !== null) return `${String(start.year + rule.count - 1).padStart(4, "0")}1231`;
  return null;
}

/**
 * A part as the window needs it, or null when it can't reach the window: its rule started at the
 * cutoff year if it began earlier (moved by whole years, so it gives the same changes from there),
 * COUNT read as the last year it reaches, and only its RDATEs from the cutoff year on.
 */
function keptPart(scan: PartScan, cutoffYear: number): Part | "ended" | null {
  const start = scan.dtstart;
  if (start === null || scan.from === null || scan.to === null || scan.bad) return null;
  const rule = scan.rule === null ? null : zoneRule(scan.rule);
  if (scan.rule !== null && rule === null) return null;
  const cutoff = `${String(cutoffYear).padStart(4, "0")}0101`;
  const horizon = `${String(cutoffYear + FUTURE_YEARS).padStart(4, "0")}1231`;
  const rdates = scan.rdates
    .filter((value) => dayOf(value) >= cutoff && dayOf(value) <= horizon)
    .sort((a, b) => (dateTimeText(a) < dateTimeText(b) ? -1 : 1))
    .slice(0, MAX_ZONE_RDATES);

  if (rule !== null) {
    const end = ruleEnd(rule, start);
    if (end === null || end >= cutoff) {
      if (dayOf(start) > horizon) return null;
      // Still changing the offset at the cutoff: from the cutoff year on, ending as it did.
      const until =
        rule.count === null ? rule.until : `${end?.slice(0, 4) ?? cutoffYear}1231T235959Z`;
      const moved = start.year < cutoffYear ? inYear(start, cutoffYear) : start;
      return {
        kind: scan.kind,
        start: moved,
        from: scan.from,
        to: scan.to,
        rule: { ...rule, count: null, until },
        rdates,
      };
    }
  }
  if (rdates.length > 0 || dayOf(start) >= cutoff) {
    if (dayOf(start) > horizon && rdates.length === 0) return null;
    return { kind: scan.kind, start, from: scan.from, to: scan.to, rule: null, rdates };
  }
  return "ended";
}

/** The day a part that ended before the cutoff last changed the offset, at the latest. */
function endedOn(scan: PartScan): string {
  let last = scan.dtstart === null ? "" : dayOf(scan.dtstart);
  const rule = scan.rule === null ? null : zoneRule(scan.rule);
  if (rule !== null && scan.dtstart !== null) last = ruleEnd(rule, scan.dtstart) ?? last;
  for (const value of scan.rdates) {
    if (dayOf(value) > last) last = dayOf(value);
  }
  return last;
}

function partText(part: Part): string {
  const lines = [
    `BEGIN:${part.kind}`,
    `DTSTART:${dateTimeText(part.start)}`,
    `TZOFFSETFROM:${part.from}`,
    `TZOFFSETTO:${part.to}`,
  ];
  if (part.rule !== null) lines.push(`RRULE:${ruleText(part.rule)}`);
  if (part.rdates.length > 0) lines.push(`RDATE:${part.rdates.map(dateTimeText).join(",")}`);
  lines.push(`END:${part.kind}`);
  return `${lines.join("\r\n")}\r\n`;
}

/**
 * A VTIMEZONE's logical lines (unfolded, from its BEGIN to its END) rewritten for a window after
 * `cutoffYear` began, or null when it has no TZID or no part Earshot can use.
 */
export function sanitizeZone(lines: readonly string[], cutoffYear: number): Zone | null {
  let tzid: string | null = null;
  const scans: PartScan[] = [];
  let part: PartScan | null = null;
  // Components open below the VTIMEZONE: a part, and anything nested in one, or an unknown one.
  let depth = 0;
  for (const line of lines) {
    const parsed = splitLine(line);
    if (parsed === null) continue;
    if (parsed.name === "BEGIN") {
      depth++;
      if (depth === 2) {
        const name = upperAscii(parsed.value.trim());
        if (name === "STANDARD" || name === "DAYLIGHT") {
          part = {
            kind: name,
            dtstart: null,
            from: null,
            to: null,
            rule: null,
            rdates: [],
            bad: false,
          };
          scans.push(part);
        }
      }
      continue;
    }
    if (parsed.name === "END") {
      if (depth === 2) part = null;
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 1 && parsed.name === "TZID" && tzid === null) {
      tzid = parsed.value.trim();
      continue;
    }
    if (depth !== 2 || part === null) continue;
    if (parsed.name === "DTSTART" && part.dtstart === null) {
      const value = readDateTime(parsed.value);
      if (value === null || value.time === null) part.bad = true;
      else part.dtstart = value;
    } else if (parsed.name === "TZOFFSETFROM" && part.from === null) {
      if (isOffset(parsed.value)) part.from = parsed.value.trim();
      else part.bad = true;
    } else if (parsed.name === "TZOFFSETTO" && part.to === null) {
      if (isOffset(parsed.value)) part.to = parsed.value.trim();
      else part.bad = true;
    } else if (parsed.name === "RRULE") {
      if (part.rule === null) part.rule = parsed.value;
      else part.bad = true;
    } else if (parsed.name === "RDATE") {
      for (const item of parsed.value.split(",")) {
        const value = readDateTime(item);
        if (value === null || value.time === null) part.bad = true;
        else part.rdates.push(value);
      }
    }
  }
  if (tzid === null || !isTzid(tzid)) return null;

  const kept: Part[] = [];
  let ended: { readonly scan: PartScan; readonly on: string } | null = null;
  for (const scan of scans) {
    const result = keptPart(scan, cutoffYear);
    if (result === "ended") {
      const on = endedOn(scan);
      if (ended === null || on > ended.on) ended = { scan, on };
    } else if (result !== null) {
      kept.push(result);
    }
  }
  kept.sort((a, b) => (dateTimeText(a.start) < dateTimeText(b.start) ? -1 : 1));
  const parts: Part[] = [];
  const last = ended?.scan;
  if (last?.dtstart && last.from !== null && last.to !== null) {
    // The offset in force before the kept parts begin: one change, at the part's own start.
    parts.push({
      kind: last.kind,
      start: last.dtstart,
      from: last.from,
      to: last.to,
      rule: null,
      rdates: [],
    });
  }
  parts.push(...kept);
  if (parts.length === 0) return null;
  const text = `BEGIN:VTIMEZONE\r\nTZID:${tzid}\r\n${parts.slice(0, MAX_ZONE_PARTS).map(partText).join("")}END:VTIMEZONE\r\n`;
  return { tzid, text };
}
