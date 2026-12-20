// Reading ICS text line by line (RFC 5545 §3.1), with charCodeAt and no regular expressions:
// unfolding, and splitting a content line into its name, parameters, and value.
import { startsWithAscii, upperAscii } from "./text";

/** Whether a text begins with a calendar, past a byte-order mark and white space. */
export function looksLikeCalendar(text: string): boolean {
  let i = 0;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (code === 0xfeff || code === 0x20 || code === 0x09 || code === 0x0d || code === 0x0a) i++;
    else break;
  }
  return startsWithAscii(text, "BEGIN:VCALENDAR", i);
}

/** A content line: its name in upper case, its raw parameter text, and its value. */
export interface ContentLine {
  readonly name: string;
  readonly params: string;
  readonly value: string;
}

/**
 * The text's logical lines: physical lines joined where a line break is followed by a space or
 * a tab (folding), with the break and that one character removed. CRLF, LF, and CR all end a
 * line, since files in the wild use each.
 */
export function unfoldLines(text: string): string[] {
  const lines: string[] = [];
  let pending = "";
  let start = 0;
  const length = text.length;
  let i = 0;
  while (i < length) {
    const code = text.charCodeAt(i);
    if (code !== 13 && code !== 10) {
      i++;
      continue;
    }
    const segment = text.slice(start, i);
    let next = i + 1;
    if (code === 13 && next < length && text.charCodeAt(next) === 10) next++;
    const following = next < length ? text.charCodeAt(next) : -1;
    if (following === 32 || following === 9) {
      pending += segment;
      start = next + 1;
      i = next + 1;
      continue;
    }
    lines.push(pending + segment);
    pending = "";
    start = next;
    i = next;
  }
  const rest = pending + text.slice(start);
  if (rest.length > 0) lines.push(rest);
  return lines;
}

/** Splits a content line at its first colon outside quotes; null when it has none. */
export function splitLine(line: string): ContentLine | null {
  let quoted = false;
  let semicolon = -1;
  for (let i = 0; i < line.length; i++) {
    const code = line.charCodeAt(i);
    if (code === 34) {
      quoted = !quoted;
    } else if (!quoted) {
      if (code === 59 && semicolon < 0) {
        semicolon = i;
      } else if (code === 58) {
        const end = semicolon < 0 ? i : semicolon;
        return {
          name: upperAscii(line.slice(0, end)),
          params: semicolon < 0 ? "" : line.slice(semicolon + 1, i),
          value: line.slice(i + 1),
        };
      }
    }
  }
  return null;
}

/**
 * A parameter's value from a line's parameter text (`TZID=America/Chicago;VALUE=DATE`), its
 * quotes removed, or null. The name is matched in any case.
 */
export function paramValue(params: string, name: string): string | null {
  const wanted = upperAscii(name);
  let quoted = false;
  let start = 0;
  for (let i = 0; i <= params.length; i++) {
    const code = i < params.length ? params.charCodeAt(i) : 59;
    if (code === 34) quoted = !quoted;
    if (code !== 59 || quoted) continue;
    const part = params.slice(start, i);
    start = i + 1;
    const equals = part.indexOf("=");
    if (equals < 0 || upperAscii(part.slice(0, equals)) !== wanted) continue;
    let value = part.slice(equals + 1);
    if (
      value.length >= 2 &&
      value.charCodeAt(0) === 34 &&
      value.charCodeAt(value.length - 1) === 34
    ) {
      value = value.slice(1, -1);
    }
    return value;
  }
  return null;
}

/** The `KEY=VALUE` parts of a recurrence rule, keys in upper case. */
export function ruleParts(rule: string): Map<string, string> {
  const parts = new Map<string, string>();
  let start = 0;
  for (let i = 0; i <= rule.length; i++) {
    if (i < rule.length && rule.charCodeAt(i) !== 59) continue;
    const part = rule.slice(start, i);
    start = i + 1;
    const equals = part.indexOf("=");
    if (equals > 0)
      parts.set(upperAscii(part.slice(0, equals).trim()), part.slice(equals + 1).trim());
  }
  return parts;
}

/** A DATE or DATE-TIME value (RFC 5545 §3.3.4, §3.3.5), checked: a real date and a real time. */
export interface DateTimeValue {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  /** `HHMMSS`, or null for a DATE. */
  readonly time: string | null;
  /** Whether it ends in `Z`: a time in UTC. */
  readonly utc: boolean;
}

/** The whole number written in `count` digits at `from`, or null. */
function digitsAt(text: string, from: number, count: number): number | null {
  let value = 0;
  for (let i = from; i < from + count; i++) {
    const code = text.charCodeAt(i);
    if (code < 48 || code > 57) return null;
    value = value * 10 + code - 48;
  }
  return value;
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

const WEEKDAY_OFFSETS = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4];

/** A date's day of the week in the Gregorian calendar, 0 for Sunday (Sakamoto's method). */
export function weekday(year: number, month: number, day: number): number {
  const y = month < 3 ? year - 1 : year;
  const offset = WEEKDAY_OFFSETS[month - 1] ?? 0;
  return (y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400) + offset + day) % 7;
}

/**
 * A DATE (`20260302`) or DATE-TIME (`20260302T090000`, with a `Z` for UTC) value, or null when
 * it isn't one, or names a date or time that doesn't exist.
 */
export function readDateTime(text: string): DateTimeValue | null {
  const value = text.trim();
  if (value.length !== 8 && value.length !== 15 && value.length !== 16) return null;
  const year = digitsAt(value, 0, 4);
  const month = digitsAt(value, 4, 2);
  const day = digitsAt(value, 6, 2);
  if (year === null || month === null || day === null || year < 1) return null;
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  if (value.length === 8) return { year, month, day, time: null, utc: false };
  const separator = value.charCodeAt(8);
  if (separator !== 84 && separator !== 116) return null;
  const hour = digitsAt(value, 9, 2);
  const minute = digitsAt(value, 11, 2);
  const second = digitsAt(value, 13, 2);
  if (hour === null || minute === null || second === null) return null;
  if (hour > 23 || minute > 59 || second > 60) return null;
  let utc = false;
  if (value.length === 16) {
    const zone = value.charCodeAt(15);
    if (zone !== 90 && zone !== 122) return null;
    utc = true;
  }
  return { year, month, day, time: value.slice(9, 15), utc };
}

/** A date as ICS writes it: `20260302`. */
export function writeDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}${String(month).padStart(2, "0")}${String(day).padStart(2, "0")}`;
}

/** The `YYYYMMDD` a DATE or DATE-TIME value starts with, or null if it doesn't start with one. */
export function dateOf(value: string): string | null {
  const text = value.trim();
  if (text.length < 8) return null;
  for (let i = 0; i < 8; i++) {
    const code = text.charCodeAt(i);
    if (code < 48 || code > 57) return null;
  }
  return text.slice(0, 8);
}

/** A UTC instant's date as `YYYYMMDD`. */
export function utcDate(ms: number): string {
  const date = new Date(ms);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}
